# Autonomous 30/Day n8n + WAHA Design Outreach — Setup & Go-Live Runbook

Your complete autonomous WhatsApp outreach, follow-up, lead-feeding, and AI closing engine is deployed in Draft mode inside the **`Design Outreach`** folder (`BzJr1uSzWxvLVvge`) on **`https://n8n.balos.tech`** and wired to your live **Google Sheet** (`10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs`), **Google Drive `designs/`**, **WAHA (`https://waha.balos.tech`, live session `design`)**, **NVIDIA Nemotron Free Model**, and **native n8n Data Tables** (zero external Supabase setup required).

---

## 1. Live Deployed & Verified Resources

### Google Sheet (Primary Database & Control Panel)
- **Spreadsheet:** [15-Day ₦500k Graphics Sprint — CRM & Scorecard](https://docs.google.com/spreadsheets/d/10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs/edit)
- **Live Automation Tabs:**
  - **`Autonomous Outreach Queue`** — All 69 leads synced (`29` already-sent Dec 1/5 leads protected, `20+` Warm leads queued for Follow-Up #1, `4` Ready bespoke IG Ads leads `#32–#35`, `14` Needs Design). `Assigned Session` is pre-set to `design`.
  - **`Design Briefs (Flyer Factory)`** — Auto-populated creative briefs for every active-on-WhatsApp business so you & Gemini can design 4:5 flyers with zero manual research.
  - **`Bot Config`** — Live kill switch (`automation_paused`), `waha_session = design`, daily cap (`30`), Rate Card Drive ID, bank details, and `lead_source` (`serper` or `apify`).

### Native n8n Data Tables (Already Created & Seeded in Project `fGNtZh0NZmXAjS6B`)
No Supabase SQL setup is needed — all operational state runs inside native n8n Data Tables:
- **`design_waha_sessions`** (`id: y5cSE1KH1N4t0LYc`): Seeded with live session `design` (`phone_e164: 2348112561354`, `daily_limit: 30`, `sends_today: 0`, `followup_limit_today: 25`, `followups_today: 0`, `min_gap_seconds: 720`, `is_active: true`).
- **`design_messages`** (`id: NT1HKMWhMlNUwJK5`): 11-column conversation log & dedupe store (`lead_num`, `brand_name`, `wa_chat_id`, `phone_e164`, `wa_message_id`, `direction`, `sent_by`, `message_type`, `body`, `media_file_id`, `ai_intent`).

### Deployed Workflows on `n8n.balos.tech` (`Design Outreach` Folder — Currently Draft, 6/6 Verified Green)
1. **WF0A — Drive Designs & Sheet Sync:** https://n8n.balos.tech/workflow/gGoU9BCwJrhEpSvk *(Test Execution `#19136`: `success`)*
2. **WF0B — Active-on-WhatsApp Lead Feeder (Serper + Apify):** https://n8n.balos.tech/workflow/oUeuk4NhO3tPoHr9 *(MCP `validate_workflow`: `VALID`)*
3. **WF1 — 30/Day Bespoke Flyer Drip Sender:** https://n8n.balos.tech/workflow/arCBRIrurKvbSKcJ *(Test Execution `#19139`: `success`)*
4. **WF2 — Autonomous Follow-Up Engine:** https://n8n.balos.tech/workflow/CIM59CzEcw5XO0Wt *(Test Execution `#19140`: `success`)*
5. **WF3 — AI Sales Closer & Rate Card Bot:** https://n8n.balos.tech/workflow/E4nxRNapIBqyhpIS *(Test Execution `#19141`: `success`)*
6. **WF4 — Daily Reset, WAHA Watchdog & 7pm Digest:** https://n8n.balos.tech/workflow/VbPgIcMsZnOv2IhW *(Test Executions `#19137` Health & `#19138` Reset: `success`)*

---

## 2. Already Verified Infrastructure (Zero Action Needed)
- **Google OAuth on `n8n.balos.tech`:** Google Drive (`41` files listed), Google Sheets (`69` queue rows & `17` config rows read cleanly once per run), and Gmail are all connected and verified live.
- **WAHA Session `design`:** Already `WORKING` on `https://waha.balos.tech` (linked to `2348112561354@c.us`), with webhook already set to `https://n8n.balos.tech/webhook/design-outreach-waha` (`session.status`, `message`, `message.any`). Your old real-estate workflows stay safely isolated on session `default`.
- **SIM Warm-Up Note:** Because WAHA session `design` uses `2348112561354` (rather than `09169768208`), confirm whether `2348112561354` is already warmed before sending `30/day`. If it's a brand-new SIM, lower `daily_limit` in `design_waha_sessions` (e.g., `10` → `15` → `25` → `30` over Days 1–4).

---

## 3. 3-Minute Go-Live Checklist

### Step 1 — Fill 2 Private Cells in Google Sheet `Bot Config`
Open **`Bot Config`** in your Google Sheet and fill in:
1. **`rate_card_drive_file_id`** — Upload your December Promo Rate Card flyer to Google Drive and paste its File ID (the segment after `/d/` in the Drive share link).
2. **`bank_transfer_details`** — Paste your Bank Name, Account Number, and Account Name (kept private inside your Google Sheet, never stored in GitHub).

### Step 2 — *(Optional for Daily Lead Sourcing)* Attach Your Free Lead-Finder Key in `WF0B`
1. Sign up free at **https://serper.dev** (2,500 free queries, no card) and/or **https://apify.com** ($5/mo recurring free credits, no card).
2. Open **`WF0B`** (`https://n8n.balos.tech/workflow/oUeuk4NhO3tPoHr9`):
   - In **`Serper.dev Places Search (Free 2,500)`**, create/select a Header Auth credential (`Name: X-API-KEY`, `Value: <your serper key>`).
   - *(Optional backup)* In **`Apify Google Maps Scraper (Free $5/mo)`**, create/select a Bearer Auth credential (`<your apify token>`). Switch `Bot Config` → `lead_source` between `serper` and `apify` anytime.

### Step 3 — 2-Minute Sandbox Test & Publish
1. Keep `automation_paused = TRUE` in `Bot Config` first, add 1 temporary test row `#999` at the top of `Autonomous Outreach Queue` with a secondary WhatsApp number you control, `Outreach Status = Ready`, `Assigned Session = design`, and any clean `Drive File ID`.
2. Flip `automation_paused = FALSE`, run **`WF1`** manually once → confirm your test phone receives the converted HD JPEG flyer + `₦3,000` December Flash caption in 1 bubble.
3. Publish **`WF3`** (`https://n8n.balos.tech/workflow/E4nxRNapIBqyhpIS`) and reply from your test phone:
   - *"Send your rates"* → verify **`WF3`** replies via NVIDIA Nemotron in Balogun's voice + sends your Rate Card image.
   - *"Okay let's do the ₦10k pack"* → verify **`WF3`** sends the Hybrid Close + bank details + fires instant Gmail + WA Self-Chat alerts.
4. Remove test row `#999`, reset `sends_today = 0` in **`design_waha_sessions`** if needed, then **Publish all 6 workflows (`WF0A`, `WF0B`, `WF1`, `WF2`, `WF3`, `WF4`)**!

---

## 4. Daily Operating Loop (Hands-Free)
- **07:30 WAT (`WF0B`)**: Finds fresh active Lagos SMEs → verifies WhatsApp + WA Business profile → writes creative briefs into **`Design Briefs (Flyer Factory)`**.
- **Whenever you drop PNGs into Drive `designs/` (`WF0A`)**: Every 15 min, n8n auto-matches new PNGs (`NN_Brand_Name.png`), marks them **`Ready`**, and updates `Design Briefs` → `Uploaded to Drive`.
- **09:00–19:00 WAT (`WF1` + `WF2`)**: Sends up to **30 bespoke flyers/day** (with live WAHA chat-history anti-double-send guard + PNG→JPEG conversion) and hourly **+48h / +96h follow-ups** (starting with your Warm Dec 1/5 leads).
- **24/7 (`WF3`)**: Answers replies in Balogun's voice, sends Rate Card & Portfolio samples, closes packages, protects personal chats on `2348112561354`, pauses for 24h whenever you reply manually, and alerts you on hot buyers.
- **19:00 WAT (`WF4`)**: Sends your evening KPI digest + warns you if Ready custom designs drop below `15`.

---

## 5. Scaling Past 30/Day (Horizontal Multi-SIM Scaling)
To scale safely to **60–90+ bespoke outreaches/day**:
1. Start a new session (e.g., `design_2`) in WAHA (`https://waha.balos.tech/dashboard`) using a warmed secondary SIM.
2. Add 1 row in n8n Data Table **`design_waha_sessions`** (`id: y5cSE1KH1N4t0LYc`):
   - `session_name = "design_2"`, `phone_e164 = "234XXXXXXXXXX"`, `daily_limit = 15`, `sends_today = 0`, `followup_limit_today = 15`, `followups_today = 0`, `min_gap_seconds = 720`, `consecutive_errors = 0`, `is_active = true`.
3. `WF1` and `WF4` automatically load-balance & reset quotas across all active rows in `design_waha_sessions` with zero workflow edits!
