import { workflow, node, trigger, ifElse, languageModel, expr } from '@n8n/workflow-sdk';

const SHEET_ID = '10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs';
const SESSIONS_TABLE_ID = 'y5cSE1KH1N4t0LYc';
const MESSAGES_TABLE_ID = 'NT1HKMWhMlNUwJK5';

const hourlySchedule = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.2,
  config: {
    name: 'Hourly Follow-Up Engine (10:00–18:00 WAT)',
    parameters: {
      rule: {
        interval: [{ field: 'cronExpression', expression: '10,35 10-18 * * 1-6' }],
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
    name: 'Get WAHA Sessions (Data Table)',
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

const pickDueFollowUp = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Claim 1 Due Follow-Up Lead',
    parameters: {
      jsCode: `const cfgRows = $('Read Bot Config').all().map(i => i.json);
const cfg = {};
for (const r of cfgRows) {
  const k = String(r['Setting Key'] || '').trim();
  if (k) cfg[k] = String(r['Value'] ?? '').trim();
}

if (String(cfg.automation_paused ?? 'TRUE').trim().toUpperCase() !== 'FALSE') {
  return [{ json: { proceed: false, reason: 'automation_paused is TRUE' } }];
}

const sessions = $('Get WAHA Sessions (Data Table)').all().map(i => i.json);
const sessionByName = {};
for (const s of sessions) {
  if (s.session_name) sessionByName[s.session_name] = s;
}

const nowMs = Date.now();
const maxFollowups = parseInt(cfg.daily_followup_target || '25', 10);
const queue = $('Read Outreach Queue').all().map(i => i.json);

// Cross-row phone protection: never follow up any phone that replied, opted out, objected, or was messaged within 36h on ANY row
const blockedPhones = new Set();
const stopStatuses = new Set(['Replied', 'Hot', 'Opted Out', 'Cold — Objection', 'Cold — No Reply', 'Won', 'Paid']);
for (const r of queue) {
  const p = String(r['Phone (E164)'] || '').replace(/\\D+/g, '');
  if (!p) continue;
  const st = String(r['Outreach Status'] || '').trim();
  if (stopStatuses.has(st) || String(r['Last Inbound At'] || '').trim() !== '') {
    blockedPhones.add(p);
    continue;
  }
  const lastOutMs = Date.parse(String(r['Last Outbound At'] || '').trim());
  if (!Number.isNaN(lastOutMs) && (nowMs - lastOutMs) < 36 * 3600 * 1000) {
    blockedPhones.add(p);
  }
}

let due = null;
for (const r of queue) {
  const st = String(r['Outreach Status'] || '').trim();
  if (st !== 'Sent' && st !== 'Follow-Up 1') continue;
  if (String(r['Last Inbound At'] || '').trim() !== '') continue;
  const count = parseInt(String(r['Follow-Up Count'] || '0'), 10);
  if (count >= 2) continue;

  const phone = String(r['Phone (E164)'] || '').replace(/\\D+/g, '');
  if (!phone || blockedPhones.has(phone)) continue;

  const takeoverStr = String(r['Human Takeover Until'] || '').trim();
  if (takeoverStr) {
    const tMs = Date.parse(takeoverStr);
    if (!Number.isNaN(tMs) && tMs > nowMs) continue;
  }

  // STRICT: Next Follow-Up At MUST be a valid parseable timestamp in the past (never fire on blank cells!)
  const nextStr = String(r['Next Follow-Up At'] || '').trim();
  if (!nextStr) continue;
  const nMs = Date.parse(nextStr);
  if (Number.isNaN(nMs) || nMs > nowMs) continue;

  const sessName = String(r['Assigned Session'] || cfg.waha_session || 'design').trim();
  const sess = sessionByName[sessName];
  if (!sess || Number(sess.followups_today || 0) >= Math.min(Number(sess.followup_limit_today || 25), maxFollowups)) {
    continue;
  }

  due = { row: r, sess, count, phone };
  break;
}

if (!due) {
  return [{ json: { proceed: false, reason: 'No due follow-ups right now' } }];
}

const r = due.row;
const bumpNumber = due.count + 1;
const rawBrand = String(r['Brand Name'] || '').trim();
const cleanBrand = rawBrand
  .split('|')[0].split(',')[0].trim()
  .replace(/\\s*\\([^)]*\\)\\s*/g, ' ').trim()
  .replace(/\\s*-\\s*(lekki|lagos|abuja|vi|victoria island).*$/i, '').trim()
  .replace(/\\s+(massages?\\s+service|24\\s*hours?\\s+service)\\b.*$/i, '').trim()
  .replace(/\\s+(admiralty\\s+lekki|lekki\\s+lagos|lekki\\s+phase\\s*\\d*|lekki)$/i, '').trim() || rawBrand;
const displayBrand = /^WhatsApp Prospect/i.test(rawBrand) ? '' : cleanBrand;
const hasFlyer = String(r['Drive File ID'] || '').trim() !== '';
const outreachType = hasFlyer ? 'FREE_FLYER_SENT' : 'PERMISSION_OFFER';
return [{
  json: {
    proceed: true,
    leadNum: String(r['Lead #']),
    brandName: rawBrand,
    displayBrand,
    outreachType,
    ownerName: String(r['Owner Name'] || ''),
    niche: String(r['Niche'] || 'Food & Catering'),
    phoneE164: due.phone,
    waChatId: String(r['WA Chat ID'] || (due.phone + '@c.us')),
    sessionName: due.sess.session_name,
    followupsToday: Number(due.sess.followups_today || 0),
    bumpNumber,
  },
}];`,
    },
  },
});

