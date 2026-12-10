import { workflow, node, trigger, ifElse, languageModel, expr } from '@n8n/workflow-sdk';

const SHEET_ID = '10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs';
const SESSIONS_TABLE_ID = 'y5cSE1KH1N4t0LYc';
const MESSAGES_TABLE_ID = 'NT1HKMWhMlNUwJK5';
const BOSS_COMMANDS_TABLE_ID = 'gnb9b7X1CX5Jd7Ve';

const bossTrigger = trigger({
  type: 'n8n-nodes-base.executeWorkflowTrigger',
  version: 1.3,
  config: {
    name: 'Boss Command Sub-Workflow Trigger',
    parameters: {
      inputSource: 'passthrough',
    },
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

const getSessions = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Get WAHA Sessions',
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: SESSIONS_TABLE_ID },
      returnAll: true,
    },
    onError: 'continueRegularOutput',
  },
});

const getRecentMessages = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Get Recent Messages',
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      returnAll: false,
      limit: 50,
      orderBy: true,
      orderByColumn: 'createdAt',
      orderByDirection: 'DESC',
    },
    onError: 'continueRegularOutput',
  },
});

const getPendingCommands = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Get Pending Boss Commands',
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: BOSS_COMMANDS_TABLE_ID },
      filters: {
        conditions: [
          { keyName: 'status', condition: 'eq', keyValue: 'PENDING' },
        ],
      },
      returnAll: false,
      limit: 10,
      orderBy: true,
      orderByColumn: 'createdAt',
      orderByDirection: 'DESC',
    },
    onError: 'continueRegularOutput',
  },
});

