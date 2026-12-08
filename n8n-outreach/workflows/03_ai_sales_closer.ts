import { workflow, node, trigger, ifElse, languageModel, expr } from '@n8n/workflow-sdk';

const SHEET_ID = '10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs';
const MESSAGES_TABLE_ID = 'NT1HKMWhMlNUwJK5';

const wahaTrigger = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2,
  config: {
    name: 'WAHA Inbound Webhook',
    parameters: {
      httpMethod: 'POST',
      path: 'design-outreach-waha',
      responseMode: 'onReceived',
      options: {},
    },
  },
});

const parseInboundEvent = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Filter Noise & Normalize WAHA Event',
    parameters: {
      jsCode: `const raw = $input.first().json || {};
const evt = (raw.body && typeof raw.body === 'object') ? raw.body : raw;
const eventType = String(evt.event || 'message');
const p = evt.payload || evt;
const session = String(evt.session || 'design');

if (eventType !== 'message.any') {
  return [{ json: { ignore: true, reason: 'Non-message.any event ignored: ' + eventType } }];
}

const from = String(p.from || '');
const to = String(p.to || '');
const fromMe = p.fromMe === true;
const source = String(p.source || '').toLowerCase();
if (fromMe && source === 'api') {
  return [{ json: { ignore: true, reason: 'WAHA API-sent outbound ignored (source=api)' } }];
}
const chatId = fromMe ? to : from;

if (!chatId || chatId.endsWith('@g.us') || chatId.endsWith('@newsletter') || chatId === 'status@broadcast') {
  return [{ json: { ignore: true, reason: 'Group/channel/status ignored' } }];
}

const body = String(p.body || p.caption || '').trim();
const hasMedia = p.hasMedia === true;
if (!body && !hasMedia) {
  return [{ json: { ignore: true, reason: 'Empty payload' } }];
}

const msgId = String((p.id && p.id._serialized) || p.id || ('evt_' + Date.now()));
const isLid = chatId.endsWith('@lid');
const rawDigits = isLid ? '' : chatId.split('@')[0].replace(/\\D+/g, '');

return [{
  json: {
    ignore: false,
    session,
    fromMe,
    chatId,
    isLid,
    phoneE164: rawDigits,
    msgId,
    body: body || (hasMedia ? '[Sent media/payment screenshot]' : ''),
    hasMedia,
    pushName: String((p._data && p._data.notifyName) || p.pushName || ''),
  },
}];`,
    },
  },
});

const notIgnored = ifElse({
  version: 2.2,
  config: {
    name: 'Valid 1-on-1 Message?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'not-ign',
            leftValue: expr('{{ $json.ignore }}'),
            rightValue: false,
            operator: { type: 'boolean', operation: 'false', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const checkMsgDedupe = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Check Message Dedupe / n8n Origin',
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      filters: {
        conditions: [
          { keyName: 'wa_message_id', condition: 'eq', keyValue: expr('{{ $json.msgId }}') },
        ],
      },
      returnAll: false,
      limit: 5,
    },
    onError: 'continueRegularOutput',
  },
});

const resolveLidHttp = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'Resolve WAHA @lid to Phone',
    credentials: {
      httpHeaderAuth: { id: 'sPaNlrhEjspvTB8s', name: 'Header Auth account' },
    },
    parameters: {
      method: 'GET',
      url: expr('https://waha.balos.tech/api/{{ $("Filter Noise & Normalize WAHA Event").first().json.session }}/lids/{{ encodeURIComponent($("Filter Noise & Normalize WAHA Event").first().json.chatId) }}'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: { timeout: 10000 },
    },
    onError: 'continueRegularOutput',
  },
});

const readConfig = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Read Bot Config',
    executeOnce: true,
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'read',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Bot Config' },
      options: {},
    },
  },
});

const readQueue = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Read Outreach Queue',
    executeOnce: true,
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'read',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Autonomous Outreach Queue' },
      options: {},
    },
  },
});

