import { workflow, node, trigger, ifElse, languageModel, expr } from '@n8n/workflow-sdk';

const SHEET_ID = '10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs';
const MESSAGES_TABLE_ID = 'NT1HKMWhMlNUwJK5';
const BOSS_ROUTER_WORKFLOW_ID = '9NgKwtEnTblzeYGp';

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

// META BUSINESS AI ("AI" badge) PROTOCOL SHIELD:
// WhatsApp Business AI sets _data.bizBotType (e.g. "biz_1p") and/or _data.sourceType === "maiba" (Meta AI Business Assistant).
const d0 = (p._data && typeof p._data === 'object') ? p._data : {};
const bizBotType = String(d0.bizBotType || '').trim();
const sourceType = String(d0.sourceType || '').toLowerCase().trim();
const isMetaBusinessAi = !fromMe && (
  Boolean(bizBotType) ||
  sourceType === 'maiba' ||
  Boolean(d0.botResponseId) ||
  Boolean(d0.invokedBotWid) ||
  Boolean(d0.botPluginType)
);
if (isMetaBusinessAi) {
  return [{ json: { ignore: true, reason: 'Meta Business AI auto-agent ignored (' + (bizBotType || sourceType || 'bot') + ')' } }];
}

const vcardFallback = (Array.isArray(p.vCards) && p.vCards.length)
  ? p.vCards.join('\\n')
  : (Array.isArray(d0.vCards) && d0.vCards.length ? d0.vCards.join('\\n') : '');
const rawText = String(p.body || p.caption || vcardFallback || '').trim();
const hasMedia = p.hasMedia === true;
if (!rawText && !hasMedia) {
  return [{ json: { ignore: true, reason: 'Empty payload' } }];
}

// SENSORY GROUNDING: Preserve quoted/replied-to message context (fixes blind replies like "This")
const replyObj = (p.replyTo && typeof p.replyTo === 'object') ? p.replyTo : null;
const quotedObj = (p._data && p._data.quotedMsg && typeof p._data.quotedMsg === 'object') ? p._data.quotedMsg : null;
const hasQuote = Boolean(replyObj || quotedObj);
const quotedBody = String(
  (replyObj && replyObj.body) ||
  (quotedObj && (quotedObj.caption || quotedObj.body)) ||
  ''
).trim();
const quotedType = String(
  (quotedObj && quotedObj.type) ||
  (replyObj && replyObj._data && replyObj._data.type) ||
  ''
).toLowerCase();
const quotedHasMedia = Boolean(
  (replyObj && replyObj.hasMedia) ||
  ['image', 'video', 'document', 'sticker'].includes(quotedType)
);

let baseBody = rawText || (hasMedia ? '[Sent photo/image]' : '');
let normalizedBody = baseBody;
if (hasQuote) {
  let quotePrefix = '';
  if (quotedHasMedia && quotedBody) {
    quotePrefix = '[Replying to earlier image "' + quotedBody.slice(0, 110).replace(/\\s+/g, ' ') + '"] ';
  } else if (quotedHasMedia) {
    quotePrefix = '[Replying to an earlier image/design] ';
  } else if (quotedBody) {
    quotePrefix = '[Replying to: "' + quotedBody.slice(0, 110).replace(/\\s+/g, ' ') + '"] ';
  }
  normalizedBody = quotePrefix + baseBody;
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
    rawText,
    body: normalizedBody,
    hasMedia,
    hasQuote,
    quotedHasMedia,
    quotedBody: quotedBody.slice(0, 200),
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

// AUTHORIZED PRIVATE BOSS WHATSAPP COMMAND ROUTER (strictly whitelisted E164, inbound only!)
const bossListRaw = String(cfg.boss_whatsapp_numbers || '2349049907020');
const bossNumbers = new Set(
  bossListRaw.split(',').map(s => {
    let d = String(s || '').replace(/\\D+/g, '');
    if (/^0[789][01]\\d{8}$/.test(d)) d = '234' + d.slice(1);
    return d;
  }).filter(Boolean)
);
const normBossCheck = /^0[789][01]\\d{8}$/.test(phoneE164) ? ('234' + phoneE164.slice(1)) : phoneE164;
if (!msg.fromMe && normBossCheck && bossNumbers.has(normBossCheck)) {
  return [{
    json: {
      action: 'BOSS_COMMAND',
      session: msg.session,
      bossChatId: normBossCheck + '@c.us',
      bossRawChatId: msg.chatId,
      bossPhone: normBossCheck,
      msgId: msg.msgId,
      rawText: msg.rawText,
      body: msg.body,
      quotedBody: msg.quotedBody,
      hasQuote: msg.hasQuote,
      hasMedia: msg.hasMedia,
    },
  }];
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
      hasMedia: msg.hasMedia,
      takeoverUntil,
    },
  }];
}

