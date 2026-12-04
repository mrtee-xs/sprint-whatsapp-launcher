# Laptop Clone Playbook — Run the Entire Google Flow Factory Locally

This guide turns your **Antigravity Desktop agent on your laptop** into a full clone of our cloud workflow — able to use your signed-in **Google Flow** browser directly on your laptop to generate posters, visually inspect every single word & phone digit, reject/re-roll defects, upload clean PNGs to Google Drive, and update your live **Phone 1-Tap WhatsApp Launcher** automatically.

---

## 1. One-Time Laptop Setup (~3 Minutes)

1. **Clone this repository** onto your laptop:
   ```bash
   git clone https://github.com/mrtee-xs/sprint-whatsapp-launcher.git
   cd sprint-whatsapp-launcher
   pip install -r requirements.txt
   ```
2. **Open the `sprint-whatsapp-launcher` folder in Antigravity Desktop** on your laptop.
   - Your custom **`food-ad-sprint-factory`** skill is ALREADY saved to your Antigravity account *and* mirrored inside `.gemini/skills/food-ad-sprint-factory/SKILL.md` in this repo — so your laptop agent automatically inherits our exact 1-to-1 prompt formula, Drive/Doc/CRM IDs, visual QC checklist, and GitHub Pages pipeline!
   - Sign in to Google Flow once manually in your laptop's browser (`https://labs.google/fx/tools/flow`), and keep Google Drive/Docs/GitHub plugins connected in Antigravity. *(Always sign in yourself and handle any login/CAPTCHA yourself — never ask an agent to bypass logins or verification prompts.)*

---

## 1B. True 1-Click Outreach on Laptop (Poster + Message Together, Zero Downloads!)

Run this single command inside `sprint-whatsapp-launcher`:

```bash
playwright install chromium
python send_whatsapp_batch.py --ui
```

1. Your browser opens **`http://127.0.0.1:8765/`** (using all **26 clean posters baked inside `index.html`** automatically — zero Drive downloads needed!).
2. Click **`🔗 Open WhatsApp Web`** once and scan the QR code on your phone (saved in `./wa_session_profile`).
3. Click **`🚀 1-Click Send Poster + Message Together`** on any brand card — or **`🚀 Auto-Send All Unsent`** to send the entire queue automatically with safe `35–65s` delays (each brand receives **1 unified WhatsApp image + personalized caption bubble**, while flagged leads `#13–#17` remain blocked).

---

## 2. Exact Copy-Paste Prompts for Your Laptop Agent

### Prompt A — Generate, Inspect & Publish Batch 4 (`#19–#24`)
Paste this straight into Antigravity Desktop on your laptop:

```text
Use the food-ad-sprint-factory skill.

Run Batch 4 (Leads #19–#24) from prompts/batch_4_google_flow_prompts.md in my signed-in Google Flow browser:
1. Download each brand's exact reference image from Google Drive designs/ref/ (1BCCfusmdYJJIZgbYLZO2fQtRUj6lzX6f).
2. For each brand (#19 Papa's Grill through #24 Dimples Kitchen), upload its reference to Google Flow, paste the verbatim prompt, set 4:5, and download the output strictly as high-res PNG named NN_Brand_Name.png into ./posters/.
3. Visually inspect EVERY PNG at full resolution using view_file: verify every phone digit, @handle, spelling, food match (Papa's Grill = 100% pure charcoal grills only), and zero leftover reference text.
4. If any poster has ANY typo or garbled digit, re-roll it (up to 3 tries) before accepting; flag anything that still fails.
5. Upload all verified clean PNGs to Google Drive designs/ (1Jg94P0awH7FH-cpzBY9HyxQB4YNjxjWC).
6. Run `python rebuild_launcher.py --approve 19,20,21,22,23,24` (only for verified passing numbers) and push index.html, leads_24.json, and sprint_12_clean_contacts.vcf to GitHub main so https://mrtee-xs.github.io/sprint-whatsapp-launcher/ updates live for my phone.
```

### Prompt B — Fix & Re-Roll the 5 Flagged Batch 3 Posters (`#13–#17`)
```text
Use the food-ad-sprint-factory skill.

Re-roll the 5 flagged Batch 3 posters (#13 Popspice Grill, #14 Adedot Small Chops, #15 Fola Chops, #16 Premium Grill, #17 Lagos Grillz Hut Spot) using prompts/batch_3_google_flow_prompts.md in Google Flow and save them strictly as high-res PNGs (not .jpg!) into ./posters/:
- #13 must show exact phone "0916 210 1388" and crisp "@popspicegrill_"
- #14 must show crisp "@adedotsmallchops" and clean sub-copy
- #15 must say "crunch" (NOT "church"), crisp "celebrations", and "LAGOS" (NOT "LAGGS")
- #16 must show crisp "CHARCOAL" and readable bottom contact line
- #17 must show crisp sub-headline and "@lagos_guineafowlgrillhut"

Visually inspect every PNG at full resolution. Upload verified passing PNGs to Drive designs/, run `python rebuild_launcher.py --approve 13,14,15,16,17` for the ones that pass, and push to GitHub main so my live Phone Launcher updates.
```

### Prompt C — Research, Build, Generate & Publish Batch 5 (`#25–#30`)
```text
Use the food-ad-sprint-factory skill.

Take the next 6 leads (#25–#30) from prompts/remaining_18_leads.json:
1. Search the web (without site:instagram.com) to uncover verified WhatsApp numbers, founder names, locations, and real signature dishes.
2. Match each lead with an unused clean single-hero reference from Drive designs/ref/ and write strict 1-to-1 preservation prompts in the exact Batch 1–3 format (zero repositioning!).
3. Save prompts/batch_5_google_flow_prompts.md AND add Tab "Batch 5 (Leads 25–30)" to Master Google Doc 1xgAVAr5eMH_xZ36fVWsd1-F-r_2ql85VmMlst6RxVJw.
4. Generate all 6 in Google Flow as high-res PNGs, visually inspect every single word/digit, upload clean winners to Drive designs/, append them to leads_24.json, run `python rebuild_launcher.py`, and push to GitHub main.
```

---

## 3. Repository Map
- `index.html` — Live Phone & Local Bridge 1-Tap WhatsApp Launcher (hosted at https://mrtee-xs.github.io/sprint-whatsapp-launcher/)
- `sprint_12_clean_contacts.vcf` — 1-tap phone contacts import for all 20 verified clean direct-WA brands
- `rebuild_launcher.py` — 1-command script that bakes newly verified PNGs from `./posters/` into `index.html` & `.vcf`
- `send_whatsapp_batch.py` — Laptop **1-Click Visual Auto-Sender (`--ui`)** & Playwright batch sender (auto-extracts posters from `index.html`, auto-skips flagged leads)
- `leads_24.json` — Master status, verified phones, messages, IG comments & QC flags (`#01–#31`)
- `prompts/` — All Batch 1–5 + IG Ads prompt markdowns & JSONs (`#32+` for next IG Ads renders)
- `.gemini/skills/food-ad-sprint-factory/SKILL.md` — Local copy of the exact reusable Antigravity skill
