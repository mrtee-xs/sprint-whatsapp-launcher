# Autonomous 30/Day n8n + WAHA Design Outreach — Setup & Go-Live Runbook

Your complete autonomous WhatsApp outreach, follow-up, lead-feeding, and AI closing engine is deployed in Draft mode inside the **`Design Outreach`** folder on **`https://n8n.balos.tech`** and wired to your live **Google Sheet** (`10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs`), **Google Drive `designs/`**, **WAHA (`https://waha.balos.tech`)**, **NVIDIA Nemotron Free Model**, and **Supabase**.

---

## 1. Live Deployed Resources

### Google Sheet (Primary Database & Control Panel)
- **Spreadsheet:** [15-Day ₦500k Graphics Sprint — CRM & Scorecard](https://docs.google.com/spreadsheets/d/10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs/edit)
- **Live Automation Tabs:**
  - **`Autonomous Outreach Queue`** — All 69 leads synced (`29` already-sent Dec 1/5 leads protected, `20+` Warm leads queued for Follow-Up #1, `4` Ready bespoke IG Ads leads `#32–#35`, `14` Needs Design).
  - **`Design Briefs (Flyer Factory)`** — Auto-populated creative briefs for every active-on-WhatsApp business so you & Gemini can design 4:5 flyers with zero manual research.
  - **`Bot Config`** — Live kill switch (`automation_paused`), daily cap (`30`), Rate Card Drive ID, bank details, and `lead_source` (`serper` or `apify`).

### Deployed Workflows on `n8n.balos.tech` (`Design Outreach` Folder — Currently Draft)
1. **WF0A — Drive Designs & Sheet Sync:** https://n8n.balos.tech/workflow/5Of0ofvR2dYdFWd6
2. **WF0B — Active-on-WhatsApp Lead Feeder (Serper + Apify):** https://n8n.balos.tech/workflow/yZpy07RhBC2TqSda
3. **WF1 — 30/Day Bespoke Flyer Drip Sender:** https://n8n.balos.tech/workflow/bsAvenkjIspoHEIa
4. **WF2 — Autonomous Follow-Up Engine:** https://n8n.balos.tech/workflow/NSRhcs2uI1UsX1b1
5. **WF3 — AI Sales Closer & Rate Card Bot:** https://n8n.balos.tech/workflow/RWB9XeR7x1b0BOWr
6. **WF4 — Daily Reset, WAHA Watchdog & 7pm Digest:** https://n8n.balos.tech/workflow/U0WfZn4fKl60v0zJ

---

## 2. 5-Minute Go-Live Checklist

### Step 0 — Reconnect Google OAuth in n8n & Start WAHA Session `default` *(Caught by Live Smoke Test!)*
Live smoke tests against `n8n.balos.tech` (`#19117` & `#19118`) verified that WAHA is online & authenticated (82ms), and flagged 2 quick one-click items:
1. **Reconnect Google OAuth on `n8n.balos.tech` → Credentials:** Click **Reconnect** on **`Google Drive account`**, **`Gmail account`**, and verify **`Google Sheets account`** (their OAuth refresh tokens expired).
2. **Start WAHA Session `default`:** Open `https://waha.balos.tech/dashboard` → click **Start New Session** named **`default`** → scan the QR code with your business WhatsApp (`09169768208`) until status shows **`WORKING`**.

### Step 1 — Run the Tiny Supabase Memory Migration (Once)
1. Open your Supabase project (`xsiitikrcckzivadvact.supabase.co`) → **SQL Editor**.
2. Paste and run [`sql/001_memory_schema.sql`](./sql/001_memory_schema.sql).
3. This creates only 3 collision-free tables (`design_waha_sessions`, `design_messages`, `design_lid_cache`) + the midnight quota reset RPC — zero existing real-estate tables are touched.

### Step 2 — Fill 2 Private Cells in Google Sheet `Bot Config`
Open **`Bot Config`** in your Google Sheet and fill in:
1. **`rate_card_drive_file_id`** — Upload your existing December Promo Rate Card flyer to Google Drive and paste its File ID (the segment after `/d/` in the Drive share link).
2. **`bank_transfer_details`** — Paste your Bank Name, Account Number, and Account Name (kept private inside your Google Sheet, never stored in GitHub).

### Step 3 — Pause Old Balos Real Estate Workflows & Point WAHA Webhook to WF3
1. On `n8n.balos.tech`, **unpublish/pause** the real-estate workflows currently using WAHA session `default` (`Balos lead conversion engine`, `Cold-lead nurture`, `Viewing reminders`, `Balos — Agent Outbound & AI Co-Pilot`).
2. Publish **`WF3 — AI Sales Closer & Rate Card Bot`** (`https://n8n.balos.tech/workflow/RWB9XeR7x1b0BOWr`).
3. In your WAHA Dashboard (`https://waha.balos.tech/dashboard`) → Session **`default`** → **Webhooks**, set webhook URL to:
   ```text
   https://n8n.balos.tech/webhook/design-outreach-waha
   ```
   Enable event: **`message.any`** (this lets `WF3` detect BOTH inbound prospect replies AND your own manual replies for the 24-hour Human Takeover Lock).

### Step 4 — Attach Your Free Lead-Finder Key in `WF0B` (No Credit Card!)
1. Sign up free at **https://serper.dev** (2,500 free queries, no card) and/or **https://apify.com** ($5/mo recurring free credits, no card).
2. Open **`WF0B`** (`https://n8n.balos.tech/workflow/yZpy07RhBC2TqSda`):
   - In **`Serper.dev Places Search (Free 2,500)`**, create/select a Header Auth credential (`Name: X-API-KEY`, `Value: <your serper key>`).
   - *(Optional backup)* In **`Apify Google Maps Scraper (Free $5/mo)`**, create/select a Bearer Auth credential (`<your apify token>`). Switch `Bot Config` → `lead_source` between `serper` and `apify` anytime.

### Step 5 — 2-Minute Sandbox Test Before Going Live
1. Keep `automation_paused = TRUE` in `Bot Config` first, or add a test row `#999` at the top of `Autonomous Outreach Queue` with a secondary WhatsApp number you control, `Outreach Status = Ready`, and any clean `Drive File ID`.
2. Flip `automation_paused = FALSE`, run **`WF1`** manually once → confirm your test phone receives the converted HD JPEG flyer + `₦3,000` December Flash caption in 1 bubble.
3. Reply from your test phone:
   - *"Send your rates"* → verify **`WF3`** replies via NVIDIA Nemotron in Balogun's voice + sends your Rate Card image.
   - *"Okay let's do the ₦10k pack"* → verify **`WF3`** sends the Hybrid Close + bank details + fires instant Gmail + WA Self-Chat alerts.
4. Remove test row `#999`, then **Publish all 6 workflows (`WF0A`, `WF0B`, `WF1`, `WF2`, `WF3`, `WF4`)**!

---

## 3. Daily Operating Loop (Hands-Free)
- **07:30 WAT (`WF0B`)**: Finds fresh active Lagos SMEs → verifies WhatsApp + WA Business profile → writes creative briefs into **`Design Briefs (Flyer Factory)`**.
- **Whenever you drop PNGs into Drive `designs/` (`WF0A`)**: Every 15 min, n8n auto-matches new PNGs (`NN_Brand_Name.png`), marks them **`Ready`**, and updates `Design Briefs` → `Uploaded to Drive`.
- **09:00–19:00 WAT (`WF1` + `WF2`)**: Sends up to **30 bespoke flyers/day** (with live WAHA chat-history anti-double-send guard + PNG→JPEG conversion) and hourly **+48h / +96h follow-ups** (starting with your 22 Warm Dec 5 leads!).
- **24/7 (`WF3`)**: Answers replies in your voice, sends Rate Card & Portfolio samples, closes packages, protects personal chats on `09169768208`, pauses for 24h whenever you reply manually, and alerts you on hot buyers.
- **19:00 WAT (`WF4`)**: Sends your evening KPI digest + warns you if Ready custom designs drop below `15`.

---

## 4. Scaling Past 30/Day (Horizontal Multi-SIM Scaling)
To scale safely to **60–90+ bespoke outreaches/day** without risking your main number (`09169768208`):
1. Start a new session (`session_2`) in WAHA (`https://waha.balos.tech/dashboard`) using a warmed secondary SIM.
2. Add 1 row in Supabase **`design_waha_sessions`**:
   ```sql
   INSERT INTO public.design_waha_sessions (session_name, phone_e164, daily_limit, followup_limit_today, min_gap_seconds, is_active)
   VALUES ('session_2', '234XXXXXXXXXX', 15, 15, 720, TRUE);
   ```
3. `WF1` automatically load-balances across all active sessions in `design_waha_sessions` with zero workflow edits!