// Ignore automated WhatsApp Business welcome / away / order-routing messages so our bot never argues with another auto-responder
const rawCheckText = String(msg.rawText || msg.body || '').trim();
const hasDesignOrHumanSignal = /\\b(flyer|flyers|poster|posters|design|designs|graphic|rate card|how much|charge|sample|portfolio|instagram|\\big\\b|email|e-mail|no thank|not interested|don'?t need|stop)\\b|@/i.test(rawCheckText);
const strippedSalutation = rawCheckText
  .replace(/^(?:(?:hi|hello|hey|good\\s+(?:morning|afternoon|evening|day)|greetings)\\b[^a-z0-9\\n]*[\\s\\n]*(?:and\\s+)?)+/i, '')
  .trim();
const autoStartRegex = /^(welcome to\\b|thank(s|\\s+you) for (contacting|checking in|messaging|reaching out|getting in touch|your (message|continued patronage|patronage))|you(?:'|’)?ve reached us outside|we are currently (away|closed|unavailable|offline)|our team is (currently )?(away|offline|unavailable)|this is an automated|please let us know how we can help|how (may|can) (we|i) (help|assist|be of service))/i;
const autoBodyRegex = /(\\bwelcome to\\s+[a-z0-9]|thank(s|\\s+you) for (contacting|checking in|messaging|reaching out|your continued patronage)|outside our business hours|our team is away|we will respond to your message first thing|all orders are (now )?placed via (our )?website|kindly place your order via (our )?website|for product info,\\s*type|for bookings,\\s*type|where are you located[\\s\\S]{0,40}(?:will|would) you like to see our menu|(?:will|would) you like to see our menu\\??)/i;
if (!msg.fromMe && !msg.hasMedia && !msg.hasQuote && !hasDesignOrHumanSignal && rawCheckText.length <= 1000 && (autoStartRegex.test(strippedSalutation) || autoBodyRegex.test(rawCheckText))) {
  return [{ json: { action: 'IGNORE', reason: 'WhatsApp Business auto-responder ignored' } }];
}

// PERSONAL CHAT SHIELD for inbound messages on main number
const designRegex = /\\b(flyer|flyers|poster|posters|design|designs|designer|graphic|graphics|rate|rates|price|pricing|promo|portfolio|menu design|banner|balogun|mrtee|3k|3,000|8k|8,000|10k|18k|35k)\\b/i;
if (!lead && !designRegex.test(msg.body)) {
  return [{ json: { action: 'IGNORE', reason: 'Personal Chat Shield: unknown sender without design keywords' } }];
}

// Check if lead opted out or under active 24h human takeover -> log passively to memory, DO NOT reply!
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
        hasMedia: msg.hasMedia,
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
    prevLastOutboundAt: lead ? String(lead['Last Outbound At'] || '') : '',
    prevOutreachStatus: lead ? String(lead['Outreach Status'] || '') : '',
    leadNum: lead ? String(lead['Lead #']) : '',
    brandName: lead ? String(lead['Brand Name']) : (msg.pushName || 'New Design Prospect'),
    ownerName: lead ? String(lead['Owner Name'] || '') : (msg.pushName || ''),
    niche: lead ? String(lead['Niche'] || 'Food & Retail') : 'Inbound Design Inquiry',
    session: msg.session,
    chatId: msg.chatId,
    waLid: msg.isLid ? msg.chatId : (lead ? String(lead['WA LID'] || '') : ''),
    phoneE164: phoneE164 || (lead ? String(lead['Phone (E164)'] || '') : '') || msg.chatId,
    msgId: msg.msgId,
    rawText: msg.rawText,
    body: msg.body,
    hasMedia: msg.hasMedia,
    hasQuote: msg.hasQuote,
    quotedHasMedia: msg.quotedHasMedia,
    quotedBody: msg.quotedBody,
    cfg,
  },
}];`,
    },
  },
});

const isBossCommand = ifElse({
  version: 2.2,
  config: {
    name: 'Boss Private Command?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'boss-cmd',
            leftValue: expr('{{ $json.action }}'),
            rightValue: 'BOSS_COMMAND',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const runBossRouter = node({
  type: 'n8n-nodes-base.executeWorkflow',
  version: 1.4,
  config: {
    name: 'Run Boss Command Router (WF5)',
    parameters: {
      source: 'database',
      workflowId: { __rl: true, mode: 'id', value: BOSS_ROUTER_WORKFLOW_ID },
      mode: 'once',
      options: { waitForSubWorkflow: false },
    },
    onError: 'continueRegularOutput',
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

// Log Balogun's manual phone replies into design_messages so AI never suffers memory amnesia when resuming after 24h
const logHumanTakeoverMessage = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Log Manual Human Reply (Data Table)',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          lead_num: expr('{{ String($("Personal Chat Shield, Takeover Check & Lead Match").first().json.leadNum || "") }}'),
          brand_name: expr('{{ $("Personal Chat Shield, Takeover Check & Lead Match").first().json.brandName }}'),
          wa_chat_id: expr('{{ $("Personal Chat Shield, Takeover Check & Lead Match").first().json.chatId }}'),
          phone_e164: expr('{{ $("Personal Chat Shield, Takeover Check & Lead Match").first().json.phoneE164 }}'),
          wa_message_id: expr('{{ $("Personal Chat Shield, Takeover Check & Lead Match").first().json.msgId }}'),
          direction: 'outbound',
          sent_by: 'human',
          message_type: expr('{{ $("Personal Chat Shield, Takeover Check & Lead Match").first().json.hasMedia ? "image" : "text" }}'),
          body: expr('{{ $("Personal Chat Shield, Takeover Check & Lead Match").first().json.body }}'),
          media_file_id: '',
          ai_intent: 'HUMAN_MANUAL',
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

const isLogOnlyGate = ifElse({
  version: 2.2,
  config: {
    name: 'Log Passive Inbound (Takeover/Opt-Out)?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'log-only',
            leftValue: expr('{{ $json.action }}'),
            rightValue: 'LOG_ONLY_NOTIFY',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const logPassiveInbound = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Log Passive Inbound Message (Data Table)',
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
          ai_intent: 'INBOUND_PASSIVE',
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
      routeMode: 'SKIP',
      skipReason: alreadyRepliedAfter ? 'Already replied after this message' : 'Superseded by newer message in burst',
    },
  }];
}

// Group ALL consecutive inbound messages after the last outbound reply into ONE combined burst
const lastOutId = latestOutbound ? Number(latestOutbound.id || 0) : 0;
const currentBurstRows = histRows.filter(m => m.direction === 'inbound' && Number(m.id || 0) > lastOutId);
const priorRows = histRows.filter(m => !(m.direction === 'inbound' && Number(m.id || 0) > lastOutId));

let burstImageCount = 0;
let burstHasQuoteToImage = Boolean(ctx.hasQuote && ctx.quotedHasMedia);
const burstTexts = [];
const plainBurstTexts = [];
for (const m of currentBurstRows) {
  const b = String(m.body || '').trim();
  const isImg = m.message_type === 'image' || b === '[Sent photo/image]' || b === '[Sent media/payment screenshot]';
  if (isImg) burstImageCount += 1;
  if (/^\\[Replying to (an )?earlier image/i.test(b)) burstHasQuoteToImage = true;
  if (b && b !== '[Sent photo/image]' && b !== '[Sent media/payment screenshot]') {
    burstTexts.push(b);
    const stripped = b.replace(/^\\[Replying to [^\\]]+\\]\\s*/i, '').trim();
    if (stripped && stripped !== '[Sent photo/image]') plainBurstTexts.push(stripped);
  }
}
if (!currentBurstRows.length) {
  if (ctx.hasMedia) burstImageCount = 1;
  if (ctx.body && ctx.body !== '[Sent photo/image]') burstTexts.push(ctx.body);
  if (ctx.rawText) plainBurstTexts.push(ctx.rawText);
}

const rawBurstText = plainBurstTexts.join('\\n').trim();
let latestBurstText = burstTexts.join('\\n');
if (burstImageCount > 0) {
  const imgNote = '[Prospect sent ' + burstImageCount + (burstImageCount === 1 ? ' image/photo' : ' images/photos') + ']';
  latestBurstText = latestBurstText ? (latestBurstText + '\\n' + imgNote) : imgNote;
}
if (!latestBurstText) latestBurstText = ctx.body;

// Deduplicate consecutive identical prior outbound rows so LLM context stays crisp
const cleanPriorRows = [];
for (const m of priorRows) {
  const prev = cleanPriorRows[cleanPriorRows.length - 1];
  if (prev && prev.direction === m.direction && String(prev.body) === String(m.body)) continue;
  cleanPriorRows.push(m);
}
const transcript = cleanPriorRows.slice(-12).map(m => (m.direction === 'inbound' ? 'PROSPECT: ' : 'YOU: ') + m.body).join('\\n');

const priorOutboundText = outboundRows.map(m => String(m.body || '')).join(' ');
const allInboundText = inboundRows.map(m => String(m.body || '')).join(' ') + ' ' + latestBurstText;
const lastOutboundBody = latestOutbound ? String(latestOutbound.body || '') : '';
const last3Outbounds = outboundRows.slice(-3).map(m => String(m.body || '')).filter(Boolean);

const inboundImagesTotal = histRows.filter(m =>
  m.direction === 'inbound' &&
  (m.message_type === 'image' || String(m.body) === '[Sent photo/image]' || String(m.body) === '[Sent media/payment screenshot]')
).length;

const isPaidFlow =
  outboundRows.some(m => m.ai_intent === 'RATE_CARD' || m.ai_intent === 'HOT_READY_TO_PAY') ||
  /\\b(charge|price|cost|single flyer|one flyer|1 flyer|starter pack|growth pack|campaign pack|menu design|design (?:a |my |our )?menu|price ?list design|design (?:a |my |our )?price ?list|3k|3,000|8k|8,000|10k|10,000|18k|18,000|35k|35,000|account|acct|bank|transfer|pay|payment|book|patronize)\\b/i.test(allInboundText);

const isPermissionThread = !isPaidFlow && (
  outboundRows.some(m => m.ai_intent === 'COLD_PERMISSION_OFFER') || (ctx.isKnownLead && !ctx.hasDriveFile)
);

const alreadyAskedBrief = /which (main |specific )?product|highlight|december offer|drop any handles|price points|what.*designed|what product or offer|what .* want .* on (the|your) flyer/i.test(priorOutboundText);
const alreadySentBank = /9049907020|\\bopay\\b/i.test(priorOutboundText);
const alreadySentRateCard = outboundRows.some(m => m.ai_intent === 'RATE_CARD');
const alreadySentSamples = outboundRows.some(m => m.ai_intent === 'SAMPLES');

// Tight offer-detection regexes (never false-fire on "free sample flyer" or passive "₦3,000 each" mentions!)
const lastOutboundOfferedRateCard = /(want me to|like me to|should i|would you like).*(rate card|pack options|pricing|rates)|drop the quick rate card|see my rate card/i.test(lastOutboundBody);
const lastOutboundOfferedSamples = !/free (sample )?flyer/i.test(lastOutboundBody) &&
  /(want to see|like to see|send|drop|share).*(recent (ones|designs|work)|past (work|designs)|samples|portfolio)/i.test(lastOutboundBody);

// Detect explicit chosen pack ONLY when in a real paid conversation
let selectedPack = null;
if (isPaidFlow) {
  const packSearch = rawBurstText + ' ' + inboundRows.slice(-4).map(m => String(m.body || '')).join(' ');
  if (/\\b(campaign pack|14 flyers|10\\s*\\+\\s*4|35k|35,000)\\b/i.test(packSearch)) {
    selectedPack = { name: 'Campaign Pack (14 flyers)', price: '₦35,000 (50% deposit = ₦17,500 upfront)' };
  } else if (/\\b(growth pack|7 flyers|5\\s*\\+\\s*2|18k|18,000)\\b/i.test(packSearch)) {
    selectedPack = { name: 'Growth Pack (7 flyers)', price: '₦18,000 (50% deposit = ₦9,000 upfront)' };
  } else if (/\\b(starter pack|4 flyers|3\\s*\\+\\s*1|10k|10,000)\\b/i.test(packSearch)) {
    selectedPack = { name: 'Starter Pack (4 flyers)', price: '₦10,000 upfront' };
  } else if (/\\b(menu design|design (?:a |my |our )?menu|price ?list design|design (?:a |my |our )?price ?list|8k|8,000)\\b/i.test(packSearch)) {
    selectedPack = { name: 'Menu / Price List Design', price: '₦8,000 upfront' };
  } else if (/\\b(single flyer|just a (single )?flyer|one flyer|1 flyer|3k|3,000)\\b/i.test(packSearch)) {
    selectedPack = { name: 'Single Flyer', price: '₦3,000 upfront' };
  }
}

const bankDetails = String((ctx.cfg && ctx.cfg.bank_transfer_details) || '').trim();
const bankReady = Boolean(bankDetails && !bankDetails.includes('PASTE_YOUR_BANK'));
const cleanBrand = String(ctx.brandName || 'your brand').replace(/\\s*\\([^)]*\\)\\s*/g, '').trim() || 'your brand';

// ============================================================================
// FIRST-PRINCIPLES DETERMINISTIC PRE-LLM ROUTER (0% HALLUCINATION ZONE)
// Deterministic business states NEVER touch a probabilistic LLM.
// ============================================================================
let routeMode = 'CALL_LLM';
let deterministicDecision = null;

const trimmedRaw = rawBurstText.trim();
const nonEmptyLines = trimmedRaw.split(/\\n+/).map(s => s.trim()).filter(Boolean);
const lastLine = nonEmptyLines.length ? nonEmptyLines[nonEmptyLines.length - 1] : '';

// PRIORITY 1: Frustration, anger, bot accusation, Pidgin pushback, or repetition complaint -> SILENT ESCALATE (ZERO msg sent + 24h pause + urgent alert)
const frustrationRegex = /\\b(mumu|fool|foolish|stupid|idiot|crazy|mad|nonsense|rubbish|scam|scammer|fraud|spam|spamming|bot|robot|automated|annoying|disturb|disturbing|harass|leave me alone|block you|report you|what is wrong with you|are you okay|are you alright)\\b|you don see|you dey craze|no be you|already sent|i just (sent|my) (my )?(product|products|photo|photos|pic|pics|image|images)|same (thing|question|message)|why (are you|do you) (still|keep)|stop (asking|sending|messaging|repeating)/i;

// PRIORITY 2: Clear opt-out / polite decline -> DETERMINISTIC polite close (NO pitch, NO rate card)
const clearOptOutRegex = /\\b(we |i )?(don'?t|do not|no longer) (need|want) (any )?(flyer|flyers|poster|posters|design|designs|graphic|graphics|this|your service)\\b|(?:^|\\n)\\s*(no\\s+thank(s|\\s+you)|not\\s+interested|no\\s+need|no\\s+please|stop|unsubscribe|remove me|don'?t message|do not message|please stop)\\b/i;
const asksPricingOrSamples = /rate|price|pricing|how much|charge|sample|portfolio/i.test(trimmedRaw);

// PRIORITY 5 regex (declared early so Priority 2.4 phone-referral check can safely exclude bank/payment asks)
const asksBankDetailsRegex = /\\b(send|drop|give|what is|share|your)\\b.*\\b(account|acct|bank|opay|payment detail|transfer detail)\\b|\\baccount (number|details?)\\b|\\bopay\\b.*\\b(number|account|details?)\\b/i;

// PRIORITY 2.4: WhatsApp Contact Card (vCard) & Direct Phone Referral Parser
const normalizePhoneDigits = (rawPhone) => {
  let d = String(rawPhone || '').replace(/\\D+/g, '');
  if (!d) return '';
  if (/^0[789][01]\\d{8}$/.test(d)) d = '234' + d.slice(1);
  return d;
};
const vcardBlocks = trimmedRaw.match(/BEGIN:VCARD[\\s\\S]*?END:VCARD/gi) || [];
const vcardContacts = [];
for (const blk of vcardBlocks) {
  const fnMatch = blk.match(/^FN[^:]*:(.+)$/im);
  const waidMatch = blk.match(/waid=(\\d{7,15})/i);
  const telMatch = blk.match(/^TEL[^:]*:(.+)$/im);
  const vName = fnMatch ? fnMatch[1].replace(/\\r/g, '').trim() : '';
  const vPhone = waidMatch ? waidMatch[1] : (telMatch ? normalizePhoneDigits(telMatch[1]) : '');
  vcardContacts.push({ name: vName, phone: vPhone });
}
const referredPhones = [];
if (!vcardContacts.length && trimmedRaw.length <= 240 && !asksBankDetailsRegex.test(trimmedRaw)) {
  const hasRefVerb = /\\b(reach out to|contact|message|whatsapp|dm|text|talk to|speak (?:to|with)|chat (?:with)?|send (?:it )?to)\\b/i.test(trimmedRaw);
  const hasRefTarget = /\\b(social media|manager|smm|marketing|brand manager|admin|team|boss|partner|owner|md|ceo|founder|her|him|them|this number|the number|on this)\\b/i.test(trimmedRaw);
  if (hasRefVerb && hasRefTarget) {
    const rawPhones = trimmedRaw.match(/(?:\\+?234[\\s-]?|0)[789][01]\\d[\\s-]?\\d{3}[\\s-]?\\d{4}/g) || [];
    for (const rp of rawPhones) {
      const np = normalizePhoneDigits(rp);
      if (np && np !== '2349049907020' && np !== '9049907020' && !referredPhones.includes(np)) {
        referredPhones.push(np);
      }
    }
  }
}

// PRIORITY 2.5: Explicit Email or Instagram channel redirect (NEVER argue "I only work via WhatsApp"!)
const emailMatch = trimmedRaw.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}/i);
const igHandleMatch = trimmedRaw.match(/@([a-z0-9._]{2,30})\\b/i);
const redirectsToEmail = Boolean(emailMatch) || /\\b(reach out|send|contact|forward|proposal|message)\\b.{0,35}\\b(email|e-mail|mail)\\b|\\bemail is the right channel\\b|\\bvia email\\b/i.test(trimmedRaw);
const redirectsToIg = /\\b(reach out|message|dm|contact|send|chat|text)\\b.{0,30}\\b(ig|instagram)\\b|\\b(through|via|on)\\s+(our\\s+)?(ig|instagram)\\b/i.test(trimmedRaw);
const lastOutboundAskedChannel = /(instagram|ig) handle|best email|email address/i.test(lastOutboundBody);
const alreadyAskedChannel = /(instagram|ig) handle|best email|email address/i.test(priorOutboundText);

// PRIORITY 3: Short affirmative right after rate card / samples offer
const shortAffirmativeRegex = /^(ok|okay|k|kk|yes|yeah|yep|yup|sure|alright|aight|pls|please|send|send it|drop it|go ahead|fine|cool|bet|of course|definitely|do|let'?s see|oya|abeg)\\b/i;
const isShortAffirmative = trimmedRaw.length > 0 && trimmedRaw.length <= 45 &&
  (shortAffirmativeRegex.test(trimmedRaw) || (nonEmptyLines.length <= 2 && shortAffirmativeRegex.test(lastLine)));

if (frustrationRegex.test(trimmedRaw)) {
  routeMode = 'SILENT_ESCALATE';
  deterministicDecision = {
    shouldSendReply: false,
    intent: 'ESCALATE_FRUSTRATED',
    replyText: '',
    sendRateCard: false,
    sampleCategory: 'none',
    newStatus: 'Hot',
    heat: 'Hot',
    autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    notifyBalogun: true,
    alertSummary: 'URGENT: Prospect frustrated/pushing back — AI stayed SILENT & paused 24h. Step in manually now.',
  };
} else if (clearOptOutRegex.test(trimmedRaw) && !asksPricingOrSamples && burstImageCount === 0) {
  routeMode = 'DETERMINISTIC_REPLY';
  deterministicDecision = {
    shouldSendReply: true,
    intent: 'OPT_OUT',
    replyText: 'No problem at all — wishing ' + cleanBrand + ' great sales this December!',
    sendRateCard: false,
    sampleCategory: 'none',
    newStatus: 'Opted Out',
    heat: 'Cold',
    autoTakeoverUntil: '',
    notifyBalogun: false,
    alertSummary: '',
  };
} else if (vcardContacts.length > 0) {
  routeMode = 'DETERMINISTIC_REPLY';
  const firstContact = vcardContacts[0];
  const firstName = firstContact.name ? firstContact.name.split(/\\s+/)[0].replace(/[^a-zA-Z0-9\\x27-]/g, '') : '';
  const contactSummary = vcardContacts
    .map(c => c.name ? (c.name + ' (' + (c.phone || 'no number') + ')') : (c.phone || 'Contact'))
    .join(', ');
  deterministicDecision = {
    shouldSendReply: true,
    intent: 'VCARD_REFERRAL',
    replyText: firstName
      ? ("Got it, thank you! I've noted " + firstName + "'s contact and will reach out directly.")
      : "Got it, thank you! I've noted the contact and will reach out directly.",
    sendRateCard: false,
    sampleCategory: 'none',
    newStatus: 'Replied',
    heat: 'Warm',
    autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    notifyBalogun: true,
    alertSummary: 'Contact card referral: ' + contactSummary + ' — reach out directly! AI paused 24h on this thread.',
  };
} else if (referredPhones.length > 0 && burstImageCount === 0) {
  routeMode = 'DETERMINISTIC_REPLY';
  deterministicDecision = {
    shouldSendReply: true,
    intent: 'VCARD_REFERRAL',
    replyText: "Got it, thank you! I've noted the contact and will reach out directly.",
    sendRateCard: false,
    sampleCategory: 'none',
    newStatus: 'Replied',
    heat: 'Warm',
    autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    notifyBalogun: true,
    alertSummary: 'Phone referral: ' + referredPhones.join(', ') + ' — reach out directly! AI paused 24h on this thread.',
  };
} else if (emailMatch && burstImageCount === 0) {
  routeMode = 'DETERMINISTIC_REPLY';
  deterministicDecision = {
    shouldSendReply: true,
    intent: 'CHANNEL_REDIRECT',
    replyText: "Got it, thank you! I'll send it across to " + emailMatch[0] + " — appreciate you pointing me in the right direction.",
    sendRateCard: false,
    sampleCategory: 'none',
    newStatus: 'Replied',
    heat: 'Warm',
    autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    notifyBalogun: true,
    alertSummary: 'Email redirect: ' + emailMatch[0] + ' — email proposal/samples directly. AI paused 24h.',
  };
} else if (((lastOutboundAskedChannel && trimmedRaw.length > 0 && trimmedRaw.length <= 100 && !asksPricingOrSamples) || (redirectsToIg && igHandleMatch)) && burstImageCount === 0) {
  routeMode = 'DETERMINISTIC_REPLY';
  deterministicDecision = {
    shouldSendReply: true,
    intent: 'CHANNEL_REDIRECT',
    replyText: "Got it, thank you! I'll reach out on Instagram — appreciate it.",
    sendRateCard: false,
    sampleCategory: 'none',
    newStatus: 'Replied',
    heat: 'Warm',
    autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    notifyBalogun: true,
    alertSummary: 'Instagram redirect: ' + trimmedRaw.slice(0, 120) + ' — DM them on IG. AI paused 24h.',
  };
} else if ((redirectsToIg || redirectsToEmail) && burstImageCount === 0) {
  routeMode = 'DETERMINISTIC_REPLY';
  if (alreadyAskedChannel) {
    deterministicDecision = {
      shouldSendReply: true,
      intent: 'CHANNEL_REDIRECT',
      replyText: redirectsToEmail
        ? "Got it — I'll send it via email. Appreciate the direction!"
        : "Got it — I'll reach out on Instagram. Appreciate it!",
      sendRateCard: false,
      sampleCategory: 'none',
      newStatus: 'Replied',
      heat: 'Warm',
      autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      notifyBalogun: true,
      alertSummary: (redirectsToEmail ? 'Email' : 'Instagram') + ' redirect: "' + trimmedRaw.slice(0, 120) + '" — AI paused 24h.',
    };
  } else {
    deterministicDecision = {
      shouldSendReply: true,
      intent: 'CHANNEL_REDIRECT_ASK',
      replyText: redirectsToIg
        ? "Sure thing! What's the best Instagram handle so I reach out straight there?"
        : "Sure thing! What's the best email address so I send it straight across?",
      sendRateCard: false,
      sampleCategory: 'none',
      newStatus: 'Replied',
      heat: 'Warm',
      autoTakeoverUntil: '',
      notifyBalogun: false,
      alertSummary: '',
    };
  }
} else if (lastOutboundOfferedRateCard && isShortAffirmative && !alreadySentRateCard && burstImageCount === 0) {
  routeMode = 'DETERMINISTIC_REPLY';
  deterministicDecision = {
    shouldSendReply: true,
    intent: 'RATE_CARD',
    replyText: "Here's my December promo rate card — feel free to reach out whenever you're ready!",
    sendRateCard: true,
    sampleCategory: 'none',
    newStatus: 'Replied',
    heat: 'Warm',
    autoTakeoverUntil: '',
    notifyBalogun: false,
    alertSummary: '',
  };
} else if (lastOutboundOfferedSamples && isShortAffirmative && !alreadySentSamples && burstImageCount === 0) {
  routeMode = 'DETERMINISTIC_REPLY';
  deterministicDecision = {
    shouldSendReply: true,
    intent: 'SAMPLES',
    replyText: 'Sending over a few recent ones now — let me know which style fits your brand best.',
    sendRateCard: false,
    sampleCategory: 'food',
    newStatus: 'Replied',
    heat: 'Warm',
    autoTakeoverUntil: '',
    notifyBalogun: false,
    alertSummary: '',
  };
} else if (burstImageCount > 0 || (burstHasQuoteToImage && trimmedRaw.length <= 45)) {
  // SENSORY BOUNDARY: AI cannot see images -> handle 100% deterministically & truthfully, ZERO visual guessing!
  routeMode = 'DETERMINISTIC_REPLY';
  if (alreadySentBank && burstImageCount > 0) {
    deterministicDecision = {
      shouldSendReply: true,
      intent: 'PAYMENT_RECEIPT',
      replyText: 'Got it, thank you! Reviewing what you sent right now and will get back to you shortly.',
      sendRateCard: false,
      sampleCategory: 'none',
      newStatus: 'Hot',
      heat: 'Hot',
      autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      notifyBalogun: true,
      alertSummary: 'Prospect sent ' + burstImageCount + ' image(s) AFTER bank details (likely payment receipt or extra assets). AI paused 24h.',
    };
  } else if (isPaidFlow && !alreadySentBank && bankReady) {
    const packLine = selectedPack
      ? ('For the ' + selectedPack.name + ' (' + selectedPack.price + '), here are the payment details: ' + bankDetails + ". Drop the receipt once sent and I'll get straight to work.")
      : ('Here are the payment details whenever you are ready to lock it in (₦3,000 single flyer or ₦10,000 for 4 flyers): ' + bankDetails + '. Drop the receipt once sent!');
    deterministicDecision = {
      shouldSendReply: true,
      intent: 'HOT_READY_TO_PAY',
      replyText: 'Got what you sent — thank you! ' + packLine,
      sendRateCard: false,
      sampleCategory: 'none',
      newStatus: 'Hot',
      heat: 'Hot',
      autoTakeoverUntil: '',
      notifyBalogun: true,
      alertSummary: 'PAID LEAD sent ' + (burstImageCount > 0 ? (burstImageCount + ' photo(s)') : 'quoted style pick') + ' — OPay details sent automatically!',
    };
  } else {
    deterministicDecision = {
      shouldSendReply: true,
      intent: 'BRIEF_COMPLETE_HANDOFF',
      replyText: 'Got everything you sent — thank you! I have what I need now and will get back to you shortly.',
      sendRateCard: false,
      sampleCategory: 'none',
      newStatus: 'Hot',
      heat: 'Hot',
      autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      notifyBalogun: true,
      alertSummary: 'Prospect sent ' + (burstImageCount > 0 ? (burstImageCount + ' product/reference photo(s)') : 'quoted style reference') + ' — ready for Balogun to design! AI paused 24h.',
    };
  }
} else if (asksBankDetailsRegex.test(trimmedRaw) && bankReady) {
  routeMode = 'DETERMINISTIC_REPLY';
  deterministicDecision = {
    shouldSendReply: true,
    intent: 'HOT_READY_TO_PAY',
    replyText: 'Here are the payment details: ' + bankDetails + ". Drop the receipt once sent and I'll get straight to work!",
    sendRateCard: false,
    sampleCategory: 'none',
    newStatus: 'Hot',
    heat: 'Hot',
    autoTakeoverUntil: '',
    notifyBalogun: true,
    alertSummary: 'Prospect explicitly asked for bank/OPay payment details — sent deterministically.',
  };
}

// Compute crisp single-value STAGE + compact factual state for LLM (cuts prompt bloat by >60%)
let stage = 'INBOUND_INQUIRY';
if (alreadySentBank) stage = 'PAID_AWAITING_RECEIPT';
else if (isPaidFlow) stage = 'PAID_ORDER_ACTIVE';
else if (isPermissionThread && alreadyAskedBrief) stage = 'FREE_SAMPLE_BRIEF_ASKED';
else if (isPermissionThread) stage = 'COLD_PERMISSION_SENT';
else if (ctx.hasDriveFile) stage = 'POST_BESPOKE_FLYER';

const factsList = [];
factsList.push('STAGE=' + stage);
if (selectedPack) factsList.push('CHOSEN_PACK=' + selectedPack.name + ' (' + selectedPack.price + ')');
if (alreadyAskedBrief) factsList.push('BRIEF_ALREADY_ASKED=true (DO NOT ask what product/offer to highlight again)');
if (alreadySentRateCard) factsList.push('RATE_CARD_ALREADY_SENT=true (do not resend unless asked)');
if (alreadySentSamples) factsList.push('SAMPLES_ALREADY_SENT=true (do not resend unless asked)');
if (alreadySentBank) factsList.push('BANK_ALREADY_SENT=true (do not resend unless asked)');
if (inboundImagesTotal > 0) factsList.push('IMAGES_RECEIVED_TOTAL=' + inboundImagesTotal + ' (you CANNOT view images; never claim to see details inside photos)');
if (lastOutboundOfferedRateCard && !alreadySentRateCard) factsList.push('LAST_MSG_OFFERED_RATE_CARD=true (do not offer it again)');

return [{
  json: {
    ...ctx,
    isBurstWinner: true,
    routeMode,
    deterministicDecision,
    stage,
    body: latestBurstText,
    rawBurstText,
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
    last3Outbounds,
    selectedPack,
    transcript: transcript || (isPermissionThread ? '(You asked if they mind you making a quick free December promo flyer for their brand.)' : '(No earlier messages.)'),
    stateSummary: factsList.join('\\n'),
    rateCardText: (ctx.cfg && ctx.cfg.promo_rate_card_text) || 'Single Flyer: ₦3,000 (reg ₦7k) | Starter Pack (3+1 FREE = 4 flyers): ₦10,000 | Growth Pack (5+2 FREE = 7 flyers): ₦18,000 (50% deposit) | Campaign Pack (10+4 FREE = 14 flyers): ₦35,000 (50% deposit) | Menu / Price List: ₦8,000',
    bankTransferText: bankReady ? bankDetails : '[NOT_SET]',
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

const needsLlmGate = ifElse({
  version: 2.2,
  config: {
    name: 'Needs LLM Call?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'call-llm',
            leftValue: expr('{{ $json.routeMode }}'),
            rightValue: 'CALL_LLM',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

// Upgraded from 4B edge SLM (nemotron-3.5-bolt-e4b) -> 120B/12B flagship Nemotron 3.5 Super + low temperature (0.15)
const nvidiaCloserModel = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatNvidia',
  version: 1,
  config: {
    name: 'NVIDIA Nemotron Closer (Free)',
    credentials: {
      nvidiaApi: { id: 'T7JSFgWCwbFGcz8y', name: 'NVIDIA Nemotron account' },
    },
    parameters: {
      model: expr('{{ "nvidia/nemotron-3.5-super-vl-120b-a12b" }}'),
      options: {
        temperature: 0.15,
        maxTokens: 3072,
        timeout: 25000,
        maxRetries: 1,
      },
    },
  },
});

// Upgraded fallback from flash-lite -> full Gemini 3 Flash Preview at temperature 0.15
const groqFallback = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatGoogleGemini',
  version: 1.1,
  config: {
    name: 'Gemini Fallback Model',
    credentials: {
      googlePalmApi: { id: 'jay7Bd52IkhpiXCs', name: 'Google Gemini(PaLM) Api account' },
    },
    parameters: {
      modelName: 'models/gemini-3-flash-preview',
      options: {
        temperature: 0.15,
        maxOutputTokens: 1024,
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
      messages: {
        messageValues: [
          {
            type: 'SystemMessagePromptTemplate',
            message: `You are a Lagos commercial flyer designer replying on WhatsApp. Tone: natural, warm, sharp, concise (1-2 short sentences, 12-50 words).

