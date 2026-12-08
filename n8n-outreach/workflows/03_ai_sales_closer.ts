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
    body: body || (hasMedia ? '[Sent photo/image]' : ''),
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

// Ignore automated WhatsApp Business welcome / away messages so our bot never argues with another auto-responder
const autoGreetingRegex = /^(welcome to\\b|thank you for (contacting|checking in|messaging|reaching out|getting in touch)|thanks for (contacting|checking in|messaging|reaching out)|we are currently (away|closed|unavailable|offline)|this is an automated|please let us know how we can help|how (may|can) (we|i) (help|assist|be of service))/i;
if (!msg.fromMe && !msg.hasMedia && autoGreetingRegex.test(msg.body.trim()) && msg.body.length <= 320) {
  return [{ json: { action: 'IGNORE', reason: 'WhatsApp Business auto-greeting ignored' } }];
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

const debounceBurstWait = node({
  type: 'n8n-nodes-base.wait',
  version: 1.1,
  config: {
    name: 'Debounce Burst Wait (12s)',
    parameters: {
      amount: 12,
      unit: 'seconds',
    },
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
      limit: 30,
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
  .sort((a, b) => (Number(a.id || 0) - Number(b.id || 0)) || (Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0)));

// BURST DEBOUNCE WINNER CHECK:
// Only the LAST inbound message in a multi-message / multi-photo burst may reply,
// and ONLY if we have not already sent an outbound reply after it!
const inboundRows = histRows.filter(m => m.direction === 'inbound');
const outboundRows = histRows.filter(m => m.direction === 'outbound');
const latestInbound = inboundRows.length ? inboundRows[inboundRows.length - 1] : null;
const latestOutbound = outboundRows.length ? outboundRows[outboundRows.length - 1] : null;
const myRow = inboundRows.find(m => String(m.wa_message_id || '') === String(ctx.msgId || '')) || latestInbound;

const isLatestInbound = !latestInbound || String(latestInbound.wa_message_id || '') === String(ctx.msgId || '');
const alreadyRepliedAfter = !!(latestOutbound && myRow && Number(latestOutbound.id || 0) > Number(myRow.id || 0));
const isBurstWinner = isLatestInbound && !alreadyRepliedAfter;

if (!isBurstWinner) {
  return [{
    json: {
      ...ctx,
      isBurstWinner: false,
      skipReason: alreadyRepliedAfter ? 'Already replied after this message' : 'Superseded by newer message in burst',
    },
  }];
}

// Group ALL consecutive inbound messages after the last outbound reply into ONE combined burst
const lastOutId = latestOutbound ? Number(latestOutbound.id || 0) : 0;
const currentBurstRows = histRows.filter(m => m.direction === 'inbound' && Number(m.id || 0) > lastOutId);
const priorRows = histRows.filter(m => !(m.direction === 'inbound' && Number(m.id || 0) > lastOutId));

let burstImageCount = 0;
const burstTexts = [];
for (const m of currentBurstRows) {
  const b = String(m.body || '').trim();
  const isImg = m.message_type === 'image' || b === '[Sent photo/image]' || b === '[Sent media/payment screenshot]';
  if (isImg) burstImageCount += 1;
  if (b && b !== '[Sent photo/image]' && b !== '[Sent media/payment screenshot]') {
    burstTexts.push(b);
  }
}
if (!currentBurstRows.length) {
  if (ctx.hasMedia) burstImageCount = 1;
  if (ctx.body && ctx.body !== '[Sent photo/image]') burstTexts.push(ctx.body);
}

let latestBurstText = burstTexts.join('\\n');
if (burstImageCount > 0) {
  const imgNote = '[Prospect just sent ' + burstImageCount + (burstImageCount === 1 ? ' image/photo' : ' images/photos') + ']';
  latestBurstText = latestBurstText ? (latestBurstText + '\\n' + imgNote) : imgNote;
}
if (!latestBurstText) latestBurstText = ctx.body;

// Deduplicate consecutive identical prior outbound spam rows so prompt stays clean
const cleanPriorRows = [];
for (const m of priorRows) {
  const prev = cleanPriorRows[cleanPriorRows.length - 1];
  if (prev && prev.direction === m.direction && String(prev.body) === String(m.body)) continue;
  cleanPriorRows.push(m);
}
const transcript = cleanPriorRows.slice(-14).map(m => (m.direction === 'inbound' ? 'PROSPECT: ' : 'YOU: ') + m.body).join('\\n');

const priorOutboundText = outboundRows.map(m => String(m.body || '')).join(' ');
const allInboundText = inboundRows.map(m => String(m.body || '')).join(' ') + ' ' + latestBurstText;
const lastOutboundBody = latestOutbound ? String(latestOutbound.body || '') : '';

const inboundImagesTotal = histRows.filter(m =>
  m.direction === 'inbound' &&
  (m.message_type === 'image' || String(m.body) === '[Sent photo/image]' || String(m.body) === '[Sent media/payment screenshot]')
).length;

const isPaidFlow =
  outboundRows.some(m => m.ai_intent === 'RATE_CARD' || m.ai_intent === 'HOT_READY_TO_PAY') ||
  /\\b(charge|price|cost|single flyer|one flyer|1 flyer|starter pack|growth pack|campaign pack|3k|3,000|10k|18k|35k|account|bank|transfer|pay|payment|book|patronize)\\b/i.test(allInboundText);

const isPermissionThread = !isPaidFlow && (
  outboundRows.some(m => m.ai_intent === 'COLD_PERMISSION_OFFER') || (ctx.isKnownLead && !ctx.hasDriveFile)
);

const alreadyAskedBrief = /which (main |specific )?product|highlight|december offer|drop any handles|price points|what.*designed|what product or offer|what .* want .* on (the|your) flyer/i.test(priorOutboundText);
const alreadySentBank = /9049907020|\\bopay\\b/i.test(priorOutboundText);
const alreadySentRateCard = outboundRows.some(m => m.ai_intent === 'RATE_CARD');
const alreadySentSamples = outboundRows.some(m => m.ai_intent === 'SAMPLES');
const lastOutboundOfferedRateCard = /rate card|pack options|pricing|rates\\??/i.test(lastOutboundBody);
const lastOutboundOfferedSamples = /recent (ones|designs|work)|sample(s)?|portfolio/i.test(lastOutboundBody);

const notes = [];
if (isPaidFlow) {
  notes.push('PAID ORDER MODE: Prospect is inquiring about or booking a PAID flyer (₦3,000 single / ₦10k 4-pack). NEVER call it a "free sample flyer"!');
} else if (isPermissionThread) {
  notes.push('PERMISSION-FIRST FREE SAMPLE MODE: You offered a quick free December sample flyer and have not sent any design yet.');
}
if (lastOutboundOfferedRateCard && !alreadySentRateCard) {
  notes.push('YOUR LAST MESSAGE OFFERED THE RATE CARD: If prospect replies "Ok", "Yes", "Sure", "Alright", or "Send it", IMMEDIATELY set intent="RATE_CARD", send_rate_card_image=true, and reply in 1 brief warm line ("Here you go — feel free to reach out whenever you are ready!"). NEVER ask again if they want the rate card!');
}
if (lastOutboundOfferedSamples && !alreadySentSamples) {
  notes.push('YOUR LAST MESSAGE OFFERED SAMPLES: If prospect replies "Ok", "Yes", "Sure", or "Send", IMMEDIATELY set intent="SAMPLES" and sample_category="food" (or matching niche). NEVER ask again!');
}
if (alreadyAskedBrief) {
  notes.push('HARD BAN — DO NOT REPEAT BRIEF QUESTION: You ALREADY asked what product/offer/handles they want. NEVER ask "which main product or December offer should I highlight" again!');
}
if (inboundImagesTotal > 0) {
  notes.push('MEDIA ALREADY RECEIVED: Prospect has sent ' + inboundImagesTotal + ' image(s) total (' + burstImageCount + ' in this message). Acknowledge receiving their photos/reference — NEVER ask again for products!');
}
if (isPaidFlow && !alreadySentBank) {
  notes.push('CLOSING ACTION: If they chose a pack/single flyer or sent their photos/reference, send OPay bank details clearly and ask for the transfer receipt so production starts immediately.');
}
if (alreadySentBank) {
  notes.push('BANK DETAILS ALREADY SENT: Do NOT resend account details unless they ask. If they sent an image/receipt now, confirm you are verifying the alert and starting right away.');
}
if (/balogun|mrtee/i.test(priorOutboundText)) notes.push('DO NOT introduce yourself again.');
if (/3,000|3k|₦3/i.test(priorOutboundText) && !isPaidFlow) notes.push('You already mentioned ₦3,000 — do not repeat it unless confirming a paid order.');
if (alreadySentRateCard) notes.push('Rate card image ALREADY sent — do not resend unless asked.');
if (alreadySentSamples) notes.push('Sample designs ALREADY sent — do not resend unless asked.');

const bankDetails = String((ctx.cfg && ctx.cfg.bank_transfer_details) || '');
const bankReady = bankDetails && !bankDetails.includes('PASTE_YOUR_BANK');

return [{
  json: {
    ...ctx,
    isBurstWinner: true,
    body: latestBurstText,
    burstImageCount,
    inboundImagesTotal,
    isPaidFlow,
    isPermissionThread,
    alreadyAskedBrief,
    alreadySentBank,
    alreadySentRateCard,
    alreadySentSamples,
    lastOutboundOfferedRateCard,
    lastOutboundOfferedSamples,
    lastOutboundBody,
    transcript: transcript || (isPermissionThread ? '(You just asked if they mind you putting together a quick free December promo flyer for their brand.)' : '(No earlier logged messages.)'),
    doNotRepeatNotes: notes.length ? notes.join(' | ') : 'Keep it fresh, human, and focused on moving to the next step.',
    portfolioUrl: (ctx.cfg && ctx.cfg.portfolio_url) || 'https://mrtee-xs.github.io/flyer-portfolio/',
    rateCardText: (ctx.cfg && ctx.cfg.promo_rate_card_text) || 'Single ₦3,000 | 3+1 FREE (4 flyers) ₦10,000 | 5+2 FREE (7 flyers) ₦18,000 | 10+4 FREE (14 flyers) ₦35,000 | Menu ₦8,000',
    bankTransferText: bankReady ? bankDetails : '[NOT SET YET — tell prospect you will send account details in a moment and set notify_balogun=true]',
  },
}];`,
    },
  },
});

const isBurstWinnerGate = ifElse({
  version: 2.2,
  config: {
    name: 'Is Burst Winner?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'winner-true',
            leftValue: expr('{{ $json.isBurstWinner }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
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
        temperature: 0.45,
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
        temperature: 0.4,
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
      text: expr('You are replying on WhatsApp as a real Lagos commercial flyer designer. Your tone is professional yet casual, sharp, and human — NEVER robotic, NEVER repetitive. Keep replies short (1–2 crisp sentences, 15–55 words max). NEVER reveal you are AI. NEVER emit <think> tags. NEVER invent prices. NEVER send any website URL or portfolio link.\n\nMAIN OBJECTIVE: Move every conversation smoothly toward a confirmed brief + paid booking without EVER asking the same question twice.\n\nSTRICT ANTI-BOT & ANTI-LOOP RULES:\n1. NEVER start with "I\'m Balogun", "Balogun here", "Studio MRTEE-XS", "a graphic designer here in Lagos", or "I came across your brand online" — ONLY say your name if they literally ask "who is this?"\n2. NEVER repeat a question you ALREADY asked in EARLIER CONVERSATION (if you already asked "Want me to drop the rate card?", NEVER ask it again — if they say "Ok"/"Yes"/"Sure", IMMEDIATELY send the rate card; if they say "I\'ll reach out later", just acknowledge warmly!).\n3. NEVER ask "which product should I highlight?" AFTER the prospect already sent product photos/images or picked a reference style!\n4. If they asked prices or said "I want a single flyer" / "I want the ₦10k pack", treat it as a PAID ORDER — NEVER call it a "free sample flyer"!\n5. Any polite decline ("we don\'t need flyers, thank you", "no thank you", "not interested") ALWAYS triggers OPT_OUT with a brief 1-line polite sign-off and ZERO pitch.\n\nCONVERSATION STATE & HARD CONSTRAINTS:\n{{ $json.doNotRepeatNotes }}\n\nOFFICIAL DECEMBER FLASH PROMO:\n{{ $json.rateCardText }}\n- Payment terms: 100% upfront on ₦3k, ₦8k & ₦10k packs; 50% deposit / 50% on delivery for ₦18k & ₦35k packs.\n- Revisions: 2 free revisions per flyer + 100% phone/spelling QC.\n- Bank details (ONLY share when prospect confirms they want to book/pay): {{ $json.bankTransferText }}\n\nPROSPECT INFO:\nBrand: {{ $json.brandName }} | Owner: {{ $json.ownerName || "Unknown" }} | Niche: {{ $json.niche }}\n\nEARLIER CONVERSATION (ALREADY SAID — DO NOT REPEAT):\n{{ $json.transcript }}\n\nPROSPECT\'S LATEST MESSAGE / BURST (REPLY DIRECTLY TO THIS):\n{{ $json.body }}\n\nHOW TO HANDLE EACH SITUATION:\n- Prospect says "Ok" / "Yes" / "Sure" / "Alright" right after YOU offered the rate card: IMMEDIATELY set intent="RATE_CARD", send_rate_card_image=true, and reply in 1 crisp line ("Here\'s my December promo rate card — feel free to reach out whenever you\'re ready!").\n- Paid order / selected a pack (e.g. "I want just a single flyer", "let\'s do 4 flyers", "I want to pay") OR sent product/reference photos during a PAID conversation:\n  * Confirm warmly (acknowledge their photos/reference if sent!), confirm the exact price (₦3,000 for 1 single flyer, 100% upfront — or chosen pack), share bank details cleanly ({{ $json.bankTransferText }}) if not already sent, and ask for the transfer receipt (+ any exact promo headline/price text ONLY if not yet given) so you start immediately.\n  * Set intent="HOT_READY_TO_PAY", new_status="Hot", heat="Hot", notify_balogun=true.\n- Sent product photos / reference image / "I just sent my products" / "This" (picking a style) on a FREE sample thread (not paid):\n  * Confirm clearly that you received their photos and preferred style and are getting to work on it now — DO NOT ask again what product to highlight!\n  * Set intent="BRIEF_COMPLETE_HANDOFF", new_status="Hot", heat="Hot", notify_balogun=true, alert_summary="Prospect sent photos/brief — ready for Balogun to design".\n- Sent payment screenshot/receipt AFTER bank details were sent:\n  * Thank them, confirm you\'re verifying the alert and starting production right away.\n  * Set intent="PAYMENT_RECEIPT", new_status="Hot", heat="Hot", notify_balogun=true.\n- First-time YES to free flyer offer (BEFORE they send photos & BEFORE you asked): Ask casually for their main product/December offer (or a quick product photo) so you can put it together. Set intent="FREE_FLYER_YES", new_status="Hot", heat="Hot", notify_balogun=true.\n- Asking rates / pricing: Set intent="RATE_CARD", send_rate_card_image=true. Give a crisp 1-line summary (₦3k single or 4 flyers for ₦10k) and ask which one they want to start with.\n- Asking for more designs / samples / portfolio: Set intent="SAMPLES", sample_category="food" (or "beauty"|"sme"), NEVER include any URL, say 1 casual line: "Sending over a few recent ones now — let me know which style fits your brand best."\n- Compliment / "thank you" / "I\'ll revert shortly" (WITHOUT declining): Thank them in 3–5 words and — ONLY if you have NOT already offered the rate card — offer to drop the quick rate card so they have it handy. If you already offered it, just say "Sounds good — reach out anytime you\'re ready!". Set intent="THANK_YOU_GIFT", new_status="Replied", heat="Warm".\n- Staff / gatekeeper ("we will inform management"): Acknowledge professionally and ask if you should drop the quick rate card so management has everything in one place. Set intent="GENERAL_CHAT", new_status="Replied", heat="Warm".\n- Wants tweak on a flyer already sent: Ask exact text/change needed. Set intent="FREE_TWEAK", notify_balogun=true.\n- Has in-house designer: Respect it gracefully in 1 short line. Set intent="IN_HOUSE_OBJECTION", new_status="Cold — Objection", heat="Cold".\n- Decline / Stop / "we don\'t need flyers" / "no thank you" / "not interested": Brief polite 1-line sign-off, ZERO pitch, ZERO rate card mention. Set intent="OPT_OUT", new_status="Opted Out", heat="Cold".\n\nReturn ONLY valid JSON:\n{"intent":"HOT_READY_TO_PAY|BRIEF_COMPLETE_HANDOFF|PAYMENT_RECEIPT|FREE_FLYER_YES|RATE_CARD|SAMPLES|THANK_YOU_GIFT|FREE_TWEAK|IN_HOUSE_OBJECTION|PRICE_OBJECTION|OPT_OUT|GENERAL_CHAT","reply_text":"...","send_rate_card_image":false,"sample_category":"none|food|beauty|sme","new_status":"Replied|Hot|Cold — Objection|Opted Out","heat":"Cold|Warm|Hot","notify_balogun":false,"alert_summary":""}'),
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

let intent = String(d.intent || 'GENERAL_CHAT');
let newStatus = String(d.new_status || 'Replied');
let heat = String(d.heat || 'Warm');
let sendRateCard = d.send_rate_card_image === true;
let sampleCategory = String(d.sample_category || 'none');
let replyText = String(d.reply_text || '').trim() ||
  'Got it — appreciate you getting back to me! Let me know what you\\'d like to do next.';
replyText = replyText.replace(/https?:\\/\\/mrtee-xs\\.github\\.io\\/flyer-portfolio\\/?/gi, '').replace(/\\s{2,}/g, ' ').trim();

// DETERMINISTIC OFFER-ACCEPTANCE GUARD:
// If our previous message offered the rate card or samples and prospect replies "Ok"/"Yes"/"Sure", ALWAYS deliver immediately!
const trimmedIn = String(ctx.body || '').trim();
const isShortAffirmative = /^(ok|okay|k|kk|yes|yeah|yep|yup|sure|alright|aight|pls|please|send|send it|drop it|go ahead|fine|cool|bet|of course|definitely|do|let'?s see)\\b/i.test(trimmedIn) && trimmedIn.length <= 45;

if (ctx.lastOutboundOfferedRateCard && isShortAffirmative && !ctx.alreadySentRateCard) {
  intent = 'RATE_CARD';
  sendRateCard = true;
  newStatus = 'Replied';
  heat = 'Warm';
  replyText = 'Here\\'s my December promo rate card — feel free to reach out whenever you\\'re ready!';
} else if (ctx.lastOutboundOfferedSamples && isShortAffirmative && !ctx.alreadySentSamples) {
  intent = 'SAMPLES';
  if (sampleCategory === 'none') sampleCategory = 'food';
  newStatus = 'Replied';
  heat = 'Warm';
  replyText = 'Sending over a few recent ones now — let me know which style fits your brand best.';
}

// HARD ANTI-LOOP & MEDIA GUARD: never repeat the same question or ignore received product photos!
const words = (s) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9\\s]/g, '').split(/\\s+/).filter(w => w.length > 2));
const prevW = words(ctx.lastOutboundBody);
const currW = words(replyText);
let overlap = 0;
if (prevW.size > 0 && currW.size > 0) {
  let inter = 0;
  for (const w of currW) if (prevW.has(w)) inter++;
  overlap = inter / Math.min(prevW.size, currW.size);
}

const repeatsBriefQuestion = ctx.alreadyAskedBrief && /(which|what).*(main |specific )?(product|offer|highlight|focus on)/i.test(replyText);
const repeatsRateCardOffer = !sendRateCard && ctx.lastOutboundOfferedRateCard && /(want me to (drop|send)|drop the quick rate card|see all the december pack)/i.test(replyText);
const wrongFreeOnPaid = ctx.isPaidFlow && /free sample flyer|free flyer/i.test(replyText);
const repeatedSameMessage = overlap >= 0.60;

if (repeatsRateCardOffer) {
  replyText = 'Sounds good — feel free to reach out anytime you\\'re ready!';
} else if (repeatsBriefQuestion || wrongFreeOnPaid || (repeatedSameMessage && !sendRateCard && intent !== 'SAMPLES')) {
  if (ctx.isPaidFlow && !ctx.alreadySentBank && !String(ctx.bankTransferText || '').includes('NOT SET YET')) {
    replyText = 'Got everything you sent — looks solid! For the single flyer (₦3,000 upfront), here are the payment details: ' + ctx.bankTransferText + '. Send the receipt once done and I\\'ll start right away.';
    intent = 'HOT_READY_TO_PAY';
    newStatus = 'Hot';
    heat = 'Hot';
  } else if (ctx.alreadySentBank && ctx.burstImageCount > 0) {
    replyText = 'Received, thank you! Checking this right now and getting straight to work on your design.';
    intent = 'PAYMENT_RECEIPT';
    newStatus = 'Hot';
    heat = 'Hot';
  } else if (ctx.inboundImagesTotal > 0 || ctx.burstImageCount > 0) {
    replyText = 'Got all your photos and style reference — I have everything I need now and will get to work on your design shortly!';
    intent = 'BRIEF_COMPLETE_HANDOFF';
    newStatus = 'Hot';
    heat = 'Hot';
  }
}

const cfg = ctx.cfg || {};
let mediaItems = [];

if (sendRateCard && cfg.rate_card_drive_file_id && !String(cfg.rate_card_drive_file_id).includes('PASTE_YOUR')) {
  mediaItems = [{
    mediaDriveId: String(cfg.rate_card_drive_file_id).trim(),
    mediaCaption: 'December Flash Promo Rate Card — Studio MRTEE-XS',
    mediaFilename: 'studio_mrtee_rate_card.jpg',
  }];
} else if ((sampleCategory && sampleCategory !== 'none') || intent === 'SAMPLES') {
  mediaItems = [
    { mediaDriveId: '14vbmxMdKHMNsbBjf-fIUu91neIWYmAxV', mediaCaption: 'These are a few of my recent designs', mediaFilename: '01_Grills_by_Kejii.jpg' },
    { mediaDriveId: '19AJlEAps0twbmr15euSBSmWPpTC8uD2F', mediaCaption: '', mediaFilename: '02_Ubana_Grill_House.jpg' },
    { mediaDriveId: '1_mMNS_D76GrEwfd36ZieOhRFToQHK2Gq', mediaCaption: '', mediaFilename: '03_TCMs_Chops.jpg' },
    { mediaDriveId: '1_JA1sAmcma_KuGQ1YCOaBV7faifg6Xba', mediaCaption: '', mediaFilename: '04_Nuban_Beauty.jpg' },
  ];
}

// Auto-pause bot for 6h after prospect finishes sending brief/photos or payment receipt so Balogun handles cleanly without bot interference
const autoTakeoverUntil = ['BRIEF_COMPLETE_HANDOFF', 'PAYMENT_RECEIPT'].includes(intent)
  ? new Date(Date.now() + 6 * 3600 * 1000).toISOString()
  : '';

const mediaDriveId = mediaItems[0] ? mediaItems[0].mediaDriveId : '';
const mediaCaption = mediaItems[0] ? mediaItems[0].mediaCaption : '';
const typingSeconds = Math.min(10, Math.max(4, Math.round(replyText.length / 30)));

return [{
  json: {
    ...ctx,
    intent,
    replyText,
    mediaItems,
    mediaDriveId,
    mediaCaption,
    hasMediaToSend: mediaItems.length > 0,
    newStatus,
    heat,
    autoTakeoverUntil,
    notifyBalogun: d.notify_balogun === true || ['BRIEF_COMPLETE_HANDOFF', 'FREE_FLYER_YES', 'HOT_READY_TO_PAY', 'PAYMENT_RECEIPT', 'FREE_TWEAK'].includes(intent),
    alertSummary: String(d.alert_summary || (ctx.brandName + ' (' + intent + '): ' + ctx.body.slice(0, 140))),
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
          'Human Takeover Until': expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.autoTakeoverUntil || "" }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'WA LID', displayName: 'WA LID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Heat', displayName: 'Heat', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Inbound At', displayName: 'Last Inbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Outbound At', displayName: 'Last Outbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Next Follow-Up At', displayName: 'Next Follow-Up At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Human Takeover Until', displayName: 'Human Takeover Until', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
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
                  .to(debounceBurstWait)
                  .to(fetchChatHistory)
                  .to(preparePromptContext)
                  .to(
                    isBurstWinnerGate.onTrue(
                      aiCloserChain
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
        )
    )
  );
