import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

const SHEET_ID = '10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs';
const SESSIONS_TABLE_ID = 'y5cSE1KH1N4t0LYc';
const MESSAGES_TABLE_ID = 'NT1HKMWhMlNUwJK5';

const dripSchedule = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.2,
  config: {
    name: 'Every 15 Min Drip (09:00–19:00 WAT)',
    parameters: {
      rule: {
        interval: [{ field: 'cronExpression', expression: '*/15 9-18 * * 1-6' }],
      },
    },
  },
});

const readConfig = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Read Bot Config',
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

const getActiveSessions = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Get Active WAHA Sessions (Data Table)',
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: SESSIONS_TABLE_ID },
      filters: {
        conditions: [
          { keyName: 'is_active', condition: 'isTrue' },
        ],
      },
      returnAll: true,
      orderBy: true,
      orderByColumn: 'sends_today',
      orderByDirection: 'ASC',
    },
  },
});

const readOutreachQueue = node({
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

const selectOneLead = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check Kill Switch, Quota & Claim 1 Bespoke Lead',
    parameters: {
      jsCode: `const cfgRows = $('Read Bot Config').all().map(i => i.json);
const cfg = {};
for (const r of cfgRows) {
  const k = String(r['Setting Key'] || '').trim();
  if (k) cfg[k] = String(r['Value'] ?? '').trim();
}

if (String(cfg.automation_paused ?? 'TRUE').trim().toUpperCase() !== 'FALSE') {
  return [{ json: { proceed: false, reason: 'automation_paused is TRUE in Bot Config' } }];
}

const sessions = $('Get Active WAHA Sessions (Data Table)').all().map(i => i.json);
const nowMs = Date.now();
const targetCap = parseInt(cfg.daily_outreach_target || '30', 10);

let chosenSession = null;
for (const s of sessions) {
  if (!s.session_name) continue;
  const limit = Math.min(Number(s.daily_limit || 30), targetCap);
  if (Number(s.sends_today || 0) >= limit) continue;
  if (Number(s.consecutive_errors || 0) >= 2) continue;
  const lastOut = s.last_outbound_at ? new Date(s.last_outbound_at).getTime() : 0;
  const minGapMs = Number(s.min_gap_seconds || 720) * 1000;
  if (lastOut && (nowMs - lastOut) < minGapMs) continue;
  chosenSession = s;
  break;
}

if (!chosenSession) {
  return [{ json: { proceed: false, reason: 'No WAHA session currently under daily cap & min gap' } }];
}

const queue = $('Read Outreach Queue').all().map(i => i.json);
const uncontactedStatuses = new Set(['Ready', 'Needs Design', 'Needs Phone', 'Flagged', '']);
const contactedPhones = new Set();
for (const r of queue) {
  const st = String(r['Outreach Status'] || '').trim();
  const p = String(r['Phone (E164)'] || '').replace(/\\D+/g, '');
  if (p && !uncontactedStatuses.has(st)) contactedPhones.add(p);
}

const readyLead = queue.find(r => {
  const p = String(r['Phone (E164)'] || '').replace(/\\D+/g, '');
  return String(r['Outreach Status'] || '').trim() === 'Ready' &&
    String(r['Drive File ID'] || '').trim() !== '' &&
    p !== '' &&
    !contactedPhones.has(p);
});

const permissionLead = !readyLead
  ? queue.find(r => {
      const p = String(r['Phone (E164)'] || '').replace(/\\D+/g, '');
      return String(r['Outreach Status'] || '').trim() === 'Needs Design' &&
        p !== '' &&
        !contactedPhones.has(p);
    })
  : null;

const chosen = readyLead || permissionLead;
if (!chosen) {
  return [{ json: { proceed: false, reason: 'Zero Ready or Needs Design leads with valid phone numbers' } }];
}

const sendMode = readyLead ? 'FLYER' : 'PERMISSION_TEXT';
const phone = String(chosen['Phone (E164)']).replace(/\\D+/g, '');
const jitterSec = Math.floor(Math.random() * 140) + 20; // 20s–160s randomized jitter

const cleanBrandName = (raw) => {
  let s = String(raw || '').split('|')[0].split(',')[0].trim();
  s = s.replace(/\\s*\\([^)]*\\)\\s*/g, ' ').trim();
  s = s.replace(/\\s*-\\s*(lekki|lagos|abuja|vi|victoria island).*$/i, '').trim();
  s = s.replace(/\\s+(massages?\\s+service|24\\s*hours?\\s+service)\\b.*$/i, '').trim();
  s = s.replace(/\\s+(admiralty\\s+lekki|lekki\\s+lagos|lekki\\s+phase\\s*\\d*|lekki)$/i, '').trim();
  return s || String(raw || '').trim();
};

const watHour = (new Date().getUTCHours() + 1) % 24;
const tod = watHour < 12 ? 'Good morning' : (watHour < 17 ? 'Good afternoon' : 'Good evening');
const cleanBrand = cleanBrandName(chosen['Brand Name']);
const leadNumInt = parseInt(String(chosen['Lead #'] || '0'), 10) || 0;

const optionBVariants = [
  tod + '! Came across ' + cleanBrand + ' and really like what you\\'re doing. I design promo flyers for brands — mind if I put together a quick free one for your December promos? No strings attached.',
  tod + '! Saw ' + cleanBrand + ' online and love the brand. I design promotional flyers — would you mind if I whip up a quick free one for your December sales? Zero cost, just wanted to share something you can use.',
  tod + '! Stumbled on ' + cleanBrand + ' and really like your page. I design promo flyers for businesses — mind if I make a free one for your brand to use this December? No strings attached.',
  tod + '! Came across ' + cleanBrand + ' earlier and loved what you\\'re doing. I design clean promo flyers — would it be cool if I put together a free sample flyer for your December promos?',
];

const caption = sendMode === 'FLYER'
  ? (String(chosen['Custom Opener'] || '').trim() || 'Good day, I made a promotional design for your brand that I know you will like.\\n\\nI am giving it for free — are there any changes you would like me to make to it?')
  : optionBVariants[leadNumInt % optionBVariants.length];

return [{
  json: {
    proceed: true,
    sendMode,
    leadNum: String(chosen['Lead #']),
    brandName: String(chosen['Brand Name']),
    cleanBrand,
    ownerName: String(chosen['Owner Name'] || ''),
    phoneE164: phone,
    waChatId: String(chosen['WA Chat ID'] || (phone + '@c.us')),
    driveFileId: sendMode === 'FLYER' ? String(chosen['Drive File ID']).trim() : '',
    designFilename: sendMode === 'FLYER' ? String(chosen['Design Filename'] || (String(chosen['Lead #']) + '_flyer.jpg')) : '',
    caption,
    sessionName: chosenSession.session_name,
    sendsToday: Number(chosenSession.sends_today || 0),
    jitterSec,
  },
}];`,
    },
  },
});