HARD TRUTH & ANTI-HALLUCINATION LAWS (NEVER VIOLATE):
1. GROUNDING ONLY: Use ONLY the exact prices and bank details supplied in the user prompt. NEVER invent a discount, custom quote, new price, delivery promise, bank name, account number, or URL.
2. NEVER reveal you are AI. NEVER emit <think> tags. NEVER introduce yourself ("I'm Balogun", "Studio MRTEE-XS") unless they literally ask "who is this?".
3. NEVER claim to see inside images (you cannot view images).
4. NEVER repeat a question already asked in TRANSCRIPT or marked true in STATE.
5. In STAGE=PAID_ORDER_ACTIVE or PAID_AWAITING_RECEIPT, NEVER call it a "free sample flyer".
6. ABSTAIN WHEN UNSURE (ESCALATE_HUMAN): If the prospect asks for services NOT on the rate card (logo, branding, video, website, printing, bulk custom discount), asks something confusing/off-topic, or you are NOT 100% certain of the right grounded answer -> DO NOT GUESS! Return intent="ESCALATE_HUMAN", reply_text="", notify_balogun=true so a human replies manually.
7. Set sample_category="food"|"beauty"|"sme" ONLY when intent="SAMPLES"; otherwise ALWAYS set sample_category="none".
8. NEVER argue "I only work via WhatsApp" — if a prospect asks to be contacted by email or Instagram, politely accept and stop pitching on WhatsApp.