const SHARED_RESOLVER_HELPERS = `
function normE164(raw) {
  let d = String(raw || '').replace(/\\D+/g, '');
  if (!d) return '';
  if (/^0[789][01]\\d{8}$/.test(d)) d = '234' + d.slice(1);
  return d;
}

function cleanBrandName(raw) {
  let s = String(raw || '').split('|')[0].split(',')[0].trim();
  s = s.replace(/\\s*\\([^)]*\\)\\s*/g, ' ').trim();
  return s || String(raw || '').trim();
}

function getNextLeadNum(queue) {
  let maxN = 0;
  for (const r of queue) {
    const n = parseInt(String(r['Lead #'] || '').replace(/\\D+/g, ''), 10);
    if (!Number.isNaN(n) && n > maxN) maxN = n;
  }
  return String(maxN + 1);
}

function resolveTarget(query, quotedBody, queue) {
  const qRaw = String(query || '').trim();
  const qClean = qRaw.replace(/^[@#]/, '').trim();
  const isPronoun = /^(them|they|him|her|it|this|this lead|this brand|this prospect|that|that lead|the lead|same|above)$/i.test(qRaw);

  if (!qRaw || isPronoun) {
    const qb = String(quotedBody || '');
    if (!qb) return { kind: 'NOT_FOUND', query: qRaw || '(no target specified)' };
    const leadNumM = qb.match(/#(\\d{1,4})\\b/);
    if (leadNumM) {
      const found = queue.find(r => String(r['Lead #']).trim() === leadNumM[1]);
      if (found) return { kind: 'LEAD', lead: found };
    }
    const phoneM = qb.match(/(?:\\+?234[\\s-]?|0)[789][01]\\d[\\s-]?\\d{3}[\\s-]?\\d{4}/);
    if (phoneM) {
      const p = normE164(phoneM[0]);
      const byPhone = queue.find(r => normE164(r['Phone (E164)']) === p);
      if (byPhone) return { kind: 'LEAD', lead: byPhone };
    }
    const qbLower = qb.toLowerCase();
    const byBrand = queue.filter(r => {
      const b1 = String(r['Brand Name'] || '').trim().toLowerCase();
      const b2 = cleanBrandName(b1).toLowerCase();
      return (b1 && b1.length >= 3 && qbLower.includes(b1)) || (b2 && b2.length >= 3 && qbLower.includes(b2));
    });
    if (byBrand.length === 1) return { kind: 'LEAD', lead: byBrand[0] };
    if (byBrand.length > 1) return { kind: 'AMBIGUOUS', matches: byBrand.slice(0, 5), query: 'quoted message' };
    return { kind: 'NOT_FOUND', query: 'quoted message' };
  }

  // 1. Explicit Lead # (#81, lead 81, 81)
  const leadNumMatch = qRaw.match(/^(?:lead\\s*)?#?(\\d{1,4})$/i);
  if (leadNumMatch) {
    const numStr = String(parseInt(leadNumMatch[1], 10));
    const exact = queue.find(r => String(r['Lead #'] || '').trim() === numStr);
    if (exact) return { kind: 'LEAD', lead: exact };
    return { kind: 'NOT_FOUND', query: '#' + numStr };
  }

  // 2. Explicit phone number
  const phoneMatch = qRaw.match(/^(?:\\+?234[\\s-]?|0)[789][01]\\d[\\s-]?\\d{3}[\\s-]?\\d{4}$/);
  if (phoneMatch) {
    const p = normE164(phoneMatch[0]);
    const found = queue.find(r => normE164(r['Phone (E164)']) === p);
    if (found) return { kind: 'LEAD', lead: found };
    return { kind: 'NEW_PHONE', phoneE164: p, chatId: p + '@c.us', brandName: 'New Contact (' + p + ')' };
  }

  // 3. Brand / Owner name match
  const ql = qClean.toLowerCase();
  if (ql.length >= 2) {
    const exactFull = queue.filter(r => String(r['Brand Name'] || '').trim().toLowerCase() === ql);
    if (exactFull.length === 1) return { kind: 'LEAD', lead: exactFull[0] };

    const partial = queue.filter(r => {
      const fullB = String(r['Brand Name'] || '').toLowerCase();
      const cleanB = cleanBrandName(fullB).toLowerCase();
      const own = String(r['Owner Name'] || '').toLowerCase();
      return fullB.includes(ql) || cleanB.includes(ql) || (own && own.includes(ql));
    });
    if (partial.length === 1) return { kind: 'LEAD', lead: partial[0] };
    if (partial.length > 1) return { kind: 'AMBIGUOUS', matches: partial.slice(0, 5), query: qRaw };
  }

  return { kind: 'NOT_FOUND', query: qRaw };
}

function inferSampleCategory(requestedCat, lead) {
  const c = String(requestedCat || '').toLowerCase().trim();
  if (c === 'beauty' || c === 'skincare' || c === 'cosmetics' || c === 'salon' || c === 'hair') return 'beauty';
  if (c === 'sme' || c === 'perfume' || c === 'retail' || c === 'fashion' || c === 'gadget') return 'sme';
  if (c === 'food' || c === 'restaurant' || c === 'grill' || c === 'bakery' || c === 'catering') return 'food';
  const niche = lead ? String(lead['Niche'] || '').toLowerCase() : '';
  if (/beauty|skin|salon|spa|makeup|hair|cosmetic/.test(niche)) return 'beauty';
  if (/perfume|gift|fashion|boutique|retail|store|gadget|phone|home/.test(niche)) return 'sme';
  return 'food';
}

function buildStatusReply(cfg, queue, sessions, recentMsgs) {
  const paused = String(cfg.automation_paused ?? 'TRUE').trim().toUpperCase() === 'TRUE';
  const sess = sessions.find(s => s && s.session_name === (cfg.waha_session || 'design')) || sessions[0] || {};
  const counts = { Ready: 0, 'Needs Design': 0, Sent: 0, Replied: 0, Hot: 0, Paid: 0, 'Opted Out': 0 };
  const activeHotWarm = [];
  for (const r of queue) {
    const st = String(r['Outreach Status'] || '').trim();
    const ht = String(r['Heat'] || '').trim();
    if (Object.prototype.hasOwnProperty.call(counts, st)) counts[st] += 1;
    if (st === 'Hot' || (st === 'Replied' && (ht === 'Hot' || ht === 'Warm'))) {
      activeHotWarm.push('#' + r['Lead #'] + ' ' + cleanBrandName(r['Brand Name']) + ' (' + st + '/' + ht + ')');
    }
  }
  const todayStr = new Date(Date.now() + 3600 * 1000).toISOString().slice(0, 10);
  let inToday = 0;
  let outToday = 0;
  for (const m of recentMsgs) {
    const dt = m && m.createdAt ? new Date(Date.parse(m.createdAt) + 3600 * 1000).toISOString().slice(0, 10) : '';
    if (dt === todayStr) {
      if (m.direction === 'inbound') inToday += 1;
      else if (m.direction === 'outbound') outToday += 1;
    }
  }
  const lines = [
    '📊 *SPRINT STATUS* (' + (paused ? '⏸️ PAUSED' : '▶️ RUNNING') + ')',
    '• Total Leads: ' + queue.length + ' | Ready: ' + counts.Ready + ' | Needs Design: ' + counts['Needs Design'],
    '• Today Quota: ' + (sess.sends_today || 0) + '/' + (sess.daily_limit || 30) + ' cold | ' + (sess.followups_today || 0) + '/' + (sess.followup_limit_today || 25) + ' follow-ups',
    '• Pipeline: Sent ' + counts.Sent + ' | Replied ' + counts.Replied + ' | Hot ' + counts.Hot + ' | Paid ' + counts.Paid + ' | Opted Out ' + counts['Opted Out'],
    '• Recent 24h Window Log: ' + outToday + ' out / ' + inToday + ' in (today WAT)',
  ];
  if (activeHotWarm.length) {
    lines.push('• Active Warm/Hot (' + activeHotWarm.length + '): ' + activeHotWarm.slice(0, 5).join(', '));
  }
  return lines.join('\\n');
}

function buildLeadListReply(filterKind, queue) {
  const fk = String(filterKind || 'HOT').toUpperCase();
  const matches = queue.filter(r => {
    const st = String(r['Outreach Status'] || '').trim();
    const ht = String(r['Heat'] || '').trim();
    if (fk === 'HOT') return st === 'Hot' || ht === 'Hot';
    if (fk === 'WARM') return ht === 'Warm' || st === 'Replied';
    if (fk === 'REPLIED') return st === 'Replied';
    if (fk === 'READY') return st === 'Ready';
    if (fk === 'NEEDS DESIGN') return st === 'Needs Design';
    if (fk === 'PAID') return st === 'Paid';
    return st === 'Hot' || st === 'Replied';
  });
  if (!matches.length) return 'No leads currently match "' + fk + '".';
  const rows = matches.slice(0, 12).map(r =>
    '• #' + r['Lead #'] + ' ' + cleanBrandName(r['Brand Name']) + ' — ' + (r['Outreach Status'] || '?') + '/' + (r['Heat'] || '?') + ' (' + (r['Phone (E164)'] || 'no phone') + ')'
  );
  if (matches.length > 12) rows.push('...+' + (matches.length - 12) + ' more in Sheet.');
  return '📋 *' + fk + ' LEADS (' + matches.length + ')*\\n' + rows.join('\\n');
}

function buildLeadInfoReply(lead, recentMsgs) {
  const num = String(lead['Lead #'] || '');
  const phone = normE164(lead['Phone (E164)']);
  const history = recentMsgs
    .filter(m => m && (String(m.lead_num || '') === num || (phone && normE164(m.phone_e164) === phone)))
    .slice(0, 4)
    .reverse();
  const lines = [
    '🧾 *#' + num + ' ' + String(lead['Brand Name'] || '') + '*',
    'Phone: ' + (phone || 'N/A') + ' | Status: ' + (lead['Outreach Status'] || 'N/A') + ' | Heat: ' + (lead['Heat'] || 'N/A'),
    'Flyer Drive ID: ' + (lead['Drive File ID'] ? 'Yes (' + lead['Design Filename'] + ')' : 'None') + ' | Takeover: ' + (lead['Human Takeover Until'] || 'None'),
  ];
  if (lead['Notes']) lines.push('Notes: ' + String(lead['Notes']).slice(0, 200));
  if (history.length) {
    lines.push('Recent turns:');
    for (const h of history) {
      lines.push((h.direction === 'inbound' ? '← Lead: ' : '→ Us: ') + String(h.body || '').replace(/\\s+/g, ' ').slice(0, 90));
    }
  } else {
    lines.push('No logged messages in recent buffer.');
  }
  return lines.join('\\n');
}

function buildHelpReply() {
  return [
    '🤖 *PRIVATE BOSS COMMANDS*',
    '• *STATUS* — live sprint & pipeline snapshot',
    '• *HOT* / *REPLIED* / *READY* — list leads',
    '• *INFO #81* (or brand name) — lead details & last messages',
    '• *SEND #101 <msg>* (or phone / brand) — 1-line preview before send',
    '• *RATE CARD #81* / *FLYER #81* / *SAMPLES food #81* — 1-line preview',
    '• *YES* / *NO* — confirm or cancel staged send preview',
    '• *PAUSE* / *RESUME* — pause or resume entire WF1/WF2 bot',
    '• *PAUSE #81 24h* / *UNPAUSE #81* — mute/unmute AI on 1 lead',
    '• *MARK #81 Paid|Hot|Warm|Opted Out* — update Sheet status',
    '• *NOTE #101 <text>* — append note to lead row',
    '_(Tip: reply directly to any hot-lead alert with "send them the rate card" or "tell them ...")_',
  ].join('\\n');
}

function stageSendAction(params) {
  const { actionType, target, messageText, cfg, session, bossChatId, sourceMsgId } = params;
  if (target.kind === 'NOT_FOUND') {
    return { route: 'REPLY_ONLY', bossReply: '❓ Could not find prospect "' + target.query + '". Try #LeadNum, brand name, or full phone number.' };
  }
  if (target.kind === 'AMBIGUOUS') {
    const opts = target.matches.map(r => '#' + r['Lead #'] + ' ' + String(r['Brand Name']) + ' (' + (r['Phone (E164)'] || 'no phone') + ')').join('\\n• ');
    return { route: 'REPLY_ONLY', bossReply: '🔍 Multiple matches for "' + target.query + '" — reply with exact #LeadNum:\\n• ' + opts };
  }

  const isNewPhone = target.kind === 'NEW_PHONE';
  const lead = isNewPhone ? null : target.lead;
  const targetLeadNum = isNewPhone ? '' : String(lead['Lead #'] || '');
  const targetBrand = isNewPhone ? ('Prospect ' + target.phoneE164) : String(lead['Brand Name'] || '');
  const cleanB = isNewPhone ? target.phoneE164 : cleanBrandName(targetBrand);
  const targetPhone = isNewPhone ? target.phoneE164 : normE164(lead['Phone (E164)']);
  const targetChatId = isNewPhone ? target.chatId : (String(lead['WA Chat ID'] || '').trim() || (targetPhone + '@c.us'));

  if (!targetPhone) {
    return { route: 'REPLY_ONLY', bossReply: '⚠️ Lead #' + targetLeadNum + ' (' + cleanB + ') has no phone number in the Sheet.' };
  }

  let finalActionType = actionType;
  let finalMsg = String(messageText || '').trim();
  let mediaDriveId = '';
  let mediaFilename = '';
  let previewPrefix = '';

  if (actionType === 'SEND_RATE_CARD') {
    mediaDriveId = String(cfg.rate_card_drive_file_id || '').trim();
    if (!mediaDriveId || mediaDriveId.includes('PASTE_YOUR')) {
      return { route: 'REPLY_ONLY', bossReply: '⚠️ rate_card_drive_file_id is not configured in Bot Config.' };
    }
    mediaFilename = 'december_rate_card.jpg';
    if (!finalMsg) finalMsg = "Here\\x27s my December promo rate card — feel free to reach out whenever you\\x27re ready!";
    previewPrefix = 'Send Rate Card to ' + (isNewPhone ? ('NEW ' + targetPhone) : ('#' + targetLeadNum + ' ' + cleanB + ' (' + targetPhone + ')'));
  } else if (actionType === 'SEND_SAMPLES') {
    const cat = inferSampleCategory(params.sampleCategory, lead);
    if (cat === 'beauty') {
      mediaDriveId = String(cfg.sample_beauty_drive_id || '1_JA1sAmcma_KuGQ1YCOaBV7faifg6Xba').trim();
      mediaFilename = 'sample_beauty.jpg';
    } else if (cat === 'sme') {
      mediaDriveId = String(cfg.sample_sme_drive_id || '1wUJ2pDoq3pSZD8xx8rEkAA6RX-l8K2CJ').trim();
      mediaFilename = 'sample_sme.jpg';
    } else {
      mediaDriveId = String(cfg.sample_food_drive_id || '14vbmxMdKHMNsbBjf-fIUu91neIWYmAxV').trim();
      mediaFilename = 'sample_food.jpg';
    }
    if (!finalMsg) finalMsg = 'Here is a recent sample flyer — let me know which style fits your brand best.';
    previewPrefix = 'Send ' + cat.toUpperCase() + ' Sample to ' + (isNewPhone ? ('NEW ' + targetPhone) : ('#' + targetLeadNum + ' ' + cleanB + ' (' + targetPhone + ')'));
  } else if (actionType === 'SEND_FLYER') {
    mediaDriveId = lead ? String(lead['Drive File ID'] || '').trim() : '';
    if (!mediaDriveId) {
      return { route: 'REPLY_ONLY', bossReply: '⚠️ #' + targetLeadNum + ' ' + cleanB + ' has no Drive File ID yet. Reply with a text message instead or upload a design first.' };
    }
    mediaFilename = String(lead['Design Filename'] || (targetLeadNum + '_flyer.jpg')).replace(/\\.[^.]+$/, '.jpg');
    if (!finalMsg) {
      finalMsg = String(lead['Custom Opener'] || '').trim() || 'Made a clean promo design for your brand — mind if I share it with you here? No strings attached.';
    }
    previewPrefix = 'Send Flyer to #' + targetLeadNum + ' ' + cleanB + ' (' + targetPhone + ')';
  } else {
    finalActionType = isNewPhone ? 'SEND_NEW_TEXT' : 'SEND_TEXT';
    if (!finalMsg) {
      return { route: 'REPLY_ONLY', bossReply: '❓ What message should I send to ' + (isNewPhone ? targetPhone : ('#' + targetLeadNum + ' ' + cleanB)) + '?' };
    }
    previewPrefix = isNewPhone ? ('Send to NEW ' + targetPhone) : ('Send to #' + targetLeadNum + ' ' + cleanB + ' (' + targetPhone + ')');
  }

  const snippet = finalMsg.replace(/\\s+/g, ' ').slice(0, 120) + (finalMsg.length > 120 ? '...' : '');
  const previewText = isNewPhone
    ? (previewPrefix + ': "' + snippet + '" — reply YES to send & add to CRM (or NO to cancel)')
    : (previewPrefix + ': "' + snippet + '" — reply YES to send (or NO to cancel)');

  const commandId = 'cmd_' + Date.now() + '_' + Math.floor(Math.random() * 900 + 100);
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  return {
    route: 'STAGE_PREVIEW',
    session,
    bossChatId,
    sourceMsgId,
    commandId,
    actionType: finalActionType,
    targetLeadNum,
    targetBrand,
    targetPhone,
    targetChatId,
    messageText: finalMsg,
    mediaDriveId,
    mediaFilename,
    previewText,
    expiresAt,
    bossReply: previewText,
  };
}
`;

