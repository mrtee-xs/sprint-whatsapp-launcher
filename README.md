# Phone 1-Tap WhatsApp Outreach Launcher & Laptop 1-Click Auto-Sender

Send **Poster + Personalized Message TOGETHER with zero manual downloads**:
- **Laptop 1-Click Auto-Sender (`--ui`):** Launches locally and automatically attaches each poster + types its personalized message + clicks Send in WhatsApp Web.
- **Live Phone App (HTTPS — unlocks native Image + Message Together sharing on Android Chrome & iPhone Safari):**
  - **Live Launcher:** https://mrtee-xs.github.io/sprint-whatsapp-launcher/
  - **1-Tap 24 Brand Contacts (`.vcf`):** https://mrtee-xs.github.io/sprint-whatsapp-launcher/sprint_12_clean_contacts.vcf

## What's Inside
- `index.html` — Self-contained **1-Tap WhatsApp Launcher** with all **30 visually verified clean HD posters (`#01–#12`, `#18–#35`)** baked inside. The **5 flagged defective `.jpg` posters (`#13–#17`)** are excluded and quarantined in the red **Flagged** tab.
- `sprint_12_clean_contacts.vcf` — 1-tap contact card importing all **24 clean direct-WhatsApp numbers** (`01 Ubana Grill House` → `35 Just Peppersoup Kitchen`).
- `send_whatsapp_batch.py` — Laptop **1-Click Auto-Sender (`--ui`)** & Playwright WhatsApp Web batch sender that **automatically extracts baked-in HD posters from `index.html`** if `./posters/` is empty (zero manual downloading), skips flagged leads `#13–#17`, and keeps safe randomized delays (`35–65s`) with duplicate protection (`sent_log.json`).

## Laptop Workflow — True 1-Click Auto-Send Together (Zero Manual Downloads)
```bash
git pull
pip install -r requirements.txt
playwright install chromium
python send_whatsapp_batch.py --ui
```
Open `http://127.0.0.1:8765/` (opens automatically), click **`🔗 Open WhatsApp Web`** once to scan the QR code, then click **`🚀 1-Click Send Poster + Message Together`** on any brand card or **`🚀 Auto-Send All Unsent`**!

*(CLI mode also works without manual downloads: `python send_whatsapp_batch.py --dry-run`, `python send_whatsapp_batch.py --batch 6`, `python send_whatsapp_batch.py --all`)*

## Phone Workflow — 1-Tap Image + Message Together (HTTPS Only)
1. Open **https://mrtee-xs.github.io/sprint-whatsapp-launcher/** in **Android Chrome** or **iPhone Safari** (HTTPS is required — do not use a downloaded `file://` copy for mobile Share).
2. Tap **`📇 1-Tap Save 24 Contacts (.vcf)`** at the top once to import `01`–`35` into your phone contacts.
3. On each brand card in **`✅ Ready Now (30)`**, tap **`📱 1-Tap Send Poster + Message Together`** → tap **WhatsApp** → type `01` (`02`, `03`...) → tap **Send**. Both the poster and personalized message go together in **one bubble** — zero manual saving.