ROUTING GUIDE:
- Asking prices/rates -> intent="RATE_CARD", send_rate_card_image=true. Give 1 crisp line (₦3,000 single or 4 flyers for ₦10,000) and ask which fits best.
- Chose a paid pack / wants to book -> intent="HOT_READY_TO_PAY", new_status="Hot", heat="Hot", notify_balogun=true. Confirm exact pack & price, share bank details (if BANK_ALREADY_SENT is false), and ask for the transfer receipt (+ product photo/headline only if BRIEF_ALREADY_ASKED is false).
- Asking for more designs / samples / portfolio -> intent="SAMPLES", sample_category="food" (or "beauty"/"sme"), NEVER send any URL, reply: "Sending over a few recent ones now — let me know which style fits your brand best."
- Bare greeting ONLY ("Good morning", "Good afternoon", "Hi", "Hello" with NO yes/ok/sure/interested) -> DO NOT set FREE_FLYER_YES or Hot! Greet back warmly in 1 crisp line and casually check if they would like that free December sample flyer. Set intent="GENERAL_CHAT", new_status="Replied", heat="Warm", notify_balogun=false.
- First-time explicit YES to free flyer offer (STAGE=COLD_PERMISSION_SENT, BRIEF_ALREADY_ASKED=false AND they explicitly agree like "Yes", "Ok", "Sure", "Let's see", "Go ahead") -> intent="FREE_FLYER_YES", new_status="Hot", heat="Hot", notify_balogun=true. Ask casually for their main product/December offer (or a quick product photo).
- Compliment / "thank you" / "I'll revert later" -> intent="THANK_YOU_GIFT", new_status="Replied", heat="Warm". Acknowledge warmly; offer the rate card ONLY if RATE_CARD_ALREADY_SENT and LAST_MSG_OFFERED_RATE_CARD are both false.
- Gatekeeper ("will inform management") -> intent="GENERAL_CHAT", new_status="Replied", heat="Warm". Acknowledge politely; offer rate card only if not already offered/sent.
- Wants edit/tweak on a delivered flyer -> intent="FREE_TWEAK", new_status="Hot", heat="Hot", notify_balogun=true. Ask exact change needed.
- Has in-house designer -> intent="IN_HOUSE_OBJECTION", new_status="Cold — Objection", heat="Cold". Respect gracefully in 1 short line.
- Decline / not interested -> intent="OPT_OUT", new_status="Opted Out", heat="Cold". Brief polite sign-off, zero pitch.