const canSendNow = ifElse({
  version: 2.2,
  config: {
    name: 'Ready to Send 1 Lead?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'can-proceed',
            leftValue: expr('{{ $json.proceed }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const randomJitterWait = node({
  type: 'n8n-nodes-base.wait',
  version: 1.1,
  config: {
    name: 'Humanized Jitter Wait',
    parameters: {
      amount: expr('{{ $json.jitterSec }}'),
      unit: 'seconds',
    },
  },
});

const verifyWaExists = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'WAHA Check Number Exists',
    credentials: {
      httpHeaderAuth: { id: 'sPaNlrhEjspvTB8s', name: 'Header Auth account' },
    },
    parameters: {
      method: 'GET',
      url: expr('https://waha.balos.tech/api/contacts/check-exists?phone={{ $("Check Kill Switch, Quota & Claim 1 Bespoke Lead").first().json.phoneE164 }}&session={{ $("Check Kill Switch, Quota & Claim 1 Bespoke Lead").first().json.sessionName }}'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: { timeout: 15000 },
    },
  },
});

const numberIsValid = ifElse({
  version: 2.2,
  config: {
    name: 'WhatsApp Number Exists?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'exists-true',
            leftValue: expr('{{ $json.numberExists }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const markInvalidNumber = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Mark Invalid Number in Sheet',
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
          'Lead #': expr('{{ $("Check Kill Switch, Quota & Claim 1 Bespoke Lead").first().json.leadNum }}'),
          'Outreach Status': 'Invalid Number',
          'WA Active / Business': 'No (Not on WhatsApp)',
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA Active / Business', displayName: 'WA Active / Business', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const checkChatHistory = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'Anti-Double-Send: Check WAHA Chat History',
    credentials: {
      httpHeaderAuth: { id: 'sPaNlrhEjspvTB8s', name: 'Header Auth account' },
    },
    parameters: {
      method: 'GET',
      url: expr('https://waha.balos.tech/api/{{ $("Check Kill Switch, Quota & Claim 1 Bespoke Lead").first().json.sessionName }}/chats/{{ encodeURIComponent($json.chatId || $("Check Kill Switch, Quota & Claim 1 Bespoke Lead").first().json.waChatId) }}/messages?limit=5'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const evaluateHistory = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Evaluate Prior Chat History',
    parameters: {
      jsCode: `const lead = $('Check Kill Switch, Quota & Claim 1 Bespoke Lead').first().json;
const chk = $('WAHA Check Number Exists').first().json;
const sysTypes = new Set(['e2e_notification', 'notification_template', 'gp2', 'protocol', 'ciphertext', 'call_log', 'revoked', 'biz_content_placeholder']);
const items = $input.all().map(i => i.json).filter(m => {
  if (!m || m.error || m.statusCode) return false;
  const t = String((m._data && m._data.type) || m.type || '').toLowerCase();
  if (sysTypes.has(t)) return false;
  return String(m.body || '').trim().length > 0 || m.hasMedia === true;
});
const alreadyMessaged = items.length > 0;
const hasInbound = alreadyMessaged && items.some(m => m.fromMe === false);

const chkId = String(chk.chatId || '');
const waChatId = (chkId && !chkId.endsWith('@lid')) ? chkId : lead.waChatId;

return [{
  json: {
    ...lead,
    waChatId,
    alreadyMessaged,
    detectedStatus: hasInbound ? 'Replied' : 'Sent',
  },
}];`,
    },
  },
});

const noPriorHistory = ifElse({
  version: 2.2,
  config: {
    name: 'Zero Prior Chat History?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'not-already',
            leftValue: expr('{{ $json.alreadyMessaged }}'),
            rightValue: false,
            operator: { type: 'boolean', operation: 'false', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const markAlreadySent = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Sync Already-Contacted Lead to Sheet',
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
          'WA Chat ID': expr('{{ $json.waChatId }}'),
          'Outreach Status': 'Already Contacted (Skipped)',
          'Next Follow-Up At': '',
          'Notes': 'Auto-skipped cold send: prior WhatsApp chat already detected by WAHA history guard',
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'WA Chat ID', displayName: 'WA Chat ID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Next Follow-Up At', displayName: 'Next Follow-Up At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Notes', displayName: 'Notes', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const downloadDriveDesign = node({
  type: 'n8n-nodes-base.googleDrive',
  version: 3,
  config: {
    name: 'Download Latest Poster From Drive',
    credentials: {
      googleDriveOAuth2Api: { id: 'Sn5tUv1eLz3iUIGS', name: 'Google Drive account' },
    },
    parameters: {
      resource: 'file',
      operation: 'download',
      fileId: { __rl: true, mode: 'id', value: expr('{{ $json.driveFileId }}') },
      options: {
        binaryPropertyName: 'data',
      },
    },
  },
});

const convertToJpeg = node({
  type: 'n8n-nodes-base.editImage',
  version: 2,
  config: {
    name: 'Convert PNG to Crisp 960px JPEG',
    parameters: {
      operation: 'resize',
      dataPropertyName: 'data',
      width: 960,
      height: 1200,
      resizeOption: 'maximumArea',
      options: {
        format: 'jpeg',
        quality: 85,
      },
    },
  },
});

const toBase64 = node({
  type: 'n8n-nodes-base.extractFromFile',
  version: 1.2,
  config: {
    name: 'Encode JPEG as Base64',
    parameters: {
      operation: 'binaryToPropery',
      binaryPropertyName: 'data',
      destinationKey: 'imageBase64',
    },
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Evaluate Prior Chat History").first().json.sessionName, chatId: $("Evaluate Prior Chat History").first().json.waChatId }) }}'),
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const typingDelay = node({
  type: 'n8n-nodes-base.wait',
  version: 1.1,
  config: {
    name: 'Typing Realism Wait (4s)',
    parameters: {
      amount: 4,
      unit: 'seconds',
    },
  },
});

const sendImageWaha = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Send Custom Flyer + Caption',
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Evaluate Prior Chat History").first().json.sessionName, chatId: $("Evaluate Prior Chat History").first().json.waChatId, caption: $("Evaluate Prior Chat History").first().json.caption, file: { mimetype: "image/jpeg", filename: String($("Evaluate Prior Chat History").first().json.designFilename || "flyer.jpg").replace(/\\.[^.]+$/, ".jpg"), data: $("Encode JPEG as Base64").first().json.imageBase64 } }) }}'),
      options: { timeout: 45000 },
    },
  },
});

const stopTyping = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Stop Typing',
    credentials: {
      httpHeaderAuth: { id: 'q6CGGDtxFgWcQTpu', name: 'Header Auth account 2' },
    },
    parameters: {
      method: 'POST',
      url: 'https://waha.balos.tech/api/stopTyping',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ session: $("Evaluate Prior Chat History").first().json.sessionName, chatId: $("Evaluate Prior Chat History").first().json.waChatId }) }}'),
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const logOutboundSupabase = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Log Outbound Message (Data Table)',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          lead_num: expr('{{ String($("Evaluate Prior Chat History").first().json.leadNum) }}'),
          brand_name: expr('{{ $("Evaluate Prior Chat History").first().json.brandName }}'),
          wa_chat_id: expr('{{ $("Evaluate Prior Chat History").first().json.waChatId }}'),
          phone_e164: expr('{{ $("Evaluate Prior Chat History").first().json.phoneE164 }}'),
          wa_message_id: expr('{{ String(($("WAHA Send Custom Flyer + Caption").first().json.id && $("WAHA Send Custom Flyer + Caption").first().json.id._serialized) || $("WAHA Send Custom Flyer + Caption").first().json.id || ("out_" + Date.now())) }}'),
          direction: 'outbound',
          sent_by: 'n8n',
          message_type: 'image',
          body: expr('{{ $("Evaluate Prior Chat History").first().json.caption }}'),
          media_file_id: expr('{{ $("Evaluate Prior Chat History").first().json.driveFileId }}'),
          ai_intent: 'COLD_BESPOKE_FLYER',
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
  },
});