const parseBossCommand = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Parse Boss Command & Deterministic Router',
    parameters: {
      jsCode: `const inp = $('Boss Command Sub-Workflow Trigger').first().json || {};
const cfgRows = $('Read Bot Config').all().map(i => i.json);
const cfg = {};
for (const r of cfgRows) {
  const k = String(r['Setting Key'] || '').trim();
  if (k) cfg[k] = String(r['Value'] ?? '').trim();
}
const queue = $('Read Outreach Queue').all().map(i => i.json).filter(r => r && r['Lead #']);
const sessions = $('Get WAHA Sessions').all().map(i => i.json).filter(Boolean);
const recentMsgs = $('Get Recent Messages').all().map(i => i.json).filter(Boolean);
const pendingRows = $('Get Pending Boss Commands').all().map(i => i.json).filter(r => r && r.command_id);

${SHARED_RESOLVER_HELPERS}

// 1. Defense-in-depth whitelist guard (only authorized Boss numbers!)
const bossListRaw = String(cfg.boss_whatsapp_numbers || '2349049907020');
const bossSet = new Set(bossListRaw.split(',').map(normE164).filter(Boolean));
const bossPhone = normE164(inp.bossPhone);
if (!bossPhone || !bossSet.has(bossPhone)) {
  return [{ json: { route: 'IGNORE', reason: 'Unauthorized sender: ' + String(inp.bossPhone || '') } }];
}

const session = String(inp.session || cfg.waha_session || 'design');
const bossChatId = String(inp.bossChatId || (bossPhone + '@c.us'));
const sourceMsgId = String(inp.msgId || ('boss_' + Date.now()));

// 2. Retry/Duplicate source message dedupe
if (pendingRows.some(p => String(p.source_msg_id || '') === sourceMsgId)) {
  return [{ json: { route: 'IGNORE', reason: 'Duplicate Boss sourceMsgId ignored' } }];
}

// Extract clean command text (strip [Replying to: "..."] prefix if Boss quoted a message)
const rawInput = String(inp.rawText || inp.body || '').trim();
const quotedBody = String(inp.quotedBody || '').trim();
const cleanCmd = rawInput.replace(/^\\[Replying to [^\\]]+\\]\\s*/i, '').trim();

if (!cleanCmd) {
  return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: buildHelpReply() } }];
}

const activePending = pendingRows
  .filter(p => String(p.status || '').toUpperCase() === 'PENDING' && String(p.boss_chat_id || bossChatId) === bossChatId)
  .sort((a, b) => (Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0)) || (Number(b.id || 0) - Number(a.id || 0)));
const latestPending = activePending[0] || null;
const isPendingValid = Boolean(latestPending && Date.parse(latestPending.expires_at || 0) > Date.now());

// === COMMAND 1: YES / CONFIRM / GO / OK ===
if (/^(yes|y|yep|yeah|confirm|send|go|proceed|ok|okay|do it)\\b[!.]*$/i.test(cleanCmd)) {
  if (!isPendingValid) {
    return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: 'No pending send to confirm (previews expire after 15 mins).' } }];
  }
  const p = latestPending;
  const targetLead = p.target_lead_num
    ? queue.find(r => String(r['Lead #']).trim() === String(p.target_lead_num).trim())
    : queue.find(r => normE164(r['Phone (E164)']) === normE164(p.target_phone));
  const actionType = String(p.action_type || 'SEND_TEXT');
  const nowIso = new Date().toISOString();
  const postSendTakeoverUntil = actionType === 'SEND_TEXT'
    ? new Date(Date.now() + 24 * 3600 * 1000).toISOString()
    : (targetLead ? String(targetLead['Human Takeover Until'] || '') : '');
  const nextLeadNum = getNextLeadNum(queue);
  const nextFollowUpAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
  const targetLabel = p.target_lead_num
    ? ('#' + p.target_lead_num + ' ' + cleanBrandName(p.target_brand))
    : ('NEW ' + p.target_phone);

  return [{
    json: {
      route: 'CONFIRM_SEND',
      session,
      bossChatId,
      confirmCommandId: String(p.command_id),
      actionType,
      targetLeadNum: String(p.target_lead_num || ''),
      targetBrand: String(p.target_brand || ('Prospect ' + p.target_phone)),
      targetPhone: normE164(p.target_phone),
      targetChatId: String(p.target_chat_id || (normE164(p.target_phone) + '@c.us')),
      messageText: String(p.message_text || ''),
      mediaDriveId: String(p.media_drive_id || ''),
      mediaFilename: String(p.media_filename || 'design.jpg'),
      nextLeadNum,
      nextFollowUpAt,
      postSendTakeoverUntil,
      sentAt: nowIso,
      bossReply: '✅ Sent to ' + targetLabel + ' (' + normE164(p.target_phone) + ').' + (actionType === 'SEND_NEW_TEXT' ? (' Added as Lead #' + nextLeadNum + '.') : ''),
    },
  }];
}

// === COMMAND 2: NO / CANCEL / ABORT ===
if (/^(no|n|nope|cancel|abort|nevermind|never mind|stop|skip)\\b[!.]*$/i.test(cleanCmd)) {
  if (!latestPending) {
    return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: 'No pending send to cancel.' } }];
  }
  const targetLabel = latestPending.target_lead_num
    ? ('#' + latestPending.target_lead_num + ' ' + cleanBrandName(latestPending.target_brand))
    : String(latestPending.target_phone || 'prospect');
  return [{
    json: {
      route: 'CANCEL_PENDING',
      session,
      bossChatId,
      cancelCommandId: String(latestPending.command_id),
      bossReply: '❌ Cancelled pending send to ' + targetLabel + '.',
    },
  }];
}

// === COMMAND 3: HELP / ? ===
if (/^(help|\\?|commands|menu)$/i.test(cleanCmd)) {
  return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: buildHelpReply() } }];
}

// === COMMAND 4: STATUS / REPORT / SUMMARY ===
if (/^(status|report|stats|summary|today|today'?s? (report|summary|status)|kpi|kpis)$/i.test(cleanCmd)) {
  return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: buildStatusReply(cfg, queue, sessions, recentMsgs) } }];
}

// === COMMAND 5: LIST LEADS (HOT / WARM / REPLIED / READY / NEEDS DESIGN / PAID) ===
const listM = cleanCmd.match(/^(?:list\\s+)?(hot|warm|replied|ready|needs design|paid|leads)$/i);
if (listM) {
  return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: buildLeadListReply(listM[1], queue) } }];
}

// === COMMAND 6: GLOBAL PAUSE / RESUME ===
if (/^(pause|pause bot|stop bot|pause all|halt bot)$/i.test(cleanCmd)) {
  return [{
    json: {
      route: 'UPDATE_CONFIG',
      session,
      bossChatId,
      configKey: 'automation_paused',
      configValue: 'TRUE',
      bossReply: '⏸️ Automation PAUSED (WF1/WF2 drips halted). Reply RESUME anytime.',
    },
  }];
}
if (/^(resume|start bot|unpause|resume all|resume bot)$/i.test(cleanCmd)) {
  return [{
    json: {
      route: 'UPDATE_CONFIG',
      session,
      bossChatId,
      configKey: 'automation_paused',
      configValue: 'FALSE',
      bossReply: '▶️ Automation RESUMED (WF1/WF2 drips active).',
    },
  }];
}

// Helper: Update Lead while preserving all unchanged Sheet columns
function buildLeadUpdate(lead, updates, bossReply) {
  const leadNum = String(lead['Lead #']);
  return {
    route: 'UPDATE_LEAD',
    session,
    bossChatId,
    leadNum,
    updateStatus: Object.prototype.hasOwnProperty.call(updates, 'status') ? updates.status : String(lead['Outreach Status'] || ''),
    updateHeat: Object.prototype.hasOwnProperty.call(updates, 'heat') ? updates.heat : String(lead['Heat'] || ''),
    updateNextFollowUp: Object.prototype.hasOwnProperty.call(updates, 'nextFollowUp') ? updates.nextFollowUp : String(lead['Next Follow-Up At'] || ''),
    updateTakeoverUntil: Object.prototype.hasOwnProperty.call(updates, 'takeoverUntil') ? updates.takeoverUntil : String(lead['Human Takeover Until'] || ''),
    updateNotes: Object.prototype.hasOwnProperty.call(updates, 'notes') ? updates.notes : String(lead['Notes'] || ''),
    bossReply,
  };
}

// === COMMAND 7: INFO / CHECK / CHAT / HISTORY <target> ===
const infoM = cleanCmd.match(/^(?:info|check|chat|history|lookup|details?)\\s+(.+)$/i);
if (infoM) {
  const target = resolveTarget(infoM[1], quotedBody, queue);
  if (target.kind === 'LEAD') {
    return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: buildLeadInfoReply(target.lead, recentMsgs) } }];
  }
  if (target.kind === 'AMBIGUOUS') {
    const opts = target.matches.map(r => '#' + r['Lead #'] + ' ' + r['Brand Name']).join(', ');
    return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: '🔍 Multiple matches: ' + opts + '. Specify #LeadNum.' } }];
  }
  return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: '❓ Lead not found for "' + infoM[1].trim() + '".' } }];
}

// === COMMAND 8: UNPAUSE <target> ===
const unpauseLeadM = cleanCmd.match(/^(?:unpause|resume|enable ai(?: on| for)?)\\s+(.+)$/i);
if (unpauseLeadM) {
  const target = resolveTarget(unpauseLeadM[1], quotedBody, queue);
  if (target.kind === 'LEAD') {
    const num = String(target.lead['Lead #']);
    return [{
      json: buildLeadUpdate(target.lead, { takeoverUntil: '' }, '▶️ AI resumed on #' + num + ' ' + cleanBrandName(target.lead['Brand Name']) + '.'),
    }];
  }
}

// === COMMAND 9: PAUSE / MUTE / TAKEOVER <target> [Nh] ===
const pauseLeadM = cleanCmd.match(/^(?:pause|mute|takeover|hold)\\s+(.+?)(?:\\s+(\\d+)\\s*(?:h|hr|hrs|hour|hours))?$/i);
if (pauseLeadM) {
  const hrs = Math.min(720, Math.max(1, parseInt(pauseLeadM[2] || '24', 10)));
  const target = resolveTarget(pauseLeadM[1], quotedBody, queue);
  if (target.kind === 'LEAD') {
    const num = String(target.lead['Lead #']);
    const until = new Date(Date.now() + hrs * 3600 * 1000).toISOString();
    return [{
      json: buildLeadUpdate(
        target.lead,
        { takeoverUntil: until, nextFollowUp: '' },
        '⏸️ AI paused ' + hrs + 'h on #' + num + ' ' + cleanBrandName(target.lead['Brand Name']) + '.'
      ),
    }];
  }
}

// === COMMAND 10: OPTOUT <target> & MARK <target> <status> ===
const optOutM = cleanCmd.match(/^(?:optout|opt-out|opt out)\\s+(.+)$/i);
if (optOutM) {
  const target = resolveTarget(optOutM[1], quotedBody, queue);
  if (target.kind === 'LEAD') {
    const num = String(target.lead['Lead #']);
    return [{
      json: buildLeadUpdate(
        target.lead,
        { status: 'Opted Out', heat: 'Cold', nextFollowUp: '' },
        '🛑 Marked #' + num + ' ' + cleanBrandName(target.lead['Brand Name']) + ' as Opted Out.'
      ),
    }];
  }
}
const markM = cleanCmd.match(/^(?:mark|set)\\s+(.+?)\\s+(?:as\\s+)?(paid|closed|won|hot|warm|cold|opted\\s*out|optout|replied|sent)$/i);
if (markM) {
  const target = resolveTarget(markM[1], quotedBody, queue);
  if (target.kind === 'LEAD') {
    const val = markM[2].toLowerCase().replace(/\\s+/g, '');
    const updates = {};
    if (val === 'paid' || val === 'closed' || val === 'won') {
      updates.status = 'Paid'; updates.heat = 'Hot'; updates.nextFollowUp = '';
    } else if (val === 'hot') {
      updates.status = 'Hot'; updates.heat = 'Hot';
    } else if (val === 'warm') {
      updates.heat = 'Warm';
    } else if (val === 'cold') {
      updates.heat = 'Cold';
    } else if (val === 'optedout' || val === 'optout') {
      updates.status = 'Opted Out'; updates.heat = 'Cold'; updates.nextFollowUp = '';
    } else if (val === 'replied') {
      updates.status = 'Replied';
    } else if (val === 'sent') {
      updates.status = 'Sent';
    }
    const num = String(target.lead['Lead #']);
    return [{
      json: buildLeadUpdate(
        target.lead,
        updates,
        '✅ Updated #' + num + ' ' + cleanBrandName(target.lead['Brand Name']) + ' -> ' + (updates.status || target.lead['Outreach Status']) + '/' + (updates.heat || target.lead['Heat']) + '.'
      ),
    }];
  }
}

// === COMMAND 11: NOTE <target> <text> ===
const noteM = cleanCmd.match(/^note\\s+(?:for\\s+)?(#?\\d{1,4}|(?:\\+?234|0)[789][01]\\d[\\d\\s-]{7,12}|[^:\\n]+?(?=\\s*:))\\s*:?\\s+([\\s\\S]+)$/i);
if (noteM) {
  const target = resolveTarget(noteM[1], quotedBody, queue);
  if (target.kind === 'LEAD') {
    const noteText = noteM[2].trim();
    const shortDate = new Date().toISOString().slice(0, 10);
    const oldNotes = String(target.lead['Notes'] || '').trim();
    const mergedNotes = oldNotes ? (oldNotes + ' | [Boss ' + shortDate + ': ' + noteText + ']') : ('[Boss ' + shortDate + ': ' + noteText + ']');
    return [{
      json: buildLeadUpdate(
        target.lead,
        { notes: mergedNotes },
        '📝 Added note to #' + target.lead['Lead #'] + ' ' + cleanBrandName(target.lead['Brand Name']) + '.'
      ),
    }];
  }
}

// === COMMAND 12: RATE CARD [<target>] ===
const rcMatch = cleanCmd.match(/^(?:send\\s+(?:them\\s+|him\\s+|her\\s+)?(?:the\\s+)?|drop\\s+)?rate\\s*card(?:\\s+(?:to|for)\\s+(.+)|\\s+(.+))?$/i)
  || (quotedBody && /^send\\s+(them|him|her|it|this lead|that lead)\\s+(?:the\\s+)?rate\\s*card$/i.test(cleanCmd) ? ['', 'them', ''] : null);
if (rcMatch) {
  const qTarget = (rcMatch[1] || rcMatch[2] || '').trim();
  const target = resolveTarget(qTarget, quotedBody, queue);
  return [{ json: stageSendAction({ actionType: 'SEND_RATE_CARD', target, messageText: '', cfg, session, bossChatId, sourceMsgId }) }];
}

// === COMMAND 13: SAMPLES [food|beauty|sme] [<target>] ===
const sampMatch = cleanCmd.match(/^(?:send\\s+(?:them\\s+|him\\s+|her\\s+)?)?(?:(food|beauty|sme)\\s+)?samples?(?:\\s+(?:to|for)\\s+(.+)|\\s+(.+))?$/i)
  || (quotedBody && /^send\\s+(them|him|her)\\s+(?:(food|beauty|sme)\\s+)?samples?$/i.test(cleanCmd) ? cleanCmd.match(/^send\\s+(them|him|her)\\s+(?:(food|beauty|sme)\\s+)?samples?$/i) : null);
if (sampMatch) {
  let reqCat = sampMatch[1] || '';
  let qTarget = (sampMatch[2] || sampMatch[3] || '').trim();
  if (/^(them|him|her)$/i.test(sampMatch[1] || '')) {
    qTarget = sampMatch[1];
    reqCat = sampMatch[2] || '';
  } else {
    const catHead = qTarget.match(/^(food|beauty|sme)\\s+(.+)$/i);
    if (catHead && !reqCat) {
      reqCat = catHead[1];
      qTarget = catHead[2];
    }
  }
  const target = resolveTarget(qTarget, quotedBody, queue);
  return [{ json: stageSendAction({ actionType: 'SEND_SAMPLES', sampleCategory: reqCat, target, messageText: '', cfg, session, bossChatId, sourceMsgId }) }];
}

// === COMMAND 14: FLYER [<target>] ===
const flyerMatch = cleanCmd.match(/^(?:send\\s+(?:them\\s+|him\\s+|her\\s+)?(?:the\\s+)?)?flyer(?:\\s+(?:to|for)\\s+(.+)|\\s+(.+))?$/i)
  || (quotedBody && /^send\\s+(them|him|her)\\s+(?:the|their)?\\s*flyer$/i.test(cleanCmd) ? ['', 'them', ''] : null);
if (flyerMatch) {
  const qTarget = (flyerMatch[1] || flyerMatch[2] || '').trim();
  const target = resolveTarget(qTarget, quotedBody, queue);
  return [{ json: stageSendAction({ actionType: 'SEND_FLYER', target, messageText: '', cfg, session, bossChatId, sourceMsgId }) }];
}

// === COMMAND 15: SEND / MSG / TELL / TEXT / REPLY <target> <message> ===
const sendPrefixM = cleanCmd.match(/^(?:send(?:\\s+to)?|msg|message|tell|text|reply(?:\\s+to)?)\\s+([\\s\\S]+)$/i);
if (sendPrefixM) {
  const rest = sendPrefixM[1].trim();
  let tQuery = '';
  let tMsg = '';

  // Try explicit pattern: #101 <msg> or lead 101 <msg> or phone <msg> or pronoun <msg>
  const explicitM = rest.match(/^(lead\\s*#?\\d{1,4}|#\\d{1,4}|(?:\\+?234[\\s-]?|0)[789][01]\\d[\\s-]?\\d{3}[\\s-]?\\d{4}|them|him|her|this lead|this brand)(?:\\s*[:,-]|\\s+)([\\s\\S]+)$/i);
  if (explicitM) {
    tQuery = explicitM[1].trim();
    tMsg = explicitM[2].trim();
  } else {
    // Try explicit delimiter (: or newline or quoted message)
    const delimM = rest.match(/^([^:\\n"]+?)\\s*(?::|\\n)\\s*([\\s\\S]+)$/);
    if (delimM) {
      tQuery = delimM[1].trim();
      tMsg = delimM[2].trim();
    } else {
      // Longest matching prefix (4 down to 1 words) against Queue brand/owner names
      const toks = rest.split(/\\s+/);
      for (let k = Math.min(4, toks.length - 1); k >= 1; k--) {
        const cand = toks.slice(0, k).join(' ');
        const res = resolveTarget(cand, quotedBody, queue);
        if (res.kind === 'LEAD' || res.kind === 'AMBIGUOUS') {
          tQuery = cand;
          tMsg = toks.slice(k).join(' ').trim();
          break;
        }
      }
    }
  }

  if (tQuery && tMsg) {
    const target = resolveTarget(tQuery, quotedBody, queue);
    return [{ json: stageSendAction({ actionType: 'SEND_TEXT', target, messageText: tMsg, cfg, session, bossChatId, sourceMsgId }) }];
  }
}

// === FALLBACK: NATURAL LANGUAGE LLM INTERPRETER ===
const dirLeads = [];
const qTokens = cleanCmd.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
for (const r of queue) {
  const hay = (String(r['Brand Name'] || '') + ' ' + String(r['Owner Name'] || '')).toLowerCase();
  if (qTokens.some(t => hay.includes(t))) dirLeads.push(r);
}
for (let i = queue.length - 1; i >= 0 && dirLeads.length < 40; i--) {
  if (!dirLeads.includes(queue[i])) dirLeads.push(queue[i]);
}
const leadsDirectory = dirLeads.slice(0, 40).map(r =>
  '#' + r['Lead #'] + ' | ' + String(r['Brand Name']) + ' | ' + normE164(r['Phone (E164)']) + ' | ' + (r['Outreach Status'] || '') + '/' + (r['Heat'] || '') + (r['Drive File ID'] ? ' | HAS_FLYER' : '')
).join('\\n');

return [{
  json: {
    route: 'CALL_LLM',
    session,
    bossChatId,
    sourceMsgId,
    cleanCmd,
    quotedBody: quotedBody || '(none)',
    pendingSummary: isPendingValid ? ('PENDING: ' + latestPending.preview_text) : 'NONE',
    leadsDirectory,
  },
}];`,
    },
  },
});

