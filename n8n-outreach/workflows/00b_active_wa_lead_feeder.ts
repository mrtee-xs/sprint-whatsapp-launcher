import { workflow, node, trigger, ifElse, languageModel, expr } from '@n8n/workflow-sdk';

const SHEET_ID = '10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs';

const morningSchedule = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.2,
  config: {
    name: 'Daily 07:30 WAT Lead Feeder',
    parameters: {
      rule: {
        interval: [{ field: 'cronExpression', expression: '30 7 * * 1-6' }],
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

const readExistingQueue = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Read Existing Outreach Queue',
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

const pickDailyQuery = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check Buffer & Pick Lagos Search Query',
    parameters: {
      jsCode: `const cfgRows = $('Read Bot Config').all().map(i => i.json);
const cfg = {};
for (const r of cfgRows) {
  const k = String(r['Setting Key'] || '').trim();
  if (k) cfg[k] = String(r['Value'] || '').trim();
}

const queueRows = $('Read Existing Outreach Queue').all().map(i => i.json);
let buffered = 0;
let maxLeadNum = 0;
const existingPhones = new Set();
const existingNames = new Set();

for (const r of queueRows) {
  const n = parseInt(String(r['Lead #'] || '0'), 10);
  if (n > maxLeadNum) maxLeadNum = n;
  const st = String(r['Outreach Status'] || '').trim();
  if (st === 'Ready' || st === 'Needs Design') buffered++;
  const ph = String(r['Phone (E164)'] || '').replace(/\\D+/g, '');
  if (ph) existingPhones.add(ph);
  const nm = String(r['Brand Name'] || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (nm) existingNames.add(nm);
}

if (buffered >= 60) {
  return [{ json: { shouldRun: false, reason: 'Buffer already has ' + buffered + ' leads', buffered } }];
}

const queries = [
  { niche: 'Grills & Suya', query: 'grill house suya shawarma Lekki Phase 1 Lagos Nigeria', ll: '@6.4474,3.4723,13z' },
  { niche: 'Small Chops & Catering', query: 'small chops event catering Ikeja GRA Lagos Nigeria', ll: '@6.5833,3.3500,13z' },
  { niche: 'Bakery & Cakes', query: 'custom cake bakery pastries Surulere Lagos Nigeria', ll: '@6.4973,3.3568,13z' },
  { niche: 'Grills & Suya', query: 'barbecue grill fish bole Victoria Island Lagos Nigeria', ll: '@6.4281,3.4219,13z' },
  { niche: 'Skincare & Beauty', query: 'skincare cosmetics spa beauty store Lekki Lagos Nigeria', ll: '@6.4474,3.4723,13z' },
  { niche: 'Small Chops & Catering', query: 'food trays catering kitchen Yaba Gbagada Lagos Nigeria', ll: '@6.5158,3.3898,13z' },
  { niche: 'Bakery & Cakes', query: 'celebration cakes desserts Ikoyi Victoria Island Lagos Nigeria', ll: '@6.4478,3.4375,13z' },
  { niche: 'Perfumes & Gifts', query: 'perfume gift hampers boutique Ikeja Lagos Nigeria', ll: '@6.6018,3.3515,13z' },
  { niche: 'Grills & Suya', query: 'smokehouse asun grills Magodo Omole Lagos Nigeria', ll: '@6.6188,3.3790,13z' },
  { niche: 'Restaurants & Bowls', query: 'nigerian food bowls peppersoup delivery Lekki Ajah Lagos Nigeria', ll: '@6.4698,3.5852,13z' },
];

const dayIdx = Math.floor(Date.now() / 86400000) % queries.length;
const chosen = queries[dayIdx];
const leadSource = (cfg.lead_source || 'serper').toLowerCase();

return [{
  json: {
    shouldRun: true,
    leadSource,
    niche: chosen.niche,
    query: chosen.query,
    ll: chosen.ll,
    maxLeadNum,
    existingPhones: Array.from(existingPhones),
    existingNames: Array.from(existingNames),
    wahaSession: cfg.waha_session || 'design',
  },
}];`,
    },
  },
});