const incrementSessionQuota = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Increment WAHA Session Quota',
    parameters: {
      resource: 'row',
      operation: 'update',
      dataTableId: { __rl: true, mode: 'id', value: SESSIONS_TABLE_ID },
      filters: {
        conditions: [
          {
            keyName: 'session_name',
            condition: 'eq',
            keyValue: expr('{{ $("Evaluate Prior Chat History").first().json.sessionName }}'),
          },
        ],
      },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          sends_today: expr('{{ Number($("Evaluate Prior Chat History").first().json.sendsToday || 0) + 1 }}'),
          consecutive_errors: 0,
          last_outbound_at: expr('{{ new Date().toISOString() }}'),
        },
        schema: [
          { id: 'sends_today', displayName: 'sends_today', required: false, defaultMatch: false, display: true, type: 'number', canBeUsedToMatch: false },
          { id: 'consecutive_errors', displayName: 'consecutive_errors', required: false, defaultMatch: false, display: true, type: 'number', canBeUsedToMatch: false },
          { id: 'last_outbound_at', displayName: 'last_outbound_at', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
  },
});

const updateQueueSent = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Mark Sent & Schedule +48h Follow-Up',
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
          'Lead #': expr('{{ $("Evaluate Prior Chat History").first().json.leadNum }}'),
          'WA Chat ID': expr('{{ $("Evaluate Prior Chat History").first().json.waChatId }}'),
          'WA Active / Business': 'Yes (Verified)',
          'Outreach Status': 'Sent',
          'Heat': 'Warm',
          'Assigned Session': expr('{{ $("Evaluate Prior Chat History").first().json.sessionName }}'),
          'First Sent At': expr('{{ new Date().toISOString() }}'),
          'Last Outbound At': expr('{{ new Date().toISOString() }}'),
          'Next Follow-Up At': expr('{{ new Date(Date.now() + 48 * 3600 * 1000).toISOString() }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'WA Chat ID', displayName: 'WA Chat ID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA Active / Business', displayName: 'WA Active / Business', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Heat', displayName: 'Heat', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Assigned Session', displayName: 'Assigned Session', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'First Sent At', displayName: 'First Sent At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Outbound At', displayName: 'Last Outbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Next Follow-Up At', displayName: 'Next Follow-Up At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const hasCustomFlyer = ifElse({
  version: 2.2,
  config: {
    name: 'Has Custom Flyer Ready?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'is-flyer-mode',
            leftValue: expr('{{ $json.sendMode }}'),
            rightValue: 'FLYER',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const startTypingText = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Start Typing (Text)',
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Evaluate Prior Chat History").first().json.sessionName, chatId: $("Evaluate Prior Chat History").first().json.waChatId }) }}'),
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const typingDelayText = node({
  type: 'n8n-nodes-base.wait',
  version: 1.1,
  config: {
    name: 'Typing Realism Wait Text (4s)',
    parameters: {
      amount: 4,
      unit: 'seconds',
    },
  },
});

const sendTextWaha = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Send Option B Text',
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Evaluate Prior Chat History").first().json.sessionName, chatId: $("Evaluate Prior Chat History").first().json.waChatId, text: $("Evaluate Prior Chat History").first().json.caption }) }}'),
      options: { timeout: 30000 },
    },
  },
});