const routeAndShield = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Personal Chat Shield, Takeover Check & Lead Match',
    parameters: {
      jsCode: `const msg = $('Filter Noise & Normalize WAHA Event').first().json;
const dedupeRows = $('Check Message Dedupe / n8n Origin').all().map(i => i.json).filter(x => x && x.wa_message_id);

// Already processed webhook OR message sent by n8n itself -> stop immediately
if (dedupeRows.length > 0) {
  return [{ json: { action: 'IGNORE', reason: 'Duplicate or n8n-authored message' } }];
}

const lidResp = ($('Resolve WAHA @lid to Phone').first() && $('Resolve WAHA @lid to Phone').first().json) || {};
let phoneE164 = msg.phoneE164 || '';
if (!phoneE164 && lidResp.pn) {
  phoneE164 = String(lidResp.pn).split('@')[0].replace(/\\D+/g, '');
}

const cfgRows = $('Read Bot Config').all().map(i => i.json);
const cfg = {};
for (const r of cfgRows) {
  const k = String(r['Setting Key'] || '').trim();
  if (k) cfg[k] = String(r['Value'] ?? '').trim();
}

const queue = $('Read Outreach Queue').all().map(i => i.json);
const lead = queue.find(r => {
  const rPhone = String(r['Phone (E164)'] || '').replace(/\\D+/g, '');
  const rLid = String(r['WA LID'] || '').trim();
  const rChat = String(r['WA Chat ID'] || '').trim();
  return (phoneE164 && rPhone && rPhone === phoneE164) ||
         (msg.isLid && rLid && rLid === msg.chatId) ||
         (rChat && rChat === msg.chatId);
});

// HUMAN TAKEOVER DETECTOR: Balogun manually replied from his phone!
if (msg.fromMe) {
  if (!lead) {
    return [{ json: { action: 'IGNORE', reason: 'Manual personal chat from Balogun phone' } }];
  }
  const lastOutMs = lead['Last Outbound At'] ? Date.parse(String(lead['Last Outbound At'])) : 0;
  const recentAutoSend = lastOutMs && (Date.now() - lastOutMs) < 25000;
  const initialFlyerSend = String(lead['Outreach Status'] || '').trim() === 'Ready' && msg.hasMedia;
  if (recentAutoSend || initialFlyerSend) {
    return [{ json: { action: 'IGNORE', reason: 'Recent n8n-authored outbound (race guard)' } }];
  }
  const takeoverUntil = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  return [{
    json: {
      action: 'HUMAN_TAKEOVER',
      leadNum: String(lead['Lead #']),
      brandName: String(lead['Brand Name']),
      chatId: msg.chatId,
      phoneE164: phoneE164 || String(lead['Phone (E164)'] || ''),
      msgId: msg.msgId,
      body: msg.body,
      takeoverUntil,
    },
  }];
}

// PERSONAL CHAT SHIELD for inbound messages on main number 09169768208
const designRegex = /\\b(flyer|flyers|poster|posters|design|designs|designer|graphic|graphics|rate|rates|price|pricing|promo|portfolio|menu|banner|balogun|mrtee|3k|3,000|10k|18k|35k)\\b/i;
if (!lead && !designRegex.test(msg.body)) {
  return [{ json: { action: 'IGNORE', reason: 'Personal Chat Shield: unknown sender without design keywords' } }];
}

// Check if lead opted out or under active 24h human takeover
if (lead) {
  const st = String(lead['Outreach Status'] || '').trim();
  const takeoverStr = String(lead['Human Takeover Until'] || '').trim();
  const takeoverActive = takeoverStr && !Number.isNaN(Date.parse(takeoverStr)) && Date.parse(takeoverStr) > Date.now();
  if (st === 'Opted Out' || takeoverActive) {
    return [{
      json: {
        action: 'LOG_ONLY_NOTIFY',
        leadNum: String(lead['Lead #']),
        brandName: String(lead['Brand Name']),
        chatId: msg.chatId,
        phoneE164: phoneE164 || String(lead['Phone (E164)'] || ''),
        msgId: msg.msgId,
        body: msg.body,
        reason: takeoverActive ? 'Human takeover active' : 'Lead opted out',
        notifyEmail: cfg.hot_lead_notify_email || 'balogunjoshuaolamiku@gmail.com',
      },
    }];
  }
}

return [{
  json: {
    action: 'AI_REPLY',
    isKnownLead: !!lead,
    hasDriveFile: lead ? Boolean(String(lead['Drive File ID'] || '').trim()) : false,
    leadNum: lead ? String(lead['Lead #']) : '',
    brandName: lead ? String(lead['Brand Name']) : (msg.pushName || 'New Design Prospect'),
    ownerName: lead ? String(lead['Owner Name'] || '') : (msg.pushName || ''),
    niche: lead ? String(lead['Niche'] || 'Food & Retail') : 'Inbound Design Inquiry',
    session: msg.session,
    chatId: msg.chatId,
    waLid: msg.isLid ? msg.chatId : (lead ? String(lead['WA LID'] || '') : ''),
    phoneE164: phoneE164 || (lead ? String(lead['Phone (E164)'] || '') : '') || msg.chatId,
    msgId: msg.msgId,
    body: msg.body,
    hasMedia: msg.hasMedia,
    cfg,
  },
}];`,
    },
  },
});