const needsLlmGate = ifElse({
  version: 2.2,
  config: {
    name: 'Needs Boss LLM?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'boss-llm',
            leftValue: expr('{{ $json.route }}'),
            rightValue: 'CALL_LLM',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const bossNvidiaModel = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatNvidia',
  version: 1,
  config: {
    name: 'Boss NVIDIA Nemotron (Free)',
    credentials: {
      nvidiaApi: { id: 'T7JSFgWCwbFGcz8y', name: 'NVIDIA Nemotron account' },
    },
    parameters: {
      model: expr('{{ "nvidia/nemotron-3.5-super-vl-120b-a12b" }}'),
      options: {
        temperature: 0.1,
        maxTokens: 2048,
        timeout: 25000,
        maxRetries: 1,
      },
    },
  },
});

const bossGeminiFallback = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatGoogleGemini',
  version: 1.1,
  config: {
    name: 'Boss Gemini Fallback',
    credentials: {
      googlePalmApi: { id: 'jay7Bd52IkhpiXCs', name: 'Google Gemini(PaLM) Api account' },
    },
    parameters: {
      modelName: 'models/gemini-3-flash-preview',
      options: {
        temperature: 0.1,
        maxOutputTokens: 1024,
      },
    },
  },
});

const bossLlmChain = node({
  type: '@n8n/n8n-nodes-langchain.chainLlm',
  version: 1.9,
  config: {
    name: 'Boss Command Interpreter (NVIDIA)',
    parameters: {
      promptType: 'define',
      needsFallback: true,
      messages: {
        messageValues: [
          {
            type: 'SystemMessagePromptTemplate',
            message: `You translate private WhatsApp instructions from Balogun (the agency owner) into ONE strict JSON command object for his Sales Bot CRM.

SAFETY RULES:
1. You NEVER execute prospect sends directly. Every outbound prospect action MUST return a STAGE_* action so the deterministic layer shows Balogun a 1-line preview requiring his "YES" reply.
2. NEVER invent Lead #s, brand names, or phone numbers not in LEADS_DIRECTORY, QUOTED_MSG, or BOSS_MESSAGE.
3. If the target or intent is unclear, return action="CLARIFY" with a crisp helpful question in clarify_reply.

ALLOWED ACTIONS:
- "STAGE_SEND_TEXT": send a WhatsApp text to a lead/phone. Draft a natural, casual-professional reply if Balogun gave a rough instruction (no "Im Balogun", no portfolio URLs). Put exact target in target_query (#num, phone, or brand name) and drafted message in message_text.
- "STAGE_RATE_CARD": send the December Rate Card image to target_query.
- "STAGE_SAMPLES": send portfolio sample JPG (sample_category="food"|"beauty"|"sme") to target_query.
- "STAGE_FLYER": send the lead existing bespoke flyer from Drive to target_query.
- "PAUSE_BOT" / "RESUME_BOT": globally pause or resume WF1/WF2 automation.
- "PAUSE_LEAD" / "UNPAUSE_LEAD": pause AI on target_query for pause_hours (default 24) or resume AI.
- "MARK_LEAD": update status_value ("Paid"|"Hot"|"Replied"|"Opted Out"|"Sent") and/or heat_value ("Hot"|"Warm"|"Cold") on target_query.
- "ADD_NOTE": append note_text to target_query Notes.
- "STATUS" / "LIST_LEADS" (put filter in status_value: "HOT"|"WARM"|"REPLIED"|"READY"|"NEEDS DESIGN"|"PAID") / "LEAD_INFO".
- "CLARIFY": ask Balogun to clarify target or wording.

Output STRICT JSON ONLY (no markdown, no commentary):
{"action":"STAGE_SEND_TEXT|STAGE_RATE_CARD|STAGE_SAMPLES|STAGE_FLYER|PAUSE_BOT|RESUME_BOT|PAUSE_LEAD|UNPAUSE_LEAD|MARK_LEAD|ADD_NOTE|STATUS|LIST_LEADS|LEAD_INFO|CLARIFY","target_query":"","status_value":"","heat_value":"","pause_hours":24,"sample_category":"food","note_text":"","message_text":"","clarify_reply":""}`,
          },
        ],
      },
      text: expr('QUOTED_MSG:\n{{ $json.quotedBody }}\n\nPENDING_PREVIEW:\n{{ $json.pendingSummary }}\n\nLEADS_DIRECTORY:\n{{ $json.leadsDirectory }}\n\nBOSS_MESSAGE:\n{{ $json.cleanCmd }}'),
    },
    subnodes: {
      model: [bossNvidiaModel, bossGeminiFallback],
    },
  },
});