const hasDueLead = ifElse({
  version: 2.2,
  config: {
    name: 'Found Due Follow-Up?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'has-due',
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

const nvidiaFollowupModel = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatNvidia',
  version: 1,
  config: {
    name: 'NVIDIA Nemotron Free Model',
    credentials: {
      nvidiaApi: { id: 'T7JSFgWCwbFGcz8y', name: 'NVIDIA Nemotron account' },
    },
    parameters: {
      model: expr('{{ "nvidia/nemotron-3.5-super-vl-120b-a12b" }}'),
      options: {
        temperature: 0.25,
        maxTokens: 2048,
        timeout: 25000,
        maxRetries: 1,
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
      modelName: 'models/gemini-3-flash-preview',
      options: {
        temperature: 0.25,
        maxOutputTokens: 512,
      },
    },
  },
});

const draftFollowup = node({
  type: '@n8n/n8n-nodes-langchain.chainLlm',
  version: 1.9,
  config: {
    name: 'Compose Unique Follow-Up (NVIDIA)',
    parameters: {
      promptType: 'define',
      needsFallback: true,
      text: expr('You are texting on WhatsApp in a warm, casual-professional Lagos business tone — NOT a bot. Write ONE short, natural follow-up message (18–40 words max, ZERO URLs, ZERO <think> tags, NO hashtags, NO quotation marks around the message, max 1 subtle emoji or none).\n\nBrand: {{ $json.displayBrand || "their business" }}\nOwner Name: {{ $json.ownerName || "Unknown" }}\nNiche: {{ $json.niche }}\nOriginal Outreach Type: {{ $json.outreachType }}\nFollow-Up Stage: Bump #{{ $json.bumpNumber }} of 2\n\nSTRICT BANS:\n- NEVER start with "Balogun here", "I\'m Balogun", "Hello, Balogun here", "Studio MRTEE-XS", or "P.S."\n- NEVER use bot commands like "reply RATES".\n- NEVER invent any price other than ₦3,000 per flyer.\n- Sound like a real designer casually checking in on an existing WhatsApp chat.\n\nRules:\n- IF Original Outreach Type is FREE_FLYER_SENT:\n  * Bump #1: Jump straight in naturally (greet by owner name if known, or simple "Hey"/"Good day"). Ask if they got a chance to check out the free flyer you sent for their brand and whether they\'d like any tweaks, and casually mention you can knock out more December promo flyers at ₦3,000 each if they need them.\n  * Bump #2 (final nudge): Keep it light with zero pressure — let them know the flyer is theirs to post anytime, and whenever they want fresh flyers for upcoming promos, just message you.\n- IF Original Outreach Type is PERMISSION_OFFER (you ONLY asked permission to make a free flyer — you have NOT sent any image yet!):\n  * NEVER say "did you see the flyer I sent" because no flyer was sent yet!\n  * Bump #1: Jump straight in casually — circle back on your message from a couple days ago and say you\'re still happy to put together a quick free December promo flyer for their brand if they\'d like one; ask what product or offer they\'d want on it.\n  * Bump #2 (final nudge): Zero pressure — let them know anytime they want a clean promo flyer for their brand, just shoot you a message.\n- Output ONLY the plain WhatsApp message text.'),
    },
    subnodes: {
      model: [nvidiaFollowupModel, groqFallback],
    },
  },
});

const cleanFollowupText = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Strip Think Tags & Validate Nudge',
    parameters: {
      jsCode: `const lead = $('Claim 1 Due Follow-Up Lead').first().json;
let msg = String($json.text || $json.output || $json.content || '');
msg = msg.replace(/<think>[\\s\\S]*?<\\/think>/gi, '').replace(/<think>[\\s\\S]*$/gi, '').trim();
msg = msg.replace(/^["']|["']$/g, '').trim();

// Anti-hallucination validation on outbound follow-up nudges
const OFFICIAL_FOLLOWUP_PRICES = new Set([3000, 10000]);
let hasBadPrice = false;
const nairaRe = /(?:₦|ngn\\s*|naira\\s*)([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*(k)?/gi;
let m;
while ((m = nairaRe.exec(msg)) !== null) {
  let v = Number(m[1].replace(/,/g, ''));
  if (m[2]) v *= 1000;
  if (!Number.isNaN(v) && v > 0 && !OFFICIAL_FOLLOWUP_PRICES.has(v)) hasBadPrice = true;
}
const wrongSentClaimOnPermission = lead.outreachType === 'PERMISSION_OFFER' && /\\b(flyer i sent|design i sent|check (out )?the (free )?(flyer|design)|saw the (free )?flyer|tweaks? (to|on) (it|the flyer))\\b/i.test(msg);
const hasForbiddenBotText = /https?:\\/\\/|mrtee-xs|balogun here|i'?m balogun|reply rates|as an ai/i.test(msg);

if (!msg || msg.length < 15 || msg.length > 340 || hasBadPrice || wrongSentClaimOnPermission || hasForbiddenBotText) {
  const greet = lead.ownerName ? ('Hey ' + lead.ownerName) : 'Hey';
  if (lead.outreachType === 'PERMISSION_OFFER') {
    msg = lead.bumpNumber === 1
      ? (greet + ', just circling back on my earlier message — still happy to whip up a quick free December promo flyer for your brand if you\\'d like one. Just let me know what product or offer you\\'d want on it.')
      : (greet + ', no pressure at all! Anytime you want a clean promo flyer for your brand, just shoot me a message.');
  } else {
    msg = lead.bumpNumber === 1
      ? (greet + ', just checking in to see if you saw the free flyer I sent over for your brand — happy to tweak anything on it or whip up more for your December promos at ₦3,000 each.')
      : (greet + ', no pressure at all — feel free to use that flyer anytime. Whenever you need fresh designs for your promos, just shoot me a message.');
  }
}

const nextStatus = lead.bumpNumber === 1 ? 'Follow-Up 1' : 'Cold — No Reply';
const nextAt = lead.bumpNumber === 1
  ? new Date(Date.now() + 96 * 3600 * 1000).toISOString()
  : '';

return [{
  json: {
    ...lead,
    messageText: msg,
    nextStatus,
    nextAt,
  },
}];`,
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
      jsonBody: expr('{{ JSON.stringify({ session: $json.sessionName, chatId: $json.waChatId }) }}'),
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const waitTyping = node({
  type: 'n8n-nodes-base.wait',
  version: 1.1,
  config: {
    name: 'Typing Delay (4s)',
    parameters: { amount: 4, unit: 'seconds' },
  },
});

const sendFollowupText = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Send Follow-Up Text',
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Strip Think Tags & Validate Nudge").first().json.sessionName, chatId: $("Strip Think Tags & Validate Nudge").first().json.waChatId, text: $("Strip Think Tags & Validate Nudge").first().json.messageText }) }}'),
      options: { timeout: 30000 },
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Strip Think Tags & Validate Nudge").first().json.sessionName, chatId: $("Strip Think Tags & Validate Nudge").first().json.waChatId }) }}'),
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const logFollowupSupabase = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Log Follow-Up Message (Data Table)',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          lead_num: expr('{{ String($("Strip Think Tags & Validate Nudge").first().json.leadNum) }}'),
          brand_name: expr('{{ $("Strip Think Tags & Validate Nudge").first().json.brandName }}'),
          wa_chat_id: expr('{{ $("Strip Think Tags & Validate Nudge").first().json.waChatId }}'),
          phone_e164: expr('{{ $("Strip Think Tags & Validate Nudge").first().json.phoneE164 }}'),
          wa_message_id: expr('{{ String(($("WAHA Send Follow-Up Text").first().json.id && $("WAHA Send Follow-Up Text").first().json.id._serialized) || ($("WAHA Send Follow-Up Text").first().json._data && $("WAHA Send Follow-Up Text").first().json._data.id && $("WAHA Send Follow-Up Text").first().json._data.id._serialized) || $("WAHA Send Follow-Up Text").first().json.id || ("fup_" + Date.now())) }}'),
          direction: 'outbound',
          sent_by: 'n8n',
          message_type: 'text',
          body: expr('{{ $("Strip Think Tags & Validate Nudge").first().json.messageText }}'),
          media_file_id: '',
          ai_intent: expr('{{ "FOLLOW_UP_" + $("Strip Think Tags & Validate Nudge").first().json.bumpNumber }}'),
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

const incrementFollowupQuota = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Increment Follow-Up Quota',
    parameters: {
      resource: 'row',
      operation: 'update',
      dataTableId: { __rl: true, mode: 'id', value: SESSIONS_TABLE_ID },
      filters: {
        conditions: [
          {
            keyName: 'session_name',
            condition: 'eq',
            keyValue: expr('{{ $("Strip Think Tags & Validate Nudge").first().json.sessionName }}'),
          },
        ],
      },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          followups_today: expr('{{ Number($("Strip Think Tags & Validate Nudge").first().json.followupsToday || 0) + 1 }}'),
          last_outbound_at: expr('{{ new Date().toISOString() }}'),
        },
        schema: [
          { id: 'followups_today', displayName: 'followups_today', required: false, defaultMatch: false, display: true, type: 'number', canBeUsedToMatch: false },
          { id: 'last_outbound_at', displayName: 'last_outbound_at', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
  },
});

const updateQueueFollowup = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Update Follow-Up Status in Sheet',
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
          'Lead #': expr('{{ $("Strip Think Tags & Validate Nudge").first().json.leadNum }}'),
          'Outreach Status': expr('{{ $("Strip Think Tags & Validate Nudge").first().json.nextStatus }}'),
          'Last Outbound At': expr('{{ new Date().toISOString() }}'),
          'Follow-Up Count': expr('{{ String($("Strip Think Tags & Validate Nudge").first().json.bumpNumber) }}'),
          'Next Follow-Up At': expr('{{ $("Strip Think Tags & Validate Nudge").first().json.nextAt }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Outbound At', displayName: 'Last Outbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Follow-Up Count', displayName: 'Follow-Up Count', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Next Follow-Up At', displayName: 'Next Follow-Up At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

export default workflow('design-outreach-02-followups', 'Design Outreach — 2. Autonomous Follow-Up Engine', { settings: { timezone: 'Africa/Lagos' } })
  .add(hourlySchedule)
  .to(readConfig)
  .to(getActiveSessions)
  .to(readQueue)
  .to(pickDueFollowUp)
  .to(
    hasDueLead.onTrue(
      draftFollowup
        .to(cleanFollowupText)
        .to(startTyping)
        .to(waitTyping)
        .to(sendFollowupText)
        .to(stopTyping)
        .to(logFollowupSupabase)
        .to(incrementFollowupQuota)
        .to(updateQueueFollowup)
    )
  );