const isHumanTakeover = ifElse({
  version: 2.2,
  config: {
    name: 'Manual Reply by Balogun (Takeover)?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'takeover',
            leftValue: expr('{{ $json.action }}'),
            rightValue: 'HUMAN_TAKEOVER',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const saveHumanTakeoverSheet = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Pause AI 24h on Thread (Sheet)',
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'update',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Autonomous Outreach Queue' },
      columns: {
        mappingMode: 'defineBelow',
        matchingColumns: ['Lead #'],
        value: {
          'Lead #': expr('{{ $json.leadNum }}'),
          'Human Takeover Until': expr('{{ $json.takeoverUntil }}'),
          'Last Outbound At': expr('{{ new Date().toISOString() }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'Human Takeover Until', displayName: 'Human Takeover Until', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Outbound At', displayName: 'Last Outbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const shouldAiReply = ifElse({
  version: 2.2,
  config: {
    name: 'Should AI Reply?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'ai-reply',
            leftValue: expr('{{ $json.action }}'),
            rightValue: 'AI_REPLY',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const logInboundMessage = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Log Inbound Message (Data Table)',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          lead_num: expr('{{ String($json.leadNum || "") }}'),
          brand_name: expr('{{ $json.brandName }}'),
          wa_chat_id: expr('{{ $json.chatId }}'),
          phone_e164: expr('{{ $json.phoneE164 }}'),
          wa_message_id: expr('{{ $json.msgId }}'),
          direction: 'inbound',
          sent_by: 'lead',
          message_type: expr('{{ $json.hasMedia ? "image" : "text" }}'),
          body: expr('{{ $json.body }}'),
          media_file_id: '',
          ai_intent: 'INBOUND',
        },
        schema: [
          { id: 'lead_num', displayName: 'lead_num', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'brand_name', displayName: 'brand_name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'wa_chat_id', displayName: 'wa_chat_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'phone_e164', displayName: 'phone_e164', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'wa_message_id', displayName: 'wa_message_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'direction', displayName: 'direction', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'sent_by', displayName: 'sent_by', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'message_type', displayName: 'message_type', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'body', displayName: 'body', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'media_file_id', displayName: 'media_file_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'ai_intent', displayName: 'ai_intent', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
    onError: 'continueRegularOutput',
  },
});

const fetchChatHistory = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Load Last 15 Turns (Data Table)',
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      filters: {
        conditions: [
          {
            keyName: 'phone_e164',
            condition: 'eq',
            keyValue: expr('{{ $("Personal Chat Shield, Takeover Check & Lead Match").first().json.phoneE164 }}'),
          },
        ],
      },
      returnAll: false,
      limit: 15,
      orderBy: true,
      orderByColumn: 'createdAt',
      orderByDirection: 'DESC',
    },
    onError: 'continueRegularOutput',
  },
});

const preparePromptContext = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assemble Conversation Context for NVIDIA',
    parameters: {
      jsCode: `const ctx = $('Personal Chat Shield, Takeover Check & Lead Match').first().json;
const histRows = $input.all()
  .map(i => i.json)
  .filter(x => x && x.body)
  .sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));

// Separate earlier turns from the prospect's current incoming message so the model never repeats itself
const priorRows = histRows.filter(m => String(m.wa_message_id || '') !== String(ctx.msgId || ''));
const transcript = priorRows.map(m => (m.direction === 'inbound' ? 'PROSPECT: ' : 'YOU: ') + m.body).join('\\n');

const priorOutbound = priorRows.filter(m => m.direction === 'outbound').map(m => String(m.body || '')).join(' ');
const isPermissionThread = priorRows.some(m => m.ai_intent === 'COLD_PERMISSION_OFFER') || (ctx.isKnownLead && !ctx.hasDriveFile);
const alreadySaid = [];
if (isPermissionThread) alreadySaid.push('CONTEXT: This is an Option B permission-first thread — you offered to make them a quick free December promo flyer and HAVE NOT sent any image yet.');
if (/balogun|mrtee/i.test(priorOutbound)) alreadySaid.push('You ALREADY introduced yourself — DO NOT introduce yourself again.');
if (/3,000|3k|₦3/i.test(priorOutbound)) alreadySaid.push('You ALREADY mentioned the ₦3,000 December promo — DO NOT repeat that line; move the conversation forward instead.');
if (priorRows.some(m => m.ai_intent === 'RATE_CARD')) alreadySaid.push('You ALREADY sent the rate card — DO NOT resend it unless they ask again.');
if (priorRows.some(m => m.ai_intent === 'SAMPLES')) alreadySaid.push('You ALREADY sent portfolio samples — DO NOT resend them unless they ask again.');

const bankDetails = String((ctx.cfg && ctx.cfg.bank_transfer_details) || '');
const bankReady = bankDetails && !bankDetails.includes('PASTE_YOUR_BANK');

return [{
  json: {
    ...ctx,
    isPermissionThread,
    transcript: transcript || (isPermissionThread ? '(You just asked if they mind you putting together a quick free December promo flyer for their brand.)' : '(No earlier logged messages — you already sent them a free custom flyer for their brand earlier.)'),
    doNotRepeatNotes: alreadySaid.length ? alreadySaid.join(' ') : 'Keep it fresh, natural, and focused on moving to the next step.',
    portfolioUrl: (ctx.cfg && ctx.cfg.portfolio_url) || 'https://mrtee-xs.github.io/flyer-portfolio/',
    rateCardText: (ctx.cfg && ctx.cfg.promo_rate_card_text) || 'Single ₦3,000 | 3+1 FREE (4 flyers) ₦10,000 | 5+2 FREE (7 flyers) ₦18,000 | 10+4 FREE (14 flyers) ₦35,000 | Menu ₦8,000',
    bankTransferText: bankReady ? bankDetails : '[NOT SET YET — tell prospect you will send account details in a moment and set notify_balogun=true]',
  },
}];`,
    },
  },
});