Output STRICT JSON ONLY (no markdown fences, no commentary):
{"intent":"HOT_READY_TO_PAY|FREE_FLYER_YES|RATE_CARD|SAMPLES|THANK_YOU_GIFT|FREE_TWEAK|IN_HOUSE_OBJECTION|PRICE_OBJECTION|OPT_OUT|GENERAL_CHAT|ESCALATE_HUMAN","reply_text":"...","send_rate_card_image":false,"sample_category":"none|food|beauty|sme","new_status":"Replied|Hot|Cold — Objection|Opted Out","heat":"Cold|Warm|Hot","notify_balogun":false,"alert_summary":""}`,
          },
        ],
      },
      text: expr('PROSPECT: {{ $json.brandName }} | Owner: {{ $json.ownerName || "Unknown" }} | Niche: {{ $json.niche }}\n\nSTATE:\n{{ $json.stateSummary }}\n\nOFFICIAL OFFER (ONLY VALID PRICES):\n{{ $json.rateCardText }}\nPayment terms: 100% upfront on ₦3,000, ₦8,000 & ₦10,000; 50% deposit on ₦18,000 (₦9,000) & ₦35,000 (₦17,500). 2 free revisions per flyer.\nOFFICIAL BANK DETAILS (share ONLY when booking/paying): {{ $json.bankTransferText }}\n\nRECENT TRANSCRIPT (ALREADY SAID — DO NOT REPEAT):\n{{ $json.transcript }}\n\nLATEST PROSPECT MESSAGE (REPLY DIRECTLY TO THIS):\n{{ $json.body }}'),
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
const cfg = ctx.cfg || {};

function buildMediaItems(sendRateCard, sampleCategory, intent) {
  if (sendRateCard && cfg.rate_card_drive_file_id && !String(cfg.rate_card_drive_file_id).includes('PASTE_YOUR')) {
    return [{
      mediaDriveId: String(cfg.rate_card_drive_file_id).trim(),
      mediaCaption: 'December Flash Promo Rate Card — Studio MRTEE-XS',
      mediaFilename: 'studio_mrtee_rate_card.jpg',
    }];
  }
  if (intent === 'SAMPLES' || (sampleCategory && sampleCategory !== 'none' && !sendRateCard)) {
    return [
      { mediaDriveId: '14vbmxMdKHMNsbBjf-fIUu91neIWYmAxV', mediaCaption: 'These are a few of my recent designs', mediaFilename: '01_Grills_by_Kejii.jpg' },
      { mediaDriveId: '19AJlEAps0twbmr15euSBSmWPpTC8uD2F', mediaCaption: '', mediaFilename: '02_Ubana_Grill_House.jpg' },
      { mediaDriveId: '1_mMNS_D76GrEwfd36ZieOhRFToQHK2Gq', mediaCaption: '', mediaFilename: '03_TCMs_Chops.jpg' },
      { mediaDriveId: '1_JA1sAmcma_KuGQ1YCOaBV7faifg6Xba', mediaCaption: '', mediaFilename: '04_Nuban_Beauty.jpg' },
    ];
  }
  return [];
}

function makeSilentEscalation(reason, intentCode) {
  return [{
    json: {
      ...ctx,
      shouldSendReply: false,
      intent: intentCode || 'ESCALATE_FIREWALL',
      replyText: '',
      mediaItems: [],
      mediaDriveId: '',
      mediaCaption: '',
      hasMediaToSend: false,
      newStatus: ctx.prevOutreachStatus || 'Hot',
      heat: 'Hot',
      autoTakeoverUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      notifyBalogun: true,
      alertSummary: reason,
      firewallBlocked: true,
      typingSeconds: 0,
    },
  }];
}

// ============================================================================
// PATH A: DETERMINISTIC / SILENT ROUTE (BYPASSED LLM COMPLETELY!)
// ============================================================================
if (ctx.routeMode !== 'CALL_LLM' && ctx.deterministicDecision) {
  const det = ctx.deterministicDecision;
  const mediaItems = det.shouldSendReply ? buildMediaItems(det.sendRateCard, det.sampleCategory, det.intent) : [];
  const replyText = String(det.replyText || '').trim();
  const typingSeconds = replyText ? Math.min(8, Math.max(3, Math.round(replyText.length / 32))) : 0;
  return [{
    json: {
      ...ctx,
      shouldSendReply: det.shouldSendReply === true && Boolean(replyText),
      intent: det.intent,
      replyText,
      mediaItems,
      mediaDriveId: mediaItems[0] ? mediaItems[0].mediaDriveId : '',
      mediaCaption: mediaItems[0] ? mediaItems[0].mediaCaption : '',
      hasMediaToSend: mediaItems.length > 0,
      newStatus: det.newStatus || 'Replied',
      heat: det.heat || 'Warm',
      autoTakeoverUntil: det.autoTakeoverUntil || '',
      notifyBalogun: det.notifyBalogun === true,
      alertSummary: det.alertSummary || (ctx.brandName + ' (' + det.intent + '): ' + String(ctx.body || '').slice(0, 140)),
      firewallBlocked: false,
      typingSeconds,
    },
  }];
}

// ============================================================================
// PATH B: POST-GENERATION FACT & ANTI-HALLUCINATION FIREWALL (7 GATES)
// Fail CLOSED (SILENT_ESCALATE) on ANY hallucination, bad JSON, or loop!
// ============================================================================
let raw = String($json.text || $json.output || $json.content || '');
raw = raw.replace(/<think>[\\s\\S]*?<\\/think>/gi, '').replace(/<think>[\\s\\S]*$/gi, '');
raw = raw.replace(/\`\`\`(?:json)?/gi, '').trim();
const jm = raw.match(/\\{[\\s\\S]*\\}/);

let d = null;
try {
  d = jm ? JSON.parse(jm[0]) : null;
} catch (e) {
  d = null;
}

const VALID_INTENTS = new Set([
  'HOT_READY_TO_PAY', 'BRIEF_COMPLETE_HANDOFF', 'PAYMENT_RECEIPT',
  'FREE_FLYER_YES', 'RATE_CARD', 'SAMPLES', 'THANK_YOU_GIFT',
  'FREE_TWEAK', 'IN_HOUSE_OBJECTION', 'PRICE_OBJECTION',
  'OPT_OUT', 'GENERAL_CHAT', 'ESCALATE_HUMAN'
]);

// GATE 1: Strict JSON + Intent Enum Validation (NEVER send canned spam on parse error!)
if (!d || typeof d !== 'object' || !VALID_INTENTS.has(String(d.intent || ''))) {
  return makeSilentEscalation('AI output failed strict JSON schema validation — stayed silent & paused 24h.', 'ESCALATE_PARSE_FAIL');
}

let intent = String(d.intent);
let newStatus = ['Replied', 'Hot', 'Cold — Objection', 'Opted Out'].includes(String(d.new_status || '')) ? String(d.new_status) : 'Replied';
let heat = ['Cold', 'Warm', 'Hot'].includes(String(d.heat || '')) ? String(d.heat) : 'Warm';
let sendRateCard = d.send_rate_card_image === true || intent === 'RATE_CARD';
let sampleCategory = intent === 'SAMPLES' ? (['food', 'beauty', 'sme'].includes(String(d.sample_category || '')) ? String(d.sample_category) : 'food') : 'none';
let replyText = String(d.reply_text || '').trim();

// GATE 2: Explicit LLM Abstention (out-of-scope / uncertain -> silent human handoff)
if (intent === 'ESCALATE_HUMAN' || !replyText) {
  return makeSilentEscalation(
    String(d.alert_summary || 'AI abstained (out-of-scope or uncertain) — stayed silent & paused 24h. Please reply manually.'),
    'ESCALATE_HUMAN'
  );
}

// Strip any leaked URLs or markdown formatting
replyText = replyText
  .replace(/https?:\\/\\/\\S+/gi, '')
  .replace(/mrtee-xs\\.github\\.io\\S*/gi, '')
  .replace(/\\s{2,}/g, ' ')
  .trim();
if (!replyText || replyText.length > 420) {
  return makeSilentEscalation('AI reply empty after URL strip or exceeded 420 chars — blocked & paused 24h.', 'ESCALATE_LENGTH');
}

// GATE 3: Price Whitelist Firewall (Zero hallucinated Naira prices EVER!)
const OFFICIAL_PRICES = new Set([3000, 7000, 8000, 9000, 10000, 17500, 18000, 35000]);
const badPrices = [];
const nairaRegex = /(?:₦|ngn\\s*|naira\\s*)([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*(k)?/gi;
let pm;
while ((pm = nairaRegex.exec(replyText)) !== null) {
  let val = Number(pm[1].replace(/,/g, ''));
  if (pm[2]) val = val * 1000;
  if (!Number.isNaN(val) && val > 0 && !OFFICIAL_PRICES.has(val)) {
    badPrices.push(pm[0]);
  }
}
// Also check bare shorthand like "5k" or "15k" (excluding "24k gold" / "18k gold" jewelry terms)
const bareKRegex = /\\b(\\d{1,3}(?:\\.\\d+)?)k\\b(?!\\s*(?:gold|karat|carat|followers|views|likes))/gi;
while ((pm = bareKRegex.exec(replyText)) !== null) {
  const val = Number(pm[1]) * 1000;
  if (!Number.isNaN(val) && val > 0 && !OFFICIAL_PRICES.has(val)) {
    badPrices.push(pm[0]);
  }
}
if (badPrices.length > 0) {
  return makeSilentEscalation('HALLUCINATION BLOCKED: Unauthorized price(s) [' + badPrices.join(', ') + '] in AI draft: "' + replyText.slice(0, 140) + '"', 'ESCALATE_BAD_PRICE');
}

// GATE 4: Bank Account & Bank Name Integrity Firewall
const tenDigitMatches = replyText.match(/\\b\\d{10}\\b/g) || [];
const knownContextBlob = String(ctx.transcript || '') + ' ' + String(ctx.body || '') + ' ' + String(ctx.bankTransferText || '');
for (const num of tenDigitMatches) {
  if (num !== '9049907020' && !knownContextBlob.includes(num)) {
    return makeSilentEscalation('HALLUCINATION BLOCKED: Unknown 10-digit account/number [' + num + '] in AI draft.', 'ESCALATE_BAD_BANK');
  }
}
const elevenDigitPhones = replyText.match(/\\b0[789][01]\\d{8}\\b/g) || [];
for (const ph of elevenDigitPhones) {
  if (!knownContextBlob.includes(ph)) {
    return makeSilentEscalation('HALLUCINATION BLOCKED: Unverified phone number [' + ph + '] in AI draft.', 'ESCALATE_BAD_PHONE');
  }
}
if (/\\b(gtbank|gtb|access bank|zenith bank|uba|first bank|kuda|palmpay|moniepoint|fidelity|wema|sterling|polaris|stanbic)\\b/i.test(replyText)) {
  return makeSilentEscalation('HALLUCINATION BLOCKED: Unauthorized bank name mentioned in AI draft (only OPay is valid).', 'ESCALATE_BAD_BANK');
}

// GATE 5: Visual & AI-Identity Hallucination Firewall
const fakeVisionRegex = /\\b(i (can )?see (the|your)|in (the|your) (photo|picture|image)|nice (necklace|earring|jewelry|ring|dress|food|burger|rice|bottle|logo)|looks (delicious|tasty|yummy|stunning in the photo))\\b/i;
if (fakeVisionRegex.test(replyText)) {
  return makeSilentEscalation('HALLUCINATION BLOCKED: Blind AI claimed to see inside an image: "' + replyText.slice(0, 120) + '"', 'ESCALATE_FAKE_VISION');
}
const botLeakRegex = /\\b(as an ai|i am an ai|i'm an ai|language model|chatgpt|nemotron|automated bot|automated assistant)\\b/i;
if (botLeakRegex.test(replyText)) {
  return makeSilentEscalation('HALLUCINATION BLOCKED: AI identity leak caught before sending.', 'ESCALATE_BOT_LEAK');
}

// GATE 6: Strip unwanted robotic intro unless prospect asked "who is this?"
const askedWhoIsThis = /\\b(who (is|are) (this|you)|what('?s| is) your name|may i know who)\\b/i.test(String(ctx.rawBurstText || ''));
if (!askedWhoIsThis) {
  replyText = replyText.replace(/^(hi|hello|hey|good (morning|afternoon|evening))[,!\\s]*(i'?m|this is)\\s+balogun(\\s*\\(studio mrtee-xs\\))?[,!.\\s-]*/i, '').trim();
  if (replyText) replyText = replyText.charAt(0).toUpperCase() + replyText.slice(1);
}

// GATE 7: Multi-Turn Anti-Repeat (Last 3 Outbound Turns) & Paid/Free State Consistency Firewall
const words = (s) => new Set(String(s || '').toLowerCase().replace(/[^a-z0-9\\s]/g, '').split(/\\s+/).filter(w => w.length > 2));
const currW = words(replyText);
let maxOverlap = 0;
const recentOutList = Array.isArray(ctx.last3Outbounds) ? ctx.last3Outbounds : (ctx.lastOutboundBody ? [ctx.lastOutboundBody] : []);
for (const prevOut of recentOutList) {
  const prevW = words(prevOut);
  if (prevW.size > 0 && currW.size > 0) {
    let inter = 0;
    for (const w of currW) if (prevW.has(w)) inter++;
    const ov = inter / Math.min(prevW.size, currW.size);
    if (ov > maxOverlap) maxOverlap = ov;
  }
}

const repeatsBriefQuestion = ctx.alreadyAskedBrief && /(which|what).*(main |specific )?(product|offer|highlight|focus on)/i.test(replyText);
const repeatsRateCardOffer = !sendRateCard && ctx.lastOutboundOfferedRateCard && /(want me to (drop|send)|drop the quick rate card|see all the december pack)/i.test(replyText);
const wrongFreeOnPaid = ctx.isPaidFlow && /\\bfree (sample )?flyer\\b/i.test(replyText);
const repeatedPriorTurn = maxOverlap >= 0.60 && !sendRateCard && intent !== 'SAMPLES';

if (repeatsRateCardOffer && maxOverlap < 0.60) {
  replyText = "Sounds good — feel free to reach out anytime you're ready!";
} else if (repeatsBriefQuestion || wrongFreeOnPaid || repeatedPriorTurn) {
  const reason = wrongFreeOnPaid
    ? 'HALLUCINATION BLOCKED: AI said "free flyer" on a PAID order.'
    : repeatsBriefQuestion
      ? 'LOOP BLOCKED: AI tried to repeat brief question already asked.'
      : 'LOOP BLOCKED: AI reply overlapped >=60% with one of the last 3 outbound messages.';
  return makeSilentEscalation(reason + ' Draft was: "' + replyText.slice(0, 140) + '"', 'ESCALATE_LOOP_BLOCKED');
}

const mediaItems = buildMediaItems(sendRateCard, sampleCategory, intent);
const autoTakeoverUntil = ['BRIEF_COMPLETE_HANDOFF', 'PAYMENT_RECEIPT'].includes(intent)
  ? new Date(Date.now() + 24 * 3600 * 1000).toISOString()
  : '';
const typingSeconds = Math.min(10, Math.max(4, Math.round(replyText.length / 30)));

return [{
  json: {
    ...ctx,
    shouldSendReply: true,
    intent,
    replyText,
    mediaItems,
    mediaDriveId: mediaItems[0] ? mediaItems[0].mediaDriveId : '',
    mediaCaption: mediaItems[0] ? mediaItems[0].mediaCaption : '',
    hasMediaToSend: mediaItems.length > 0,
    newStatus,
    heat,
    autoTakeoverUntil,
    notifyBalogun: d.notify_balogun === true || ['BRIEF_COMPLETE_HANDOFF', 'FREE_FLYER_YES', 'HOT_READY_TO_PAY', 'PAYMENT_RECEIPT', 'FREE_TWEAK'].includes(intent),
    alertSummary: String(d.alert_summary || (ctx.brandName + ' (' + intent + '): ' + String(ctx.body || '').slice(0, 140))),
    firewallBlocked: false,
    typingSeconds,
  },
}];`,
    },
  },
});