const shouldRunCheck = ifElse({
  version: 2.2,
  config: {
    name: 'Needs More Buffered Leads?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          {
            id: 'run-flag',
            leftValue: expr('{{ $json.shouldRun }}'),
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const useSerperBranch = ifElse({
  version: 2.2,
  config: {
    name: 'Use Serper.dev (Primary) or Apify?',
    parameters: {
      conditions: {
        options: { caseSensitive: false, typeValidation: 'loose' },
        conditions: [
          {
            id: 'is-serper',
            leftValue: expr('{{ $json.leadSource }}'),
            rightValue: 'serper',
            operator: { type: 'string', operation: 'equals' },
          },
        ],
        combinator: 'and',
      },
    },
  },
});

const serperSearch = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'Serper.dev Places Search (Free 2,500)',
    credentials: {
      httpHeaderAuth: { id: '5er7DvTAmtVvfj0A', name: 'n8n Academy API Key' },
    },
    parameters: {
      method: 'POST',
      url: 'https://google.serper.dev/maps',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ q: $json.query, ll: $json.ll || "@6.5244,3.3792,12z", gl: "ng", hl: "en", page: 1 }) }}'),
      options: { timeout: 30000 },
    },
  },
});

const apifySearch = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'Apify Google Maps Scraper (Free $5/mo)',
    credentials: {
      httpBearerAuth: { id: 'CracHBdRuCAF0GQd', name: 'Bearer Auth account' },
    },
    parameters: {
      method: 'POST',
      url: 'https://api.apify.com/v2/acts/compass~crawler-google-places/run-sync-get-dataset-items',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpBearerAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ searchStringsArray: [$json.query], maxCrawledPlacesPerSearch: 20, language: "en", countryCode: "ng", skipClosedPlaces: true }) }}'),
      options: { timeout: 120000 },
    },
  },
});

const filterActiveSmes = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Layer 1: Filter Active Lagos SMEs & Mobile Phones',
    parameters: {
      jsCode: `const ctx = $('Check Buffer & Pick Lagos Search Query').first().json;
const existingPhones = new Set(ctx.existingPhones || []);
const existingNames = new Set(ctx.existingNames || []);

const inputItems = $input.all().map(i => i.json);
let places = [];
for (const item of inputItems) {
  if (Array.isArray(item.places)) {
    places = places.concat(item.places);
  } else if (item.title || item.name) {
    places.push(item);
  }
}

const out = [];
const seenPhones = new Set();

for (const p of places) {
  const name = String(p.title || p.name || '').trim();
  if (!name) continue;
  const normN = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (existingNames.has(normN)) continue;

  if (p.permanentlyClosed === true || p.temporarilyClosed === true) continue;
  if (p.businessStatus && String(p.businessStatus).toUpperCase() !== 'OPERATIONAL') continue;

  const reviews = Number(p.ratingCount ?? p.reviewsCount ?? p.userRatingCount ?? 0);
  const rating = Number(p.rating ?? p.totalScore ?? 0);
  // Active SME sweet spot: real customer traffic without giant corporate agencies
  if (reviews < 10 || reviews > 450) continue;
  if (rating > 0 && rating < 3.8) continue;

  const rawPhone = String(p.phoneNumber || p.phone || p.phoneUnformatted || '').trim();
  const digits = rawPhone.replace(/[\\s\\-()]+/g, '');
  const m = digits.match(/(?:\\+?234|0)([789][01]\\d{8})/);
  if (!m) continue;

  const local10 = m[1];
  const phoneE164 = '234' + local10;
  if (existingPhones.has(phoneE164) || seenPhones.has(phoneE164)) continue;
  seenPhones.add(phoneE164);

  const phoneDisplay = '0' + local10.slice(0, 3) + ' ' + local10.slice(3, 6) + ' ' + local10.slice(6);
  const website = String(p.website || p.websiteUri || '').trim();
  const siteLow = website.toLowerCase();
  const needsVisuals = !siteLow || /instagram\\.com|linktr\\.ee|wa\\.me|bumpa|facebook\\.com|tiktok\\.com/.test(siteLow);

  let baseScore = 4; // operational + valid Nigerian mobile
  if (reviews >= 15 && reviews <= 300) baseScore += 2; else baseScore += 1;
  if (rating >= 4.0) baseScore += 1;
  if (needsVisuals) baseScore += 1;

  const mapsUrl = p.url || (p.cid ? ('https://maps.google.com/?cid=' + p.cid) : ('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(name + ' Lagos')));

  out.push({
    json: {
      brandName: name,
      niche: String(p.category || p.categoryName || ctx.niche),
      phoneE164,
      phoneDisplay,
      waChatId: phoneE164 + '@c.us',
      address: String(p.address || p.street || 'Lagos, Nigeria'),
      website,
      rating,
      reviews,
      description: String(p.description || ''),
      mapsUrl,
      baseScore,
      sourceApi: ctx.leadSource === 'apify' ? 'Apify' : 'Serper.dev',
      wahaSession: ctx.wahaSession || 'design',
    },
  });
}

return out.slice(0, 15);`,
    },
  },
});