const nvidiaCloserModel = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatNvidia',
  version: 1,
  config: {
    name: 'NVIDIA Nemotron Closer (Free)',
    credentials: {
      nvidiaApi: { id: 'T7JSFgWCwbFGcz8y', name: 'NVIDIA Nemotron account' },
    },
    parameters: {
      model: expr('{{ "nvidia/nemotron-3.5-bolt-e4b" }}'),
      options: {
        temperature: 0.5,
        topP: 0.95,
        maxTokens: 3072,
      },
    },
  },
});

const groqFallback = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatGoogleGemini',
  version: 1.1,
  config: {
    name: 'Gemini Fallback Model',
    credentials: {
      googlePalmApi: { id: 'jay7Bd52IkhpiXCs', name: 'Google Gemini(PaLM) Api account' },
    },
    parameters: {
      modelName: 'models/gemini-3.1-flash-lite',
      options: {
        temperature: 0.45,
      },
    },
  },
});

const aiCloserChain = node({
  type: '@n8n/n8n-nodes-langchain.chainLlm',
  version: 1.9,
  config: {
    name: 'Balogun AI Sales Closer (NVIDIA)',
    parameters: {
      promptType: 'define',
      needsFallback: true,
      text: expr('You are replying on WhatsApp as a real Lagos commercial flyer designer. Your tone is professional yet casual, sharp, and human — NEVER robotic or scripted. Keep replies short (1–2 crisp sentences, 15–55 words max). NEVER reveal you are AI. NEVER emit <think> tags. NEVER invent prices. NEVER send any website URL or portfolio link.\n\nMAIN OBJECTIVE: Move every reply smoothly one step closer to booking a paid design without being pushy or repetitive.\n\nSTRICT ANTI-BOT & ANTI-REPEAT RULES:\n1. NEVER start with "I\'m Balogun", "Balogun here", "Studio MRTEE-XS", "a graphic designer here in Lagos", or "I came across your brand online" — ONLY state your name if the prospect literally asked "who is this?" or "what is your name?" (and even then, keep it 1 casual line).\n2. NEVER repeat anything you already said in EARLIER CONVERSATION (especially promo prices or intros).\n3. NEVER parrot back or repeat what the prospect just said.\n4. Avoid stiff bot filler ("How can I help you boost sales this December?", "ma/sir", "reply RATES", or stacked emojis — max 1 subtle emoji or none).\n\nDO NOT REPEAT CHECK:\n{{ $json.doNotRepeatNotes }}\n\nOFFICIAL DECEMBER FLASH PROMO:\n{{ $json.rateCardText }}\n- Payment terms: 100% upfront on ₦3k, ₦8k & ₦10k packs; 50% deposit / 50% on delivery for ₦18k & ₦35k packs.\n- Revisions: 2 free revisions per flyer + 100% phone/spelling QC.\n- Bank details (ONLY share when prospect confirms they want to book/pay): {{ $json.bankTransferText }}\n\nPROSPECT INFO:\nBrand: {{ $json.brandName }} | Owner: {{ $json.ownerName || "Unknown" }} | Niche: {{ $json.niche }}\n\nEARLIER CONVERSATION (ALREADY SAID — DO NOT REPEAT):\n{{ $json.transcript }}\n\nPROSPECT\'S LATEST MESSAGE (REPLY DIRECTLY TO THIS):\n{{ $json.body }}\n\nHOW TO CLOSE BY SITUATION:\n- Saying YES to your free flyer permission offer (e.g. "yes", "sure", "I don\'t mind", "go ahead", "please do" on a permission-first thread): Keep it super smooth and fast — ask them to drop the main product/December offer they want highlighted (plus any price or Instagram handle if they want it on the flyer) so you can whip it up right away! Set intent="FREE_FLYER_YES", new_status="Hot", heat="Hot", notify_balogun=true, alert_summary="SAID YES to free flyer — ready to design".\n- Sending their product/offer details after saying yes to the free flyer: Confirm you got the details and will put it together shortly. Set intent="FREE_FLYER_YES", new_status="Hot", heat="Hot", notify_balogun=true, alert_summary="Sent brief details for free flyer".\n- Simple greeting (e.g. "Hello", "Hi", "Good afternoon"): Reply casually and steer straight to value/closing — if permission thread, ask what December promo/product they\'d want on the free flyer; otherwise ask if they checked out the flyer or what they want designed next. DO NOT introduce yourself!\n- Compliment / "thank you" / "I\'ll revert shortly" / "no changes": Thank them warmly in 3–5 words (don\'t repeat ₦3k if already mentioned!) and make the next step effortless — offer to drop the quick rate card now so they have the pack options ready when they\'re set. Set intent="THANK_YOU_GIFT", new_status="Replied", heat="Warm", send_rate_card_image=false.\n- Staff / gatekeeper ("we will inform management", "I\'ll pass this along"): Acknowledge professionally and make forwarding easy — ask if you should drop the quick rate card here so management has everything in one place when they review. Set intent="GENERAL_CHAT", new_status="Replied", heat="Warm".\n- Asking rates / pricing: Set intent="RATE_CARD", send_rate_card_image=true. Give a crisp 1-line summary (₦3k single or 4 flyers for ₦10k) and ask which pack/promo they want to start with.\n- Asking for more designs / samples / portfolio: Set intent="SAMPLES", sample_category="food" (or "beauty"|"sme"), NEVER include any URL, and say 1 casual line like: "Sending over a few recent ones now — let me know which style fits your brand best."\n- Price objection: Smoothly lower the barrier to the ₦3,000 single flyer trial so they can test one with low risk.\n- Wants tweak on free flyer: Ask for the exact wording/number to update so you fix it fast. Set intent="FREE_TWEAK", notify_balogun=true.\n- Ready to order / pay ("I want one", "let\'s do the ₦10k pack", "send account"): Confirm pack + payment term, ask what product/offer text + size (4:5 feed or WhatsApp status) they want first, share bank details cleanly, and ask for the transfer receipt so you start right away. Set intent="HOT_READY_TO_PAY", new_status="Hot", heat="Hot", notify_balogun=true.\n- Sent payment / receipt: Thank them, confirm you\'re verifying the alert and starting right away. Set intent="PAYMENT_RECEIPT", new_status="Hot", heat="Hot", notify_balogun=true.\n- Has in-house designer: Respect it gracefully in 1 short line and leave the door open for overflow/rush campaigns. Set intent="IN_HOUSE_OBJECTION", new_status="Cold — Objection", heat="Cold".\n- Stop / not interested: Brief polite sign-off. Set intent="OPT_OUT", new_status="Opted Out", heat="Cold".\n\nReturn ONLY valid JSON:\n{"intent":"FREE_FLYER_YES|THANK_YOU_GIFT|RATE_CARD|SAMPLES|FREE_TWEAK|IN_HOUSE_OBJECTION|PRICE_OBJECTION|HOT_READY_TO_PAY|PAYMENT_RECEIPT|OPT_OUT|GENERAL_CHAT","reply_text":"...","send_rate_card_image":false,"sample_category":"none|food|beauty|sme","new_status":"Replied|Hot|Cold — Objection|Opted Out","heat":"Cold|Warm|Hot","notify_balogun":false,"alert_summary":""}'),
    },
    subnodes: {
      model: [nvidiaCloserModel, groqFallback],
    },
  },
});