const shouldSendReplyGate = ifElse({
  version: 2.2,
  config: {
    name: 'Should Send WhatsApp Reply?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'send-reply-true',
            leftValue: expr('{{ $json.shouldSendReply }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Guard & Parse NVIDIA Sales Decision").first().json.session, chatId: $("Guard & Parse NVIDIA Sales Decision").first().json.chatId }) }}'),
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
          'Last Outbound At': expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.shouldSendReply ? new Date().toISOString() : ($("Guard & Parse NVIDIA Sales Decision").first().json.prevLastOutboundAt || "") }}'),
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
      subject: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.shouldSendReply ? "[HOT DESIGN LEAD] " : "[SILENT ESCALATION — STEP IN] " }}{{ $("Guard & Parse NVIDIA Sales Decision").first().json.brandName }} — {{ $("Guard & Parse NVIDIA Sales Decision").first().json.intent }}'),
      emailType: 'text',
      message: expr('{{ $("Guard & Parse NVIDIA Sales Decision").first().json.shouldSendReply ? "HOT LEAD ALERT" : "SILENT HUMAN ESCALATION (AI STAYED SILENT & PAUSED 24H)" }}\n\nBrand: {{ $("Guard & Parse NVIDIA Sales Decision").first().json.brandName }}\nPhone: {{ $("Guard & Parse NVIDIA Sales Decision").first().json.phoneE164 }}\nIntent: {{ $("Guard & Parse NVIDIA Sales Decision").first().json.intent }}\nSummary: {{ $("Guard & Parse NVIDIA Sales Decision").first().json.alertSummary }}\n\nProspect wrote:\n{{ $("Guard & Parse NVIDIA Sales Decision").first().json.body }}\n\nAction taken:\n{{ $("Guard & Parse NVIDIA Sales Decision").first().json.replyText || "[NO MESSAGE SENT TO PROSPECT — AI PAUSED 24H FOR MANUAL TAKEOVER]" }}'),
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Guard & Parse NVIDIA Sales Decision").first().json.session, chatId: ($("Guard & Parse NVIDIA Sales Decision").first().json.cfg && $("Guard & Parse NVIDIA Sales Decision").first().json.cfg.hot_lead_notify_wa) || "2349049907020@c.us", text: ($("Guard & Parse NVIDIA Sales Decision").first().json.shouldSendReply ? "🔥 [" : "🚨 [SILENT ESCALATION — ") + $("Guard & Parse NVIDIA Sales Decision").first().json.intent + "] " + $("Guard & Parse NVIDIA Sales Decision").first().json.brandName + " (" + $("Guard & Parse NVIDIA Sales Decision").first().json.phoneE164 + ")\\n\\nThey said: \\"" + $("Guard & Parse NVIDIA Sales Decision").first().json.body + "\\"\\n\\n" + ($("Guard & Parse NVIDIA Sales Decision").first().json.shouldSendReply ? ("AI replied: \\"" + $("Guard & Parse NVIDIA Sales Decision").first().json.replyText + "\\"") : "⚠️ AI STAYED SILENT & PAUSED 24H — STEP IN MANUALLY") + "\\n\\nSummary: " + $("Guard & Parse NVIDIA Sales Decision").first().json.alertSummary }) }}'),
      options: { timeout: 20000 },
    },
    onError: 'continueRegularOutput',
  },
});

const postReplyPipeline = syncLeadStatusSheet.to(
  needsHotAlert.onTrue(sendGmailAlert.to(sendWaSelfAlert))
);

const decisionPipeline = parseAiDecision.to(
  shouldSendReplyGate
    .onTrue(
      sendSeen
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
    .onFalse(postReplyPipeline)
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
          isBossCommand
            .onTrue(runBossRouter)
            .onFalse(
              isHumanTakeover
                .onTrue(saveHumanTakeoverSheet.to(logHumanTakeoverMessage))
                .onFalse(
                  shouldAiReply
                    .onTrue(
                      logInboundMessage
                        .to(debounceBurstWait)
                        .to(fetchChatHistory)
                        .to(preparePromptContext)
                        .to(
                          isBurstWinnerGate.onTrue(
                            needsLlmGate
                              .onTrue(aiCloserChain.to(decisionPipeline))
                              .onFalse(decisionPipeline)
                          )
                        )
                    )
                    .onFalse(isLogOnlyGate.onTrue(logPassiveInbound))
                )
            )
        )
    )
  );