const wahaCheckExists = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'Layer 2: WAHA Verify WhatsApp Registered',
    credentials: {
      httpHeaderAuth: { id: 'sPaNlrhEjspvTB8s', name: 'Header Auth account' },
    },
    parameters: {
      method: 'GET',
      url: expr('https://waha.balos.tech/api/contacts/check-exists?phone={{ $json.phoneE164 }}&session={{ $json.wahaSession }}'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const filterRegisteredWa = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Keep Only Active WhatsApp Numbers',
    parameters: {
      jsCode: `const candidates = $('Layer 1: Filter Active Lagos SMEs & Mobile Phones').all();
const checks = $input.all();
const verified = [];

for (let i = 0; i < candidates.length; i++) {
  const lead = candidates[i].json;
  const chk = (checks[i] && checks[i].json) || {};
  if (chk.numberExists === true) {
    const returnedId = String(chk.chatId || '');
    const isLid = returnedId.endsWith('@lid');
    verified.push({
      json: {
        ...lead,
        waChatId: isLid ? lead.waChatId : (returnedId || lead.waChatId),
        waLid: isLid ? returnedId : '',
      },
    });
  }
}
return verified;`,
    },
  },
});

const wahaGetContactProfile = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'Layer 3A: WAHA Contact & Business Check',
    credentials: {
      httpHeaderAuth: { id: 'sPaNlrhEjspvTB8s', name: 'Header Auth account' },
    },
    parameters: {
      method: 'GET',
      url: expr('https://waha.balos.tech/api/contacts?contactId={{ encodeURIComponent($json.waChatId) }}&session={{ $json.wahaSession }}'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const wahaGetContactAbout = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.2,
  config: {
    name: 'Layer 3B: WAHA Fetch WhatsApp Business Bio',
    credentials: {
      httpHeaderAuth: { id: 'sPaNlrhEjspvTB8s', name: 'Header Auth account' },
    },
    parameters: {
      method: 'GET',
      url: expr('https://waha.balos.tech/api/contacts/about?contactId={{ encodeURIComponent($("Keep Only Active WhatsApp Numbers").item.json.waChatId) }}&session={{ $("Keep Only Active WhatsApp Numbers").item.json.wahaSession }}'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpHeaderAuth',
      options: { timeout: 15000 },
    },
    onError: 'continueRegularOutput',
  },
});

const mergeActiveProfile = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compute Active-on-WA Score (≥7)',
    parameters: {
      jsCode: `const baseCtx = $('Check Buffer & Pick Lagos Search Query').first().json;
let nextNum = Number(baseCtx.maxLeadNum || 69);

const leads = $('Keep Only Active WhatsApp Numbers').all();
const profiles = $('Layer 3A: WAHA Contact & Business Check').all();
const abouts = $input.all();

const out = [];
for (let i = 0; i < leads.length; i++) {
  const l = leads[i].json;
  const prof = (profiles[i] && profiles[i].json) || {};
  const abt = (abouts[i] && abouts[i].json) || {};

  const isBiz = prof.isBusiness === true;
  const pushname = String(prof.pushname || prof.name || '').trim();
  const aboutText = String(abt.about || '').trim();

  let score = Number(l.baseScore || 5);
  if (isBiz) score += 2;
  else if (aboutText || pushname) score += 1;
  score = Math.min(10, score);

  if (score < 7) continue;

  nextNum += 1;
  const waStatusLabel = isBiz ? 'Yes (WA Business)' : 'Yes (Personal WA)';
  const waProfileSummary = [
    waStatusLabel,
    pushname ? ('Name: ' + pushname) : '',
    aboutText ? ('Bio: ' + aboutText) : '',
  ].filter(Boolean).join(' | ');

  out.push({
    json: {
      leadNum: String(nextNum),
      ...l,
      isBusiness: isBiz,
      waStatusLabel,
      waProfileSummary,
      aboutText,
      finalScore: String(score),
    },
  });
}

return out;`,
    },
  },
});