const parseAiDecision = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Guard & Parse NVIDIA Sales Decision',
    parameters: {
      jsCode: `const ctx = $('Assemble Conversation Context for NVIDIA').first().json;
let raw = String($json.text || $json.output || $json.content || '');
raw = raw.replace(/<think>[\\s\\S]*?<\\/think>/gi, '').replace(/<think>[\\s\\S]*$/gi, '').trim();
const jm = raw.match(/\\{[\\s\\S]*\\}/);
let d = {};
try {
  d = jm ? JSON.parse(jm[0]) : {};
} catch (e) {
  d = {};
}

let replyText = String(d.reply_text || '').trim() ||
  'Appreciate you getting back to me! Want me to drop my quick rate card here so you can pick whichever December pack works best for your brand?';
replyText = replyText.replace(/https?:\\/\\/mrtee-xs\\.github\\.io\\/flyer-portfolio\\/?/gi, '').replace(/\\s{2,}/g, ' ').trim();

const cfg = ctx.cfg || {};
let mediaItems = [];

if (d.send_rate_card_image && cfg.rate_card_drive_file_id && !String(cfg.rate_card_drive_file_id).includes('PASTE_YOUR')) {
  mediaItems = [{
    mediaDriveId: String(cfg.rate_card_drive_file_id).trim(),
    mediaCaption: 'December Flash Promo Rate Card — Studio MRTEE-XS',
    mediaFilename: 'studio_mrtee_rate_card.jpg',
  }];
} else if ((d.sample_category && d.sample_category !== 'none') || String(d.intent) === 'SAMPLES') {
  mediaItems = [
    { mediaDriveId: '14vbmxMdKHMNsbBjf-fIUu91neIWYmAxV', mediaCaption: 'These are a few of my recent designs', mediaFilename: '01_Grills_by_Kejii.jpg' },
    { mediaDriveId: '19AJlEAps0twbmr15euSBSmWPpTC8uD2F', mediaCaption: '', mediaFilename: '02_Ubana_Grill_House.jpg' },
    { mediaDriveId: '1_mMNS_D76GrEwfd36ZieOhRFToQHK2Gq', mediaCaption: '', mediaFilename: '03_TCMs_Chops.jpg' },
    { mediaDriveId: '1_JA1sAmcma_KuGQ1YCOaBV7faifg6Xba', mediaCaption: '', mediaFilename: '04_Nuban_Beauty.jpg' },
  ];
}

const mediaDriveId = mediaItems[0] ? mediaItems[0].mediaDriveId : '';
const mediaCaption = mediaItems[0] ? mediaItems[0].mediaCaption : '';
const typingSeconds = Math.min(12, Math.max(5, Math.round(replyText.length / 28)));

return [{
  json: {
    ...ctx,
    intent: String(d.intent || 'GENERAL_CHAT'),
    replyText,
    mediaItems,
    mediaDriveId,
    mediaCaption,
    hasMediaToSend: mediaItems.length > 0,
    newStatus: String(d.new_status || 'Replied'),
    heat: String(d.heat || 'Warm'),
    notifyBalogun: d.notify_balogun === true || ['FREE_FLYER_YES', 'HOT_READY_TO_PAY', 'PAYMENT_RECEIPT', 'FREE_TWEAK'].includes(String(d.intent)),
    alertSummary: String(d.alert_summary || (ctx.brandName + ' replied (' + String(d.intent || 'INBOUND') + '): ' + ctx.body.slice(0, 120))),
    typingSeconds,
  },
}];`,
    },
  },
});