const resolveFinalBossAction = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Resolve Final Boss Action',
    parameters: {
      jsCode: `const parsed = $('Parse Boss Command & Deterministic Router').first().json;
if (parsed.route !== 'CALL_LLM') {
  return [{ json: parsed }];
}

const cfgRows = $('Read Bot Config').all().map(i => i.json);
const cfg = {};
for (const r of cfgRows) {
  const k = String(r['Setting Key'] || '').trim();
  if (k) cfg[k] = String(r['Value'] ?? '').trim();
}
const queue = $('Read Outreach Queue').all().map(i => i.json).filter(r => r && r['Lead #']);
const sessions = $('Get WAHA Sessions').all().map(i => i.json).filter(Boolean);
const recentMsgs = $('Get Recent Messages').all().map(i => i.json).filter(Boolean);

${SHARED_RESOLVER_HELPERS}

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

const session = parsed.session;
const bossChatId = parsed.bossChatId;
const sourceMsgId = parsed.sourceMsgId;
const quotedBody = parsed.quotedBody === '(none)' ? '' : String(parsed.quotedBody || '');

if (!d || typeof d !== 'object' || !d.action) {
  return [{
    json: {
      route: 'REPLY_ONLY',
      session,
      bossChatId,
      bossReply: '❓ Didn\\x27t quite catch that instruction. Try e.g. "SEND #101 Hey Midee..." or reply HELP.',
    },
  }];
}

const act = String(d.action).toUpperCase().trim();

if (act === 'STATUS') {
  return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: buildStatusReply(cfg, queue, sessions, recentMsgs) } }];
}
if (act === 'LIST_LEADS') {
  return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: buildLeadListReply(d.status_value || 'HOT', queue) } }];
}
if (act === 'PAUSE_BOT' || act === 'RESUME_BOT') {
  const val = act === 'PAUSE_BOT' ? 'TRUE' : 'FALSE';
  return [{
    json: {
      route: 'UPDATE_CONFIG',
      session,
      bossChatId,
      configKey: 'automation_paused',
      configValue: val,
      bossReply: act === 'PAUSE_BOT'
        ? '⏸️ Automation PAUSED (WF1/WF2 drips halted). Reply RESUME anytime.'
        : '▶️ Automation RESUMED (WF1/WF2 drips active).',
    },
  }];
}

if (act === 'STAGE_SEND_TEXT' || act === 'STAGE_RATE_CARD' || act === 'STAGE_SAMPLES' || act === 'STAGE_FLYER') {
  const mapType = {
    STAGE_SEND_TEXT: 'SEND_TEXT',
    STAGE_RATE_CARD: 'SEND_RATE_CARD',
    STAGE_SAMPLES: 'SEND_SAMPLES',
    STAGE_FLYER: 'SEND_FLYER',
  };
  const target = resolveTarget(d.target_query || '', quotedBody, queue);
  return [{
    json: stageSendAction({
      actionType: mapType[act],
      target,
      messageText: String(d.message_text || ''),
      sampleCategory: String(d.sample_category || ''),
      cfg,
      session,
      bossChatId,
      sourceMsgId,
    }),
  }];
}

if (act === 'LEAD_INFO') {
  const target = resolveTarget(d.target_query || '', quotedBody, queue);
  if (target.kind === 'LEAD') {
    return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: buildLeadInfoReply(target.lead, recentMsgs) } }];
  }
  return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: '❓ Specify #LeadNum or brand name to inspect.' } }];
}

if (act === 'PAUSE_LEAD' || act === 'UNPAUSE_LEAD' || act === 'MARK_LEAD' || act === 'ADD_NOTE') {
  const target = resolveTarget(d.target_query || '', quotedBody, queue);
  if (target.kind !== 'LEAD') {
    return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: '❓ Could not uniquely identify which lead to update. Specify #LeadNum.' } }];
  }
  const lead = target.lead;
  const num = String(lead['Lead #']);
  let status = String(lead['Outreach Status'] || '');
  let heat = String(lead['Heat'] || '');
  let nextFollowUp = String(lead['Next Follow-Up At'] || '');
  let takeoverUntil = String(lead['Human Takeover Until'] || '');
  let notes = String(lead['Notes'] || '');
  let reply = '';

  if (act === 'PAUSE_LEAD') {
    const hrs = Math.min(720, Math.max(1, Number(d.pause_hours || 24)));
    takeoverUntil = new Date(Date.now() + hrs * 3600 * 1000).toISOString();
    nextFollowUp = '';
    reply = '⏸️ AI paused ' + hrs + 'h on #' + num + ' ' + cleanBrandName(lead['Brand Name']) + '.';
  } else if (act === 'UNPAUSE_LEAD') {
    takeoverUntil = '';
    reply = '▶️ AI resumed on #' + num + ' ' + cleanBrandName(lead['Brand Name']) + '.';
  } else if (act === 'MARK_LEAD') {
    if (d.status_value) status = String(d.status_value);
    if (d.heat_value) heat = String(d.heat_value);
    if (status === 'Paid' || status === 'Opted Out') nextFollowUp = '';
    reply = '✅ Updated #' + num + ' ' + cleanBrandName(lead['Brand Name']) + ' -> ' + status + '/' + heat + '.';
  } else if (act === 'ADD_NOTE') {
    const nt = String(d.note_text || '').trim();
    if (!nt) return [{ json: { route: 'REPLY_ONLY', session, bossChatId, bossReply: '❓ What note text should I save?' } }];
    const shortDate = new Date().toISOString().slice(0, 10);
    notes = notes ? (notes + ' | [Boss ' + shortDate + ': ' + nt + ']') : ('[Boss ' + shortDate + ': ' + nt + ']');
    reply = '📝 Added note to #' + num + ' ' + cleanBrandName(lead['Brand Name']) + '.';
  }

  return [{
    json: {
      route: 'UPDATE_LEAD',
      session,
      bossChatId,
      leadNum: num,
      updateStatus: status,
      updateHeat: heat,
      updateNextFollowUp: nextFollowUp,
      updateTakeoverUntil: takeoverUntil,
      updateNotes: notes,
      bossReply: reply,
    },
  }];
}

return [{
  json: {
    route: 'REPLY_ONLY',
    session,
    bossChatId,
    bossReply: String(d.clarify_reply || '❓ Could not determine exact target/action. Specify #LeadNum or reply HELP.'),
  },
}];`,
    },
  },
});

