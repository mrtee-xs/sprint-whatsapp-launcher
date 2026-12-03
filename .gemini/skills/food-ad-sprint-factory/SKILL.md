---
name: food-ad-sprint-factory
description: End-to-end luxury Nigerian food & catering spec-ad production factory using Google Flow, strict 1-to-1 structural preservation prompts, mandatory full-resolution visual QC, Google Drive/Docs sync, and live GitHub Pages Phone 1-Tap WhatsApp Launcher rebuilds. Use when generating, inspecting, fixing, or batching food brand promo posters for the 15-Day ₦500k Graphics Sprint.
---
# Food Ad Sprint Factory (Google Flow + Visual QC + Phone 1-Tap Launcher)

Run the complete spec-ad production loop for Nigerian food, grill, catering, and bakery brands: **Research Brand → Write Strict 1-to-1 Google Flow Prompt → Generate High-Res PNG → Visually QC Every Word & Digit → Upload Verified Winners to Drive → Rebuild & Push Live Phone 1-Tap WhatsApp Launcher**.

## 1. Core Resource Map (Single Source of Truth)

- **CRM Spreadsheet (Read-Only unless user asks to edit):**
  - Title: *15-Day ₦500k Graphics Sprint — CRM & Scorecard*
  - Sheet ID: `10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs`
  - Tab: `'Prospect & Pipeline CRM'!A1:Z100`
- **Master Google Doc (Single Document Rule — ALWAYS add new batches as new tabs, NEVER create duplicate docs):**
  - Doc ID: `1xgAVAr5eMH_xZ36fVWsd1-F-r_2ql85VmMlst6RxVJw`
  - Tab 1 (`t.0`): `Batch 1 (Leads 1–6)`
  - Tab 2 (`t.jsxf0me1ns1u`): `Batch 2 (Leads 7–12)`
  - Tab 3 (`t.sqv2mp8o2tcn`): `Batch 3 (Leads 13–18)`
  - Tab 4 (`t.e7l5gckwv3ls`): `Batch 4 (Leads 19–24)`
  - Tab 5 (`t.bw2j2pfegv9p`): `WhatsApp Launchpad (Phone Ready)`
- **Google Drive Folders:**
  - Finished Designs (`designs/`): `1Jg94P0awH7FH-cpzBY9HyxQB4YNjxjWC`
  - Reference Library (`designs/ref/`): `1BCCfusmdYJJIZgbYLZO2fQtRUj6lzX6f`
- **GitHub Repo & Live HTTPS Phone Launcher:**
  - Repo: `https://github.com/mrtee-xs/sprint-whatsapp-launcher`
  - Live Phone URL: `https://mrtee-xs.github.io/sprint-whatsapp-launcher/`

---

## 2. Non-Negotiable Google Flow Prompt Architecture (Strict 1-to-1 Lock)

Every prompt MUST obey the proven Batch 1–3 formula that consistently produces billboard-grade renders with zero layout drift:

1. **Strict Structural Preservation Opening (ZERO Repositioning):**
   - Always begin: *"Redesign this uploaded vertical 4:5 [category] advertisement while strictly preserving its exact structural layout, camera angle, lighting direction, and visual rhythm—[list exact reference zones]—transforming it into a [luxury mood] campaign poster for \"[Brand Name]\" in [City]."*
   - **NEVER rearrange positions, invent extra multi-person scenes, or fight the reference layout.** Only perform crisp 1-to-1 replacements inside the exact existing zones.
   - Prefer **clean single-hero / single-dish / single-hand** references over crowded multi-person group references.
2. **Exact Hex Color Palette & 100% Global 35mm Film Grain:**
   - Specify exact matte studio hex codes and natural light direction/shadows.
   - Always enforce: *"Apply clearly visible, fine-to-medium monochromatic 35mm Kodak Portra 400 film grain evenly across the entire poster—backdrop, typography, packaging/glass, and food photography so every layer belongs to one physical photograph."*
   - Strip cheap cartoon splashes, floating motion-blurred vegetable clipart, or tacky stickers from references.
3. **Pure Brand Alignment & Verified Facts Only:**
   - Match the hero dish strictly to the brand's actual niche (e.g., **100% pure charcoal grills only** for pure grill brands like Papa's Grill — never sneak small chops onto a pure grill brand!).
   - **NEVER invent or guess a phone number.** Search the web/IG/business pages (without `site:instagram.com`) to uncover real Nigerian WhatsApp numbers, physical locations, founders' names, and real menu items.
   - For short-link / Linktree / IG-button brands with no public 11-digit number, print their verified `@handle` or `linktr.ee/...` on the poster and use the reply-trigger outreach hook: *"Want me to drop your direct phone number onto this exact poster for free?"*
4. **Christmas / Seasonal Copy Discipline:**
   - When the user asks for Christmas focus, apply crisp Christmas copy (e.g. `"Merry XMAS"`, `"Christmas Just Got Smokier"`, `"Christmas Flavour. Served Heavy."`) and subtle 1-to-1 festive palette/garnish/cuff refinements **strictly inside the reference's existing slots** (keep word counts 1-to-1 with the reference!).