const sendSeen = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Send Seen (Blue Ticks)',
    credentials: {
      httpHeaderAuth: { id: 'q6CGGDtxFgWcQTpu', name: 'Header Auth account 2' },
    },
    parameters: {
      method: 'POST',
      url: 'https://waha.balos.tech/api/sendSeen',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ session: $json.session, chatId: $json.chatId }) }}'),
      options: { timeout: 10000 },
    },
    onError: 'continueRegularOutput',
  },
});

const startTyping = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Start Typing',
    credentials: {
      httpHeaderAuth: { id: 'q6CGGDtxFgWcQTpu', name: 'Header Auth account 2' },
    },
    parameters: {
      method: 'POST',
      url: 'https://waha.balos.tech/api/startTyping',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ session: $("Guard & Parse NVIDIA Sales Decision").first().json.session, chatId: $("Guard & Parse NVIDIA Sales Decision").first().json.chatId }) }}'),
      options: { timeout: 10000 },
    },
    onError: 'continueRegularOutput',
  },
});

const typingWait = node({
  type: 'n8n-nodes-base.wait',
  version: 1.1,
  config: {
    name: 'Human Typing Pace Delay',
    parameters: {
      amount: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.typingSeconds }}'),
      unit: 'seconds',
    },
  },
});

const sendReplyText = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Send Balogun Reply',
    credentials: {
      httpHeaderAuth: { id: 'q6CGGDtxFgWcQTpu', name: 'Header Auth account 2' },
    },
    parameters: {
      method: 'POST',
      url: 'https://waha.balos.tech/api/sendText',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ session: $("Guard & Parse NVIDIA Sales Decision").first().json.session, chatId: $("Guard & Parse NVIDIA Sales Decision").first().json.chatId, text: $("Guard & Parse NVIDIA Sales Decision").first().json.replyText }) }}'),
      options: { timeout: 30000 },
    },
  },
});