const notIgnored = ifElse({
  version: 2.2,
  config: {
    name: 'Not Ignored?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'not-ign-route',
            leftValue: expr('{{ $json.route }}'),
            rightValue: 'IGNORE',
            operator: { type: 'string', operation: 'notEquals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const isUpdateConfigGate = ifElse({
  version: 2.2,
  config: {
    name: 'Is Update Config?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          { id: 'upd-cfg', leftValue: expr('{{ $json.route }}'), rightValue: 'UPDATE_CONFIG', operator: { type: 'string', operation: 'equals' } },
        ],
        combinator: 'and',
      },
    },
  },
});

const updateBotConfigSheet = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Update Bot Config (Sheet)',
    executeOnce: true,
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'update',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Bot Config' },
      columns: {
        mappingMode: 'defineBelow',
        matchingColumns: ['Setting Key'],
        value: {
          'Setting Key': expr('{{ $("Resolve Final Boss Action").first().json.configKey }}'),
          'Value': expr('{{ $("Resolve Final Boss Action").first().json.configValue }}'),
        },
        schema: [
          { id: 'Setting Key', displayName: 'Setting Key', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'Value', displayName: 'Value', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const isUpdateLeadGate = ifElse({
  version: 2.2,
  config: {
    name: 'Is Update Lead?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          { id: 'upd-lead', leftValue: expr('{{ $json.route }}'), rightValue: 'UPDATE_LEAD', operator: { type: 'string', operation: 'equals' } },
        ],
        combinator: 'and',
      },
    },
  },
});

