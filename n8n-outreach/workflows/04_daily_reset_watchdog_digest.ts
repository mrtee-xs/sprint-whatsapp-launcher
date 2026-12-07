import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

const SHEET_ID = '10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs';
const SUPABASE_URL = 'https://xsiitikrcckzivadvact.supabase.co';

// Branch 1: Midnight 00:05 WAT Daily Quota Reset
const midnightTrigger = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.2,
  config: {
    name: 'Midnight 00:05 WAT Quota Reset',
    parameters: {
      rule: {
        interval: [{ field: 'cronExpression', expression: '5 0 * * *' }],
      },
    },
  },
});

const resetQuotasRpc = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'Reset Daily WAHA Quotas (Supabase RPC)',
    credentials: {
      supabaseApi: { id: 'YWGgzgknbgRCXBaT', name: 'Supabase account' },
    },
    parameters: {
      method: 'POST',
      url: SUPABASE_URL + '/rest/v1/rpc/reset_design_waha_daily_quotas',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'supabaseApi',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: '{}',
      options: { timeout: 15000 },
    },
  },
});

// Branch 2: Every 30 Min WAHA Session Health Watchdog
const watchdogTrigger = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.2,
  config: {
    name: 'Every 30 Min WAHA Health Check',
    parameters: {
      rule: {
        interval: [{ field: 'minutes', minutesInterval: 30 }],
      },
    },
  },
});