const logAiReplySupabase = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Log AI Reply (Data Table)',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          lead_num: expr('{{ String($("Guard & Parse NVIDIA Sales Decision").first().json.leadNum || "") }}'),
          brand_name: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.brandName }}'),
          wa_chat_id: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.chatId }}'),
          phone_e164: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.phoneE164 }}'),
          wa_message_id: expr('{{ String(($("WAHA Send Balogun Reply").first().json.id && $("WAHA Send Balogun Reply").first().json.id._serialized) || $("WAHA Send Balogun Reply").first().json.id || ("ai_" + Date.now())) }}'),
          direction: 'outbound',
          sent_by: 'n8n',
          message_type: 'text',
          body: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.replyText }}'),
          media_file_id: '',
          ai_intent: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.intent }}'),
        },
        schema: [
          { id: 'lead_num', displayName: 'lead_num', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'brand_name', displayName: 'brand_name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'wa_chat_id', displayName: 'wa_chat_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'phone_e164', displayName: 'phone_e164', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'wa_message_id', displayName: 'wa_message_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'direction', displayName: 'direction', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'sent_by', displayName: 'sent_by', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'message_type', displayName: 'message_type', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'body', displayName: 'body', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'media_file_id', displayName: 'media_file_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'ai_intent', displayName: 'ai_intent', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
    onError: 'continueRegularOutput',
  },
});

const needsMediaBranch = ifElse({
  version: 2.2,
  config: {
    name: 'Send Rate Card or Sample Image?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'has-media',
            leftValue: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.hasMediaToSend }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const expandMediaItems = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Expand Media Items (1 Rate Card or 4 Designs)',
    parameters: {
      jsCode: `const dec = $('Guard & Parse NVIDIA Sales Decision').first().json;
const items = Array.isArray(dec.mediaItems) ? dec.mediaItems : [];
return items.map(m => ({
  json: {
    session: dec.session,
    chatId: dec.chatId,
    mediaDriveId: m.mediaDriveId,
    mediaCaption: m.mediaCaption || '',
    mediaFilename: m.mediaFilename || 'studio_mrtee_design.jpg',
  },
}));`,
    },
  },
});

const downloadMediaDrive = node({
  type: 'n8n-nodes-base.googleDrive',
  version: 3,
  config: {
    name: 'Download Rate Card / Sample From Drive',
    credentials: {
      googleDriveOAuth2Api: { id: 'Sn5tUv1eLz3iUIGS', name: 'Google Drive account' },
    },
    parameters: {
      resource: 'file',
      operation: 'download',
      fileId: { __rl: true, mode: 'id', value: expr('{{ $json.mediaDriveId }}') },
      options: { binaryPropertyName: 'data' },
    },
  },
});

const convertMediaJpeg = node({
  type: 'n8n-nodes-base.editImage',
  version: 2,
  config: {
    name: 'Convert Media to JPEG',
    parameters: {
      operation: 'resize',
      dataPropertyName: 'data',
      width: 960,
      height: 1200,
      resizeOption: 'maximumArea',
      options: { format: 'jpeg', quality: 85 },
    },
  },
});

const mediaToBase64 = node({
  type: 'n8n-nodes-base.extractFromFile',
  version: 1.2,
  config: {
    name: 'Encode Media Base64',
    parameters: {
      operation: 'binaryToPropery',
      binaryPropertyName: 'data',
      destinationKey: 'mediaB64',
    },
  },
});

const sendMediaWaha = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Send Rate Card / Sample Image',
    credentials: {
      httpHeaderAuth: { id: 'q6CGGDtxFgWcQTpu', name: 'Header Auth account 2' },
    },
    parameters: {
      method: 'POST',
      url: 'https://waha.balos.tech/api/sendImage',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ session: $("Expand Media Items (1 Rate Card or 4 Designs)").item.json.session, chatId: $("Expand Media Items (1 Rate Card or 4 Designs)").item.json.chatId, caption: $("Expand Media Items (1 Rate Card or 4 Designs)").item.json.mediaCaption, file: { mimetype: "image/jpeg", filename: $("Expand Media Items (1 Rate Card or 4 Designs)").item.json.mediaFilename, data: $json.mediaB64 } }) }}'),
      options: { timeout: 30000 },
    },
    onError: 'continueRegularOutput',
  },
});

const syncLeadStatusSheet = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Sync Reply & Heat to Google Sheet',
    executeOnce: true,
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'update',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Autonomous Outreach Queue' },
      columns: {
        mappingMode: 'defineBelow',
        matchingColumns: ['Lead #'],
        value: {
          'Lead #': expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.leadNum }}'),
          'WA LID': expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.waLid }}'),
          'Outreach Status': expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.newStatus }}'),
          'Heat': expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.heat }}'),
          'Last Inbound At': expr('{{ new Date().toISOString() }}'),
          'Last Outbound At': expr('{{ new Date().toISOString() }}'),
          'Next Follow-Up At': '',
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'WA LID', displayName: 'WA LID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Heat', displayName: 'Heat', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Inbound At', displayName: 'Last Inbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Outbound At', displayName: 'Last Outbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Next Follow-Up At', displayName: 'Next Follow-Up At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
    onError: 'continueRegularOutput',
  },
});