const updateLeadRowSheet = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Update Lead Row (Sheet)',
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
          'Lead #': expr('{{ $("Resolve Final Boss Action").first().json.leadNum }}'),
          'Outreach Status': expr('{{ $("Resolve Final Boss Action").first().json.updateStatus }}'),
          'Heat': expr('{{ $("Resolve Final Boss Action").first().json.updateHeat }}'),
          'Next Follow-Up At': expr('{{ $("Resolve Final Boss Action").first().json.updateNextFollowUp }}'),
          'Human Takeover Until': expr('{{ $("Resolve Final Boss Action").first().json.updateTakeoverUntil }}'),
          'Notes': expr('{{ $("Resolve Final Boss Action").first().json.updateNotes }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Heat', displayName: 'Heat', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Next Follow-Up At', displayName: 'Next Follow-Up At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Human Takeover Until', displayName: 'Human Takeover Until', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Notes', displayName: 'Notes', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const isStagePreviewGate = ifElse({
  version: 2.2,
  config: {
    name: 'Is Stage Preview?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          { id: 'stage-prev', leftValue: expr('{{ $json.route }}'), rightValue: 'STAGE_PREVIEW', operator: { type: 'string', operation: 'equals' } },
        ],
        combinator: 'and',
      },
    },
  },
});

const supersedeOldPending = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Supersede Old Pending Commands',
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'update',
      dataTableId: { __rl: true, mode: 'id', value: BOSS_COMMANDS_TABLE_ID },
      filters: {
        conditions: [
          { keyName: 'status', condition: 'eq', keyValue: 'PENDING' },
        ],
      },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          status: 'SUPERSEDED',
        },
        schema: [
          { id: 'status', displayName: 'status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
    onError: 'continueRegularOutput',
  },
});

const savePendingCommand = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Save Pending Command (Data Table)',
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: BOSS_COMMANDS_TABLE_ID },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          command_id: expr('{{ $("Resolve Final Boss Action").first().json.commandId }}'),
          status: 'PENDING',
          action_type: expr('{{ $("Resolve Final Boss Action").first().json.actionType }}'),
          boss_chat_id: expr('{{ $("Resolve Final Boss Action").first().json.bossChatId }}'),
          source_msg_id: expr('{{ $("Resolve Final Boss Action").first().json.sourceMsgId }}'),
          target_lead_num: expr('{{ $("Resolve Final Boss Action").first().json.targetLeadNum }}'),
          target_brand: expr('{{ $("Resolve Final Boss Action").first().json.targetBrand }}'),
          target_phone: expr('{{ $("Resolve Final Boss Action").first().json.targetPhone }}'),
          target_chat_id: expr('{{ $("Resolve Final Boss Action").first().json.targetChatId }}'),
          message_text: expr('{{ $("Resolve Final Boss Action").first().json.messageText }}'),
          media_drive_id: expr('{{ $("Resolve Final Boss Action").first().json.mediaDriveId }}'),
          media_filename: expr('{{ $("Resolve Final Boss Action").first().json.mediaFilename }}'),
          preview_text: expr('{{ $("Resolve Final Boss Action").first().json.previewText }}'),
          expires_at: expr('{{ $("Resolve Final Boss Action").first().json.expiresAt }}'),
        },
        schema: [
          { id: 'command_id', displayName: 'command_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'status', displayName: 'status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'action_type', displayName: 'action_type', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'boss_chat_id', displayName: 'boss_chat_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'source_msg_id', displayName: 'source_msg_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'target_lead_num', displayName: 'target_lead_num', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'target_brand', displayName: 'target_brand', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'target_phone', displayName: 'target_phone', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'target_chat_id', displayName: 'target_chat_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'message_text', displayName: 'message_text', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'media_drive_id', displayName: 'media_drive_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'media_filename', displayName: 'media_filename', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'preview_text', displayName: 'preview_text', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'expires_at', displayName: 'expires_at', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
  },
});

const isCancelPendingGate = ifElse({
  version: 2.2,
  config: {
    name: 'Is Cancel Pending?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          { id: 'cancel-pend', leftValue: expr('{{ $json.route }}'), rightValue: 'CANCEL_PENDING', operator: { type: 'string', operation: 'equals' } },
        ],
        combinator: 'and',
      },
    },
  },
});

const markCommandCancelled = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Mark Command Cancelled (Data Table)',
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'update',
      dataTableId: { __rl: true, mode: 'id', value: BOSS_COMMANDS_TABLE_ID },
      filters: {
        conditions: [
          { keyName: 'command_id', condition: 'eq', keyValue: expr('{{ $("Resolve Final Boss Action").first().json.cancelCommandId }}') },
        ],
      },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          status: 'CANCELLED',
        },
        schema: [
          { id: 'status', displayName: 'status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
    onError: 'continueRegularOutput',
  },
});

const isConfirmSendGate = ifElse({
  version: 2.2,
  config: {
    name: 'Is Confirm Send?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          { id: 'confirm-send', leftValue: expr('{{ $json.route }}'), rightValue: 'CONFIRM_SEND', operator: { type: 'string', operation: 'equals' } },
        ],
        combinator: 'and',
      },
    },
  },
});

const lockCommandExecuted = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Lock Command Executed (Data Table)',
    executeOnce: true,
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'update',
      dataTableId: { __rl: true, mode: 'id', value: BOSS_COMMANDS_TABLE_ID },
      filters: {
        conditions: [
          { keyName: 'command_id', condition: 'eq', keyValue: expr('{{ $("Resolve Final Boss Action").first().json.confirmCommandId }}') },
        ],
      },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          status: 'EXECUTED',
        },
        schema: [
          { id: 'status', displayName: 'status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
    },
  },
});