const checkWahaSession = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'GET WAHA Session Status',
    credentials: {
      httpHeaderAuth: { id: 'sPaNlrhEjspvTB8s', name: 'Header Auth account' },
    },
    parameters: {
      method: 'GET',
      url: 'https://waha.balos.tech/api/sessions/default',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const isSessionDown = ifElse({
  version: 2.2,
  config: {
    name: 'Session Not WORKING?',
    parameters: {
      conditions: {
        options: { caseSensitive: false, typeValidation: 'loose' },
        conditions: [
          {
            id: 'not-working',
            leftValue: expr('{{ String($json.status || "ERROR") }}'),
            rightValue: 'WORKING',
            operator: { type: 'string', operation: 'notEquals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const emailWahaDown = node({
  type: 'n8n-nodes-base.gmail',
  version: 2.2,
  config: {
    name: 'Urgent Gmail: WAHA Disconnected',
    credentials: {
      gmailOAuth2: { id: 'Z5F0ORcWV834Ueod', name: 'Gmail account' },
    },
    parameters: {
      resource: 'message',
      operation: 'send',
      sendTo: 'balogunjoshuaolamiku@gmail.com',
      subject: expr('[URGENT] WAHA Session "default" Status: {{ $json.status || "UNREACHABLE" }}'),
      emailType: 'text',
      message: expr('Your WAHA WhatsApp session on https://waha.balos.tech needs attention.\n\nCurrent status: {{ $json.status || "UNREACHABLE" }}\nError detail: {{ $json.error || "None" }}\n\nOpen https://waha.balos.tech/dashboard to restart or re-scan QR code so autonomous outreach continues.'),
      options: { appendAttribution: false },
    },
  },
});

// Branch 3: Evening 19:00 WAT Scorecard Digest & Low-Design Buffer Alert
const eveningTrigger = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.2,
  config: {
    name: 'Evening 19:00 WAT Digest & Buffer Check',
    parameters: {
      rule: {
        interval: [{ field: 'cronExpression', expression: '0 19 * * 1-6' }],
      },
    },
  },
});

const readConfigDigest = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Read Bot Config (Digest)',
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

const readQueueDigest = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Read Outreach Queue (Digest)',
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

const buildEveningDigest = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build Evening KPI Digest & Low-Design Alert',
    parameters: {
      jsCode: `const cfgRows = $('Read Bot Config (Digest)').all().map(i => i.json);
const cfg = {};
for (const r of cfgRows) {
  const k = String(r['Setting Key'] || '').trim();
  if (k) cfg[k] = String(r['Value'] || '').trim();
}

const threshold = parseInt(cfg.low_design_alert_threshold || '15', 10);
const queue = $('Read Outreach Queue (Digest)').all().map(i => i.json);
const todayPrefix = new Date().toISOString().slice(0, 10);

let sentToday = 0;
let repliedTotal = 0;
let hotTotal = 0;
let readyDesigns = 0;
const needsDesignList = [];

for (const r of queue) {
  const st = String(r['Outreach Status'] || '').trim();
  const firstSent = String(r['First Sent At'] || '');
  if (firstSent.startsWith(todayPrefix)) sentToday++;
  if (st === 'Replied' || st === 'Hot' || st === 'Won' || st === 'Cold — Objection') repliedTotal++;
  if (st === 'Hot' || st === 'Won') hotTotal++;
  if (st === 'Ready') readyDesigns++;
  if (st === 'Needs Design' && String(r['Phone (E164)'] || '').trim()) {
    needsDesignList.push('#' + r['Lead #'] + ' ' + r['Brand Name'] + ' (' + r['Niche'] + ')');
  }
}

const lowBuffer = readyDesigns < threshold;
const lowBanner = lowBuffer
  ? ('⚠️ LOW CUSTOM DESIGN BUFFER: Only ' + readyDesigns + ' Ready flyers left (below ' + threshold + ')!\\nNext brands to render from Design Briefs tab:\\n- ' + needsDesignList.slice(0, 10).join('\\n- '))
  : ('✅ Bespoke Flyer Buffer Healthy: ' + readyDesigns + ' custom flyers Ready in Drive.');

const digestText = [
  '📊 DAILY DESIGN OUTREACH DIGEST (' + todayPrefix + ')',
  '',
  '• Cold Bespoke Flyers Sent Today: ' + sentToday + ' / ' + (cfg.daily_outreach_target || '30'),
  '• Total Replied Leads: ' + repliedTotal,
  '• Hot / Ready-to-Book Leads: ' + hotTotal,
  '• Ready Custom Designs Remaining: ' + readyDesigns,
  '• Active Leads Waiting on Design: ' + needsDesignList.length,
  '',
  lowBanner,
].join('\\n');

return [{
  json: {
    subject: (lowBuffer ? '[LOW DESIGNS] ' : '') + 'Daily Design Outreach Digest — ' + todayPrefix + ' (' + sentToday + ' sent, ' + hotTotal + ' hot)',
    digestText,
    notifyEmail: cfg.hot_lead_notify_email || 'balogunjoshuaolamiku@gmail.com',
    notifyWa: cfg.hot_lead_notify_wa || '2349169768208@c.us',
    session: cfg.waha_session || 'default',
  },
}];`,
    },
  },
});

const emailEveningDigest = node({
  type: 'n8n-nodes-base.gmail',
  version: 2.2,
  config: {
    name: 'Send Evening Digest Email',
    credentials: {
      gmailOAuth2: { id: 'Z5F0ORcWV834Ueod', name: 'Gmail account' },
    },
    parameters: {
      resource: 'message',
      operation: 'send',
      sendTo: expr('{{ $json.notifyEmail }}'),
      subject: expr('{{ $json.subject }}'),
      emailType: 'text',
      message: expr('{{ $json.digestText }}'),
      options: { appendAttribution: false },
    },
  },
});

const waEveningDigest = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Send Evening Digest to WA Self-Chat',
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
      jsonBody: expr('{{ JSON.stringify({ session: $("Build Evening KPI Digest & Low-Design Alert").first().json.session, chatId: $("Build Evening KPI Digest & Low-Design Alert").first().json.notifyWa, text: $("Build Evening KPI Digest & Low-Design Alert").first().json.digestText }) }}'),
      options: { timeout: 20000 },
    },
    onError: 'continueRegularOutput',
  },
});

export default workflow('design-outreach-04-reset-watchdog-digest', 'Design Outreach — 4. Daily Reset, WAHA Watchdog & 7pm Digest', { settings: { timezone: 'Africa/Lagos' } })
  .add(midnightTrigger)
  .to(resetQuotasRpc)
  .add(watchdogTrigger)
  .to(checkWahaSession)
  .to(isSessionDown.onTrue(emailWahaDown))
  .add(eveningTrigger)
  .to(readConfigDigest)
  .to(readQueueDigest)
  .to(buildEveningDigest)
  .to(emailEveningDigest)
  .to(waEveningDigest);