const nvidiaModel = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatNvidia',
  version: 1,
  config: {
    name: 'NVIDIA Nemotron Free Model',
    credentials: {
      nvidiaApi: { id: 'T7JSFgWCwbFGcz8y', name: 'NVIDIA Nemotron account' },
    },
    parameters: {
      model: expr('{{ "nvidia/nemotron-3.5-bolt-e4b" }}'),
      options: {
        temperature: 0.6,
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

const buildCreativeBrief = node({
  type: '@n8n/n8n-nodes-langchain.chainLlm',
  version: 1.9,
  config: {
    name: 'Draft Flyer Creative Brief (NVIDIA)',
    parameters: {
      promptType: 'define',
      needsFallback: true,
      text: expr('Create a concise, fact-grounded 4:5 promotional flyer brief for this verified Lagos business. NEVER invent fake prices, fake phone numbers, or fake menu items not supported by the category/bio.\n\nBrand: {{ $json.brandName }}\nCategory: {{ $json.niche }}\nAddress: {{ $json.address }}\nPhone: {{ $json.phoneDisplay }}\nWebsite: {{ $json.website || "None" }}\nRating: {{ $json.rating }} ({{ $json.reviews }} reviews)\nWhatsApp Profile & Bio: {{ $json.waProfileSummary }}\nDescription: {{ $json.description }}\n\nReturn ONLY a JSON object with keys:\n- signature_items: string (verified dishes/products inferred strictly from category/bio)\n- headline: string (3-5 punchy uppercase commercial words)\n- sub_copy_cta: string (1 crisp offer line + WhatsApp CTA with exact phone {{ $json.phoneDisplay }})\n- palette_mood: string (2 studio hex colors + 35mm visual mood)\n- opener_caption: string (written from Balogun, a Lagos graphic designer, directly to the owner of {{ $json.brandName }}: 2-3 short warm WhatsApp lines gifting a free custom flyer for their business to post at zero cost, and offering more promo flyers via your December Flash Promo at ₦3,000/flyer, 4 flyers for ₦10,000, or 7 flyers for ₦18,000 — ask if they want your rate card; NEVER confuse flyer prices with their own products/services; ZERO URLs)'),
    },
    subnodes: {
      model: [nvidiaModel, groqFallback],
    },
  },
});

const formatBriefAndQueue = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Parse NVIDIA Brief & Strip Think Tags',
    parameters: {
      jsCode: `const leads = $('Compute Active-on-WA Score (≥7)').all();
const llmOut = $input.all();
const out = [];

for (let i = 0; i < leads.length; i++) {
  const l = leads[i].json;
  let raw = String((llmOut[i] && (llmOut[i].json.text || llmOut[i].json.output || llmOut[i].json.content)) || '');
  raw = raw.replace(/<think>[\\s\\S]*?<\\/think>/gi, '').trim();
  const jsonMatch = raw.match(/\\{[\\s\\S]*\\}/);
  let parsed = {};
  try {
    parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : {};
  } catch (e) {
    parsed = {};
  }

  const igMatch = String(l.website || '').match(/instagram\\.com\\/([^/?#]+)/i) || String(l.aboutText || '').match(/@([a-z0-9._]+)/i);
  const igOrSite = igMatch ? ('@' + igMatch[1]) : (l.website || '');

  const fallbackOpener = 'Hi ' + l.brandName + ', I designed this free December promo flyer for your ' + l.niche + ' promos — feel free to post it at zero cost.\\n\\nIf you love this style and need more for December orders, I\\'m running a December Flash Promo right now at ₦3,000/flyer (or 4 flyers for ₦10k / 7 for ₦18k, 24–48h delivery). Want me to drop my full promo rate card?';

  out.push({
    json: {
      'Lead #': l.leadNum,
      'Brand Name': l.brandName,
      'Owner Name': '',
      'IG Handle': igMatch ? ('@' + igMatch[1]) : '',
      'Niche': l.niche,
      'Phone (E164)': l.phoneE164,
      'WA Chat ID': l.waChatId,
      'WA LID': l.waLid || '',
      'WA Active / Business': l.waStatusLabel,
      'Drive File ID': '',
      'Design Filename': '',
      'Outreach Status': 'Needs Design',
      'Heat': 'Cold',
      'Lead Score (/10)': l.finalScore,
      'Custom Opener': parsed.opener_caption || fallbackOpener,
      'Assigned Session': l.wahaSession || 'design',
      'First Sent At': '',
      'Last Outbound At': '',
      'Last Inbound At': '',
      'Follow-Up Count': '0',
      'Next Follow-Up At': '',
      'Human Takeover Until': '',
      'Notes': l.sourceApi + ' | ' + l.rating + '★ (' + l.reviews + ' reviews) | ' + l.address,
      // Brief tab columns
      'Category / Niche': l.niche,
      'WhatsApp Number (Display)': l.phoneDisplay,
      'WA Business Profile & Bio': l.waProfileSummary,
      'Instagram / Website': igOrSite,
      'Lagos Address / Area': l.address,
      'Signature Dishes / Products & Offers': parsed.signature_items || l.niche,
      'Rating & Reviews': l.rating + ' ★ (' + l.reviews + ' reviews)',
      'Suggested Flyer Headline': parsed.headline || (l.brandName.toUpperCase() + ' SPECIAL'),
      'Suggested Sub-Copy & CTA': parsed.sub_copy_cta || ('Order now via WhatsApp ' + l.phoneDisplay),
      'Recommended Palette & Visual Mood': parsed.palette_mood || 'Warm Editorial Studio • 35mm Portra Film Grain',
      'Google Maps / Photo Link': l.mapsUrl,
      'Design Status': 'Needs Design',
      'Source API': l.sourceApi,
    },
  });
}

return out;`,
    },
  },
});