const checkTargetExists = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'WAHA Check Target Exists',
    executeOnce: true,
    credentials: {
      httpHeaderAuth: { id: 'sPaNlrhEjspvTB8s', name: 'Header Auth account' },
    },
    parameters: {
      method: 'GET',
      url: expr('https://waha.balos.tech/api/contacts/check-exists?phone={{ $("Resolve Final Boss Action").first().json.targetPhone }}&session={{ $("Resolve Final Boss Action").first().json.session }}'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const targetExistsGate = ifElse({
  version: 2.2,
  config: {
    name: 'Target Valid on WhatsApp?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'exists-ok',
            leftValue: expr('{{ $json.numberExists !== false }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const formatInvalidNumberReply = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Format Invalid Number Reply',
    parameters: {
      jsCode: `const dec = $('Resolve Final Boss Action').first().json;
return [{
  json: {
    overrideBossReply: '⚠️ Number ' + dec.targetPhone + ' is not on WhatsApp — nothing sent.',
  },
}];`,
    },
  },
});

const confirmedHasMedia = ifElse({
  version: 2.2,
  config: {
    name: 'Confirmed Send Has Media?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'has-drive-media',
            leftValue: expr('{{ Boolean($("Resolve Final Boss Action").first().json.mediaDriveId) }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const downloadMediaDrive = node({
  type: 'n8n-nodes-base.googleDrive',
  version: 3,
  config: {
    name: 'Download Media From Drive',
    executeOnce: true,
    credentials: {
      googleDriveOAuth2Api: { id: 'Sn5tUv1eLz3iUIGS', name: 'Google Drive account' },
    },
    parameters: {
      resource: 'file',
      operation: 'download',
      fileId: { __rl: true, mode: 'id', value: expr('{{ $("Resolve Final Boss Action").first().json.mediaDriveId }}') },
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

const sendConfirmedMedia = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Send Confirmed Media',
    executeOnce: true,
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Resolve Final Boss Action").first().json.session, chatId: $("Resolve Final Boss Action").first().json.targetChatId, caption: $("Resolve Final Boss Action").first().json.messageText, file: { mimetype: "image/jpeg", filename: $("Resolve Final Boss Action").first().json.mediaFilename, data: $json.mediaB64 } }) }}'),
      options: { timeout: 45000 },
    },
  },
});

const sendConfirmedText = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Send Confirmed Text',
    executeOnce: true,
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Resolve Final Boss Action").first().json.session, chatId: $("Resolve Final Boss Action").first().json.targetChatId, text: $("Resolve Final Boss Action").first().json.messageText }) }}'),
      options: { timeout: 30000 },
    },
  },
});

const logConfirmedOutbound = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Log Confirmed Outbound (Data Table)',
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: MESSAGES_TABLE_ID },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          lead_num: expr('{{ $("Resolve Final Boss Action").first().json.actionType === "SEND_NEW_TEXT" ? $("Resolve Final Boss Action").first().json.nextLeadNum : ($("Resolve Final Boss Action").first().json.targetLeadNum || "") }}'),
          brand_name: expr('{{ $("Resolve Final Boss Action").first().json.targetBrand }}'),
          wa_chat_id: expr('{{ $("Resolve Final Boss Action").first().json.targetChatId }}'),
          phone_e164: expr('{{ $("Resolve Final Boss Action").first().json.targetPhone }}'),
          wa_message_id: expr('{{ String(($json.id && $json.id._serialized) || $json.id || ("boss_" + Date.now())) }}'),
          direction: 'outbound',
          sent_by: 'boss_cmd',
          message_type: expr('{{ $("Resolve Final Boss Action").first().json.mediaDriveId ? "image" : "text" }}'),
          body: expr('{{ $("Resolve Final Boss Action").first().json.messageText }}'),
          media_file_id: expr('{{ $("Resolve Final Boss Action").first().json.mediaDriveId || "" }}'),
          ai_intent: expr('{{ "BOSS_" + $("Resolve Final Boss Action").first().json.actionType }}'),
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

const isNewLeadSend = ifElse({
  version: 2.2,
  config: {
    name: 'Is New Lead Send?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'new-lead-send',
            leftValue: expr('{{ $("Resolve Final Boss Action").first().json.actionType }}'),
            rightValue: 'SEND_NEW_TEXT',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const appendNewLeadSheet = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Append New Lead (Sheet)',
    executeOnce: true,
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'append',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Autonomous Outreach Queue' },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          'Lead #': expr('{{ $("Resolve Final Boss Action").first().json.nextLeadNum }}'),
          'Brand Name': expr('{{ $("Resolve Final Boss Action").first().json.targetBrand }}'),
          'Phone (E164)': expr('{{ $("Resolve Final Boss Action").first().json.targetPhone }}'),
          'WA Chat ID': expr('{{ $("Resolve Final Boss Action").first().json.targetChatId }}'),
          'WA Active / Business': 'Yes (Verified)',
          'Outreach Status': 'Sent',
          'Heat': 'Warm',
          'Custom Opener': expr('{{ $("Resolve Final Boss Action").first().json.messageText }}'),
          'Assigned Session': expr('{{ $("Resolve Final Boss Action").first().json.session }}'),
          'First Sent At': expr('{{ $("Resolve Final Boss Action").first().json.sentAt }}'),
          'Last Outbound At': expr('{{ $("Resolve Final Boss Action").first().json.sentAt }}'),
          'Follow-Up Count': '0',
          'Next Follow-Up At': expr('{{ $("Resolve Final Boss Action").first().json.nextFollowUpAt }}'),
          'Notes': 'Added via Boss Command Router (WF5)',
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Brand Name', displayName: 'Brand Name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Phone (E164)', displayName: 'Phone (E164)', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA Chat ID', displayName: 'WA Chat ID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA Active / Business', displayName: 'WA Active / Business', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Heat', displayName: 'Heat', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Custom Opener', displayName: 'Custom Opener', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Assigned Session', displayName: 'Assigned Session', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'First Sent At', displayName: 'First Sent At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Last Outbound At', displayName: 'Last Outbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Follow-Up Count', displayName: 'Follow-Up Count', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Next Follow-Up At', displayName: 'Next Follow-Up At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Notes', displayName: 'Notes', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
    onError: 'continueRegularOutput',
  },
});

const syncExistingLeadOutboundSheet = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Sync Existing Lead Outbound (Sheet)',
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
          'Lead #': expr('{{ $("Resolve Final Boss Action").first().json.targetLeadNum }}'),
          'Last Outbound At': expr('{{ $("Resolve Final Boss Action").first().json.sentAt }}'),
          'Human Takeover Until': expr('{{ $("Resolve Final Boss Action").first().json.postSendTakeoverUntil }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'Last Outbound At', displayName: 'Last Outbound At', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Human Takeover Until', displayName: 'Human Takeover Until', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
    onError: 'continueRegularOutput',
  },
});

const replyToBoss = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'WAHA Reply to Boss',
    executeOnce: true,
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Resolve Final Boss Action").first().json.session, chatId: $("Resolve Final Boss Action").first().json.bossChatId, text: ($json && $json.overrideBossReply) ? $json.overrideBossReply : $("Resolve Final Boss Action").first().json.bossReply }) }}'),
      options: { timeout: 20000 },
    },
    onError: 'continueRegularOutput',
  },
});

const confirmedPostLog = logConfirmedOutbound.to(
  isNewLeadSend
    .onTrue(appendNewLeadSheet.to(replyToBoss))
    .onFalse(syncExistingLeadOutboundSheet.to(replyToBoss))
);

const actionPipeline = resolveFinalBossAction.to(
  notIgnored.onTrue(
    isUpdateConfigGate
      .onTrue(updateBotConfigSheet.to(replyToBoss))
      .onFalse(
        isUpdateLeadGate
          .onTrue(updateLeadRowSheet.to(replyToBoss))
          .onFalse(
            isStagePreviewGate
              .onTrue(supersedeOldPending.to(savePendingCommand).to(replyToBoss))
              .onFalse(
                isCancelPendingGate
                  .onTrue(markCommandCancelled.to(replyToBoss))
                  .onFalse(
                    isConfirmSendGate
                      .onTrue(
                        lockCommandExecuted
                          .to(checkTargetExists)
                          .to(
                            targetExistsGate
                              .onTrue(
                                confirmedHasMedia
                                  .onTrue(
                                    downloadMediaDrive
                                      .to(convertMediaJpeg)
                                      .to(mediaToBase64)
                                      .to(sendConfirmedMedia)
                                      .to(confirmedPostLog)
                                  )
                                  .onFalse(sendConfirmedText.to(confirmedPostLog))
                              )
                              .onFalse(formatInvalidNumberReply.to(replyToBoss))
                          )
                      )
                      .onFalse(replyToBoss)
                  )
              )
          )
      )
  )
);

export default workflow('design-outreach-05-boss-router', 'Design Outreach — 5. Boss Private WhatsApp Command Router', { settings: { timezone: 'Africa/Lagos' } })
  .add(bossTrigger)
  .to(readConfig)
  .to(readQueue)
  .to(getSessions)
  .to(getRecentMessages)
  .to(getPendingCommands)
  .to(parseBossCommand)
  .to(
    needsLlmGate
      .onTrue(bossLlmChain.to(actionPipeline))
      .onFalse(actionPipeline)
  );