const stopTypingText = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Stop Typing (Text)',
    credentials: {
      httpHeaderAuth: { id: 'q6CGGDtxFgWcQTpu', name: 'Header Auth account 2' },
    },
    parameters: {
      method: 'POST',
      url: 'https://waha.balos.tech/api/stopTyping',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ session: $("Evaluate Prior Chat History").first().json.sessionName, chatId: $("Evaluate Prior Chat History").first().json.waChatId }) }}'),
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const logOutboundText = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Log Permission Outbound (Data Table)',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          lead_num: expr('{{ String($("Evaluate Prior Chat History").first().json.leadNum) }}'),
          brand_name: expr('{{ $("Evaluate Prior Chat History").first().json.brandName }}'),
          wa_chat_id: expr('{{ $("Evaluate Prior Chat History").first().json.waChatId }}'),
          phone_e164: expr('{{ $("Evaluate Prior Chat History").first().json.phoneE164 }}'),
          wa_message_id: expr('{{ String(($("WAHA Send Option B Text").first().json.id && $("WAHA Send Option B Text").first().json.id._serialized) || ($("WAHA Send Option B Text").first().json._data && $("WAHA Send Option B Text").first().json._data.id && $("WAHA Send Option B Text").first().json._data.id._serialized) || $("WAHA Send Option B Text").first().json.id || ("perm_" + Date.now())) }}'),
          direction: 'outbound',
          sent_by: 'n8n',
          message_type: 'text',
          body: expr('{{ $("Evaluate Prior Chat History").first().json.caption }}'),
          media_file_id: '',
          ai_intent: 'COLD_PERMISSION_OFFER',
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
  },
});