const needsHotAlert = ifElse({
  version: 2.2,
  config: {
    name: 'Hot Lead / Receipt / Tweak Alert?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'notify-flag',
            leftValue: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.notifyBalogun }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const sendGmailAlert = node({
  type: 'n8n-nodes-base.gmail',
  version: 2.2,
  config: {
    name: 'Gmail Hot Lead Alert',
    credentials: {
      gmailOAuth2: { id: 'Z5F0ORcWV834Ueod', name: 'Gmail account' },
    },
    parameters: {
      resource: 'message',
      operation: 'send',
      sendTo: expr('{{ ($("Guard & Parse NVIDIA Sales Decision").first().json.cfg && $("Guard & Parse NVIDIA Sales Decision").first().json.cfg.hot_lead_notify_email) || "balogunjoshuaolamiku@gmail.com" }}'),
      subject: expr('[HOT DESIGN LEAD] {{ $("Guard & Parse NVIDIA Sales Decision").first().json.brandName }} — {{ $("Guard & Parse NVIDIA Sales Decision").first().json.intent }}'),
      emailType: 'text',
      message: expr('HOT LEAD ALERT\n\nBrand: {{ $("Guard & Parse NVIDIA Sales Decision").first().json.brandName }}\nPhone: {{ $("Guard & Parse NVIDIA Sales Decision").first().json.phoneE164 }}\nIntent: {{ $("Guard & Parse NVIDIA Sales Decision").first().json.intent }}\nSummary: {{ $("Guard & Parse NVIDIA Sales Decision").first().json.alertSummary }}\n\nProspect wrote:\n{{ $("Guard & Parse NVIDIA Sales Decision").first().json.body }}\n\nBalogun AI replied:\n{{ $("Guard & Parse NVIDIA Sales Decision").first().json.replyText }}'),
      options: { appendAttribution: false },
    },
    onError: 'continueRegularOutput',
  },
});

const sendWaSelfAlert = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WA Self-Chat Hot Lead Alert',
    credentials: {
      httpHeaderAuth: { id: 'q6CGGDtxFgWcQTpu', name: 'Header Auth account 2' },
    },
    parameters: {
      method: 'POST',
      url: 'https://waha.balos.tech/api/sendText',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ session: $("Guard & Parse NVIDIA Sales Decision").first().json.session, chatId: ($("Guard & Parse NVIDIA Sales Decision").first().json.cfg && $("Guard & Parse NVIDIA Sales Decision").first().json.cfg.hot_lead_notify_wa) || "2349169768208@c.us", text: "🔥 [" + $("Guard & Parse NVIDIA Sales Decision").first().json.intent + "] " + $("Guard & Parse NVIDIA Sales Decision").first().json.brandName + " (" + $("Guard & Parse NVIDIA Sales Decision").first().json.phoneE164 + ")\\n\\nThey said: \\"" + $("Guard & Parse NVIDIA Sales Decision").first().json.body + "\\"\\n\\nSummary: " + $("Guard & Parse NVIDIA Sales Decision").first().json.alertSummary }) }}'),
      options: { timeout: 20000 },
    },
    onError: 'continueRegularOutput',
  },
});

const postReplyPipeline = syncLeadStatusSheet.to(
  needsHotAlert.onTrue(sendGmailAlert.to(sendWaSelfAlert))
);

export default workflow('design-outreach-03-ai-closer', 'Design Outreach — 3. AI Sales Closer & Rate Card Bot', { settings: { timezone: 'Africa/Lagos' } })
  .add(wahaTrigger)
  .to(parseInboundEvent)
  .to(
    notIgnored.onTrue(
      checkMsgDedupe
        .to(resolveLidHttp)
        .to(readConfig)
        .to(readQueue)
        .to(routeAndShield)
        .to(
          isHumanTakeover
            .onTrue(saveHumanTakeoverSheet)
            .onFalse(
              shouldAiReply.onTrue(
                logInboundMessage
                  .to(fetchChatHistory)
                  .to(preparePromptContext)
                  .to(aiCloserChain)
                  .to(parseAiDecision)
                  .to(sendSeen)
                  .to(startTyping)
                  .to(typingWait)
                  .to(sendReplyText)
                  .to(logAiReplySupabase)
                  .to(
                    needsMediaBranch
                      .onTrue(
                        expandMediaItems
                          .to(downloadMediaDrive)
                          .to(convertMediaJpeg)
                          .to(mediaToBase64)
                          .to(sendMediaWaha)
                          .to(postReplyPipeline)
                      )
                      .onFalse(postReplyPipeline)
                  )
              )
            )
        )
    )
  );