const appendToOutreachQueue = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Append Verified Leads to Outreach Queue',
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
          'Lead #': expr('{{ $json["Lead #"] }}'),
          'Brand Name': expr('{{ $json["Brand Name"] }}'),
          'Owner Name': expr('{{ $json["Owner Name"] }}'),
          'IG Handle': expr('{{ $json["IG Handle"] }}'),
          'Niche': expr('{{ $json["Niche"] }}'),
          'Phone (E164)': expr('{{ $json["Phone (E164)"] }}'),
          'WA Chat ID': expr('{{ $json["WA Chat ID"] }}'),
          'WA LID': expr('{{ $json["WA LID"] }}'),
          'WA Active / Business': expr('{{ $json["WA Active / Business"] }}'),
          'Drive File ID': expr('{{ $json["Drive File ID"] }}'),
          'Design Filename': expr('{{ $json["Design Filename"] }}'),
          'Outreach Status': expr('{{ $json["Outreach Status"] }}'),
          'Heat': expr('{{ $json["Heat"] }}'),
          'Lead Score (/10)': expr('{{ $json["Lead Score (/10)"] }}'),
          'Custom Opener': expr('{{ $json["Custom Opener"] }}'),
          'Assigned Session': expr('{{ $json["Assigned Session"] }}'),
          'Follow-Up Count': expr('{{ $json["Follow-Up Count"] }}'),
          'Notes': expr('{{ $json["Notes"] }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Brand Name', displayName: 'Brand Name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Owner Name', displayName: 'Owner Name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'IG Handle', displayName: 'IG Handle', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Niche', displayName: 'Niche', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Phone (E164)', displayName: 'Phone (E164)', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA Chat ID', displayName: 'WA Chat ID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA LID', displayName: 'WA LID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA Active / Business', displayName: 'WA Active / Business', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Drive File ID', displayName: 'Drive File ID', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Design Filename', displayName: 'Design Filename', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Outreach Status', displayName: 'Outreach Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Heat', displayName: 'Heat', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Lead Score (/10)', displayName: 'Lead Score (/10)', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Custom Opener', displayName: 'Custom Opener', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Assigned Session', displayName: 'Assigned Session', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Follow-Up Count', displayName: 'Follow-Up Count', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Notes', displayName: 'Notes', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const appendToDesignBriefs = node({
  type: 'n8n-nodes-base.googleSheets',
  version: 4.7,
  config: {
    name: 'Append Creative Briefs to Flyer Factory Tab',
    credentials: {
      googleSheetsOAuth2Api: { id: 'URTOlBkPVrJNy0UU', name: 'Google Sheets account' },
    },
    parameters: {
      resource: 'sheet',
      operation: 'append',
      documentId: { __rl: true, mode: 'id', value: SHEET_ID },
      sheetName: { __rl: true, mode: 'name', value: 'Design Briefs (Flyer Factory)' },
      columns: {
        mappingMode: 'defineBelow',
        value: {
          'Lead #': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Lead #"] }}'),
          'Brand Name': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Brand Name"] }}'),
          'Category / Niche': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Category / Niche"] }}'),
          'WhatsApp Number (Display)': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["WhatsApp Number (Display)"] }}'),
          'WA Business Profile & Bio': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["WA Business Profile & Bio"] }}'),
          'Instagram / Website': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Instagram / Website"] }}'),
          'Lagos Address / Area': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Lagos Address / Area"] }}'),
          'Signature Dishes / Products & Offers': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Signature Dishes / Products & Offers"] }}'),
          'Rating & Reviews': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Rating & Reviews"] }}'),
          'Suggested Flyer Headline': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Suggested Flyer Headline"] }}'),
          'Suggested Sub-Copy & CTA': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Suggested Sub-Copy & CTA"] }}'),
          'Recommended Palette & Visual Mood': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Recommended Palette & Visual Mood"] }}'),
          'Google Maps / Photo Link': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Google Maps / Photo Link"] }}'),
          'Design Status': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Design Status"] }}'),
          'Source API': expr('{{ $("Parse NVIDIA Brief & Strip Think Tags").item.json["Source API"] }}'),
        },
        schema: [
          { id: 'Lead #', displayName: 'Lead #', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Brand Name', displayName: 'Brand Name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Category / Niche', displayName: 'Category / Niche', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WhatsApp Number (Display)', displayName: 'WhatsApp Number (Display)', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'WA Business Profile & Bio', displayName: 'WA Business Profile & Bio', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Instagram / Website', displayName: 'Instagram / Website', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Lagos Address / Area', displayName: 'Lagos Address / Area', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Signature Dishes / Products & Offers', displayName: 'Signature Dishes / Products & Offers', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Rating & Reviews', displayName: 'Rating & Reviews', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Suggested Flyer Headline', displayName: 'Suggested Flyer Headline', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Suggested Sub-Copy & CTA', displayName: 'Suggested Sub-Copy & CTA', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Recommended Palette & Visual Mood', displayName: 'Recommended Palette & Visual Mood', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Google Maps / Photo Link', displayName: 'Google Maps / Photo Link', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Design Status', displayName: 'Design Status', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
          { id: 'Source API', displayName: 'Source API', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false },
        ],
      },
      options: {},
    },
  },
});

const postFilterPipeline = filterActiveSmes
  .to(wahaCheckExists)
  .to(filterRegisteredWa)
  .to(wahaGetContactProfile)
  .to(wahaGetContactAbout)
  .to(mergeActiveProfile)
  .to(buildCreativeBrief)
  .to(formatBriefAndQueue)
  .to(appendToOutreachQueue)
  .to(appendToDesignBriefs);

export default workflow('design-outreach-0b-lead-feeder', 'Design Outreach — 0B. Active-on-WhatsApp Lead Feeder (Serper + Apify)', { settings: { timezone: 'Africa/Lagos' } })
  .add(morningSchedule)
  .to(readConfig)
  .to(readExistingQueue)
  .to(pickDailyQuery)
  .to(
    shouldRunCheck.onTrue(
      useSerperBranch
        .onTrue(serperSearch.to(postFilterPipeline))
        .onFalse(apifySearch.to(postFilterPipeline))
    )
  );
