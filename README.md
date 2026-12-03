# Phone 1-Tap WhatsApp Outreach Launcher & PC Sender Kit

Live Phone App (HTTPS — unlocks native **Image + Message Together** sharing on Android Chrome & iPhone Safari):
- **Live Launcher:** https://mrtee-xs.github.io/sprint-whatsapp-launcher/
- **1-Tap 12 Brand Contacts (`.vcf`):** https://mrtee-xs.github.io/sprint-whatsapp-launcher/sprint_12_clean_contacts.vcf

## What's Inside
- `index.html` — Self-contained **Phone 1-Tap WhatsApp Launcher** with all **13 visually verified clean HD posters (`#01–#12`, `#18`)** pre-embedded inside. The **5 flagged defective `.jpg` posters (`#13–#17`)** are excluded and quarantined in the red **Flagged** tab.
- `sprint_12_clean_contacts.vcf` — 1-tap contact card importing all 12 clean direct-WhatsApp numbers (`01 Ubana Grill House` → `12 Grills by Kejii`).
- `send_whatsapp_batch.py` + `leads_24.json` + `requirements.txt` — Automated PC Playwright WhatsApp Web sender with anti-ban randomized delays (`35–65s`), duplicate protection (`sent_log.json`), and automatic skip guard for flagged leads.

## Fastest Phone Workflow (Image + Message Together)
1. Tap **`📇 1-Tap Save 12 Contacts (.vcf)`** at the top of the live page once to save `01`–`12` into your phone contacts.
2. On each brand card in **`✅ Ready Now (13)`**, tap **`📱 1-Tap Share Poster + Message Together`** → tap **WhatsApp** → type `01` (`02`, `03`...) → tap **Send**.
3. Both the HD poster and personalized message send together in **one single WhatsApp bubble** — zero gallery hunting, zero copy-pasting.

## PC Automated Sender (Optional)
```bash
pip install -r requirements.txt
playwright install chromium
python send_whatsapp_batch.py --dry-run
python send_whatsapp_batch.py --batch 4 --review
```