const incrementQuotaText = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Increment Session Quota (Text)',
    parameters: {
      resource: 'row',
      operation: 'update',
      dataTableId: { __rl: true, mode: 'id', value: SESSIONS_TABLE_ID },
      filters: {
        conditions: [
          {
            keyName: 'session_name',
            condition: 'eq',
            keyValue: expr('{{ $("Evaluate Prior Chat History").first().json.sessionName }}'),
          },
        ],
      },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          sends_today: expr('{{ Number($("Evaluate Prior Chat History").first().json.sendsToday || 0) + 1 }}'),
          consecutive_errors: 0,
          last_outbound_at: expr('{{ new Date().toISOString() }}'),
        },
        schema: [
          { id: 'sends_today', displayName: 'sends_today', required: false, defaultMatch: false, display: true, type: 'number', canBeUsedToMatch: false },
          { id: 'consecutive_errors', displayName: 'consecutive_errors', required: false, defaultMatch: false, display: true, type: 'number', canBeUsedToMatch: false },
          { id: 'last_outbound_at', displayName: 'last_outbound_at', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
  },
});

const updateQueuePermissionSent = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Mark Permission Sent in Sheet',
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
          'Lead #': expr('{{ $("Evaluate Prior Chat History").first().json.leadNum }}'),
          'WA Chat ID': expr('{{ $("Evaluate Prior Chat History").first().json.waChatId }}'),
          'WA Active / Business': 'Yes (Verified)',
          'Outreach Status': 'Sent',
          'Heat': 'Warm',
          'Custom Opener': expr('{{ $("Evaluate Prior Chat History").first().json.caption }}'),
          'Assigned Session': expr('{{ $("Evaluate Prior Chat History").first().json.sessionName }}'),
          'First Sent At': expr('{{ new Date().toISOString() }}'),
          'Last Outbound At': expr('{{ new Date().toISOString() }}'),
          'Next Follow-Up At': expr('{{ new Date(Date.now() + 48 * 3600 * 1000).toISOString() }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'WA Chat ID', displayName: 'WA Chat ID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA Active / Business', displayName: 'WA Active / Business', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Heat', displayName: 'Heat', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Custom Opener', displayName: 'Custom Opener', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Assigned Session', displayName: 'Assigned Session', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'First Sent At', displayName: 'First Sent At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Outbound At', displayName: 'Last Outbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Next Follow-Up At', displayName: 'Next Follow-Up At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

export default workflow('design-outreach-01-bespoke-drip', 'Design Outreach — 1. 30/Day Bespoke Flyer Drip Sender', { settings: { timezone: 'Africa/Lagos' } })
  .add(dripSchedule)
  .to(readConfig)
  .to(getActiveSessions)
  .to(readOutreachQueue)
  .to(selectOneLead)
  .to(
    canSendNow.onTrue(
      randomJitterWait
        .to(verifyWaExists)
        .to(
          numberIsValid
            .onTrue(
              checkChatHistory
                .to(evaluateHistory)
                .to(
                  noPriorHistory
                    .onTrue(
                      hasCustomFlyer
                        .onTrue(
                          downloadDriveDesign
                            .to(convertToJpeg)
                            .to(toBase64)
                            .to(startTyping)
                            .to(typingDelay)
                            .to(sendImageWaha)
                            .to(stopTyping)
                            .to(logOutboundSupabase)
                            .to(incrementSessionQuota)
                            .to(updateQueueSent)
                        )
                        .onFalse(
                          startTypingText
                            .to(typingDelayText)
                            .to(sendTextWaha)
                            .to(stopTypingText)
                            .to(logOutboundText)
                            .to(incrementQuotaText)
                            .to(updateQueuePermissionSent)
                        )
                    )
                    .onFalse(markAlreadySent)
                )
            )
            .onFalse(markInvalidNumber)
        )
    )
  );