5. **Strict Zero-Bleed Exclusions Section (Always Last):**
   - Explicitly ban **every single leftover brand name, tagline, old phone number, city/address, logo icon, and original food item** visible in the reference, plus `"no garbled letters or warped phone digits; no watermarks"`.

---

## 3. Local Laptop Execution Loop (Google Flow + Mandatory Visual QC)

> **Security & Auth Rule:** Never attempt to bypass Google login screens, 2FA, or CAPTCHAs. The user signs into Google Flow once manually in their browser; the local agent operates inside that authorized session and pauses for the user if any login or verification gate appears.

For every brand in a batch:
1. **Locate Reference:** Pull the exact reference filename from `designs/ref/` (`1BCCfusmdYJJIZgbYLZO2fQtRUj6lzX6f`).
2. **Generate in Google Flow:**
   - Upload the reference image, paste the exact verbatim prompt from `prompts/batch_N_google_flow_prompts.md`, set vertical `4:5` aspect ratio, and generate.
   - **ALWAYS download as high-res `.png`** (never low-res `.jpg` — `.jpg` renders caused all 5 text-defect failures in Batch 3!).
   - Name cleanly using lead number + brand: `NN_Brand_Name.png` (e.g., `19_Papas_Grill.png`).
3. **Mandatory Full-Resolution Visual QC (Inspect Every Render Before Accepting!):**
   - Open the downloaded PNG with `view_file` and inspect **every character**:
     - [ ] Every single digit of the Nigerian phone number matches `leads_24.json` **100% verbatim** (no truncated/swapped digits!).
     - [ ] Brand name and `@handle` are spelled **100% accurately** (zero dropped letters or warped underscores).
     - [ ] Headline, sub-headline, CTA button, and small caption text have **zero typos or AI gibberish** (e.g., catch glitches like `"unforgettable church"`, `"CHARCOA"`, `"I lot"`, `"LAGGS"`).
     - [ ] Hero food strictly matches the brand's actual offering and looks naturally appetizing (real grill char, zero plastic CGI shine, zero reference food bleed).
     - [ ] Zero leftover reference text, logos, or foreign phone numbers.
   - **If ANY check fails:** Do NOT add it to the ready send queue. Re-roll in Google Flow (up to 3 attempts), tightening the prompt if a specific line keeps blurring. If still defective, mark `"status": "flagged", "flagged": true, "flag_reason": "..."` in `leads_24.json`.
4. **Publish Verified Winners (Zero Broken Posters Ever Shipped):**
   - Save passing PNGs into `./posters/` inside the `sprint-whatsapp-launcher` repo AND upload to Google Drive `designs/` (`1Jg94P0awH7FH-cpzBY9HyxQB4YNjxjWC`).
   - Run:
     ```bash
     python rebuild_launcher.py --approve 19,20,21,22,23,24
     git add index.html leads_24.json sprint_12_clean_contacts.vcf
     git commit -m "Add verified clean posters for Batch 4"
     git push
     ```
   - Within ~30 seconds, `https://mrtee-xs.github.io/sprint-whatsapp-launcher/` updates live on HTTPS with the newly verified HD posters baked in and ready for 1-tap phone WhatsApp sharing!

---

## 4. Pipeline State Handoff

- **Verified Clean & Live (13 posters baked into `index.html`):** `#01–#12` and `#18`.
- **Flagged — Re-Roll as High-Res PNG (5 leads):**
  - `#13 Popspice Grill` (truncated phone `091 210 19` + blurred handle)
  - `#14 Adedot Small Chops` (garbled sub-headline + `@adedotsmallcops`)
  - `#15 Fola Chops` (`"unforgettable church"` typo + `"LAGGS"`)
  - `#16 Premium Grill` (`"CHARCOA"` + unreadable bottom bar)
  - `#17 Lagos Grillz Hut Spot` (garbled sub-headline + handle)
- **Batch 4 Prompts Ready to Render (`prompts/batch_4_google_flow_prompts.md`):** `#19 Papa's Grill`, `#20 Downtown Grill NG`, `#21 Zeelicious Cakes`, `#22 Willy Shawarma & Grills`, `#23 CHAR'D Grill`, `#24 Dimples Kitchen`.
- **Remaining 18 CRM Leads (`prompts/remaining_18_leads.json` — Batches 5–7):** Red Coal Grillz, Cakes Zones (Jimoh Adedoyin), Tiwa's Kitchen Events (Toke Tiwa), GrubSpot NG (Odedina — Surulere), Cocktailville & Chops, 5 Fingers Chops, Undisputed Eventz, Toriah Cocktails, Hotter Plate Chops, Tasty Chops by MJB, OKG Foods & Chops, Pepper Roni Smallchops, Bussin Grills, Lawbizz Chops, Jollof & Grills, Lagos Grill Events Ltd, Onijekuje Chopify, Lagos Grill & Lounge.
