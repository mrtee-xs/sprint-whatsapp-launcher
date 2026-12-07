#!/usr/bin/env python3
"""
Create & Populate the 3 Live Automation Tabs in Google Sheets
=============================================================
Spreadsheet: 15-Day ₦500k Graphics Sprint — CRM & Scorecard
ID: 10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs

Adds (idempotently, preserving all 4 existing tabs untouched):
  1. Autonomous Outreach Queue  (all 66 existing brands + Drive IDs + 29-sent CRM protection)
  2. Design Briefs (Flyer Factory) (existing Needs Design brands + ready for WF0B)
  3. Bot Config (live control panel editable from phone/Gemini)
"""

from __future__ import annotations

import json
import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

SHEET_ID = "10O7jmPjgbZur0f98YQibM2brnZxB0ncgjz0KvHRigMs"
DESIGNS_FOLDER_ID = "1Jg94P0awH7FH-cpzBY9HyxQB4YNjxjWC"
LEADS_JSON = Path("/home/antigravity/mrtee-xs/sprint-whatsapp-launcher/leads_24.json")


def run_json(cmd: list[str]):
    out = subprocess.check_output(cmd, text=True)
    return json.loads(out)


def norm_name(s: str) -> str:
    s = re.sub(r"\([^)]*\)", "", str(s or "")).lower()
    s = re.sub(r"[^a-z0-9]+", "", s)
    return s


def extract_ng_phone_e164(raw: str) -> tuple[str, str]:
    """Return (e164, display) for the first valid Nigerian mobile number found, else ('', '')."""
    s = str(raw or "")
    # Skip truncated numbers ending in ...
    if "..." in s and not re.search(r"(?:\+?234|0)[789]\d{9}", re.sub(r"[\s\-()]+", "", s)):
        return "", ""
    cleaned = re.sub(r"[\s\-()]+", "", s)
    m = re.search(r"(?:\+?234|0)([789][01]\d{8})", cleaned)
    if not m:
        return "", ""
    local10 = m.group(1)
    e164 = "234" + local10
    disp = f"0{local10[:3]} {local10[3:6]} {local10[6:]}"
    return e164, disp


def build_flash_opener(brand: str, owner: str, niche: str, orig_msg: str) -> str:
    """Create a crisp 2-3 line value-first Day-1 message with the ₦3,000 December Flash hook (zero URLs!)."""
    greet = f"Hi {owner}" if owner and owner != "—" else f"Hi {brand}"
    # Preserve dish specificity if we already wrote one in leads_24.json
    dish_hint = ""
    if orig_msg:
        m = re.search(r"for your ([^—.\n]+)", orig_msg, re.I)
        if m:
            dish_hint = m.group(1).strip()
    if dish_hint:
        line1 = f"{greet}, I designed this free December promo flyer for your {dish_hint} — feel free to post it at zero cost."
    else:
        niche_short = (niche or "brand").split("&")[0].strip()
        line1 = f"{greet}, I put together a free December promo flyer for {brand}'s {niche_short} promos — feel free to post it at zero cost."
    line2 = (
        "If you love this style and need more for your December sales, I'm running a December Flash Promo right now "
        "at ₦3,000/flyer (or 4 flyers for ₦10k / 7 for ₦18k, 24–48h delivery). Want me to drop my full promo rate card?"
    )
    return f"{line1}\n\n{line2}"


def main() -> None:
    # 1. Read existing Sheet tabs + Master Directory + Pipeline CRM + Drive designs/
    sheets = run_json(["gsheets", "readonly", "list-sheets", SHEET_ID, "--json"])
    sheet_map = {s["title"]: s["id"] for s in sheets}

    master_rows = run_json([
        "gsheets", "readonly", "read", SHEET_ID, "'All Brands Master Directory'!A1:J100", "--json"
    ])
    crm_rows = run_json([
        "gsheets", "readonly", "read", SHEET_ID, "'Prospect & Pipeline CRM'!A4:W100", "--json"
    ])
    drive_files = run_json([
        "gdrive", "readonly", "ls", DESIGNS_FOLDER_ID, "--max", "150", "--json"
    ])
    leads_local = json.loads(LEADS_JSON.read_text(encoding="utf-8"))
    leads_by_num = {int(l["num"]): l for l in leads_local}

    # Index Drive designs/ files (exclude _copy, _alt, html, vcf)
    drive_by_num: dict[int, dict] = {}
    drive_by_norm: dict[str, dict] = {}
    for f in drive_files:
        name = f.get("name", "")
        mime = f.get("mimeType", "")
        if not mime.startswith("image/"):
            continue
        low = name.lower()
        if "_copy" in low or "_alt" in low:
            continue
        m = re.match(r"^0*(\d+)[\s_\-]", name)
        if m:
            num = int(m.group(1))
            # Prefer PNG over JPG if both exist
            prev = drive_by_num.get(num)
            if prev is None or (name.lower().endswith(".png") and not prev["name"].lower().endswith(".png")):
                drive_by_num[num] = f
        drive_by_norm[norm_name(Path(name).stem)] = f

    # Index CRM by normalized brand name & handle
    crm_by_norm: dict[str, list[str]] = {}
    crm_by_handle: dict[str, list[str]] = {}
    for r in crm_rows[1:]:
        if not r or not str(r[0]).strip():
            continue
        crm_by_norm[norm_name(r[0])] = r
        h = (r[2] if len(r) > 2 else "").strip().lower()
        if h:
            crm_by_handle[h] = r

    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    followup_due_iso = (datetime.now(timezone.utc) + timedelta(hours=1)).strftime("%Y-%m-%d %H:%M UTC")

    # 2. Build Autonomous Outreach Queue rows & Design Briefs rows
    queue_header = [
        "Lead #", "Brand Name", "Owner Name", "IG Handle", "Niche",
        "Phone (E164)", "WA Chat ID", "WA LID", "WA Active / Business",
        "Drive File ID", "Design Filename", "Outreach Status", "Heat",
        "Lead Score (/10)", "Custom Opener", "Assigned Session",
        "First Sent At", "Last Outbound At", "Last Inbound At",
        "Follow-Up Count", "Next Follow-Up At", "Human Takeover Until", "Notes"
    ]
    queue_rows: list[list[str]] = [queue_header]

    briefs_header = [
        "Lead #", "Brand Name", "Category / Niche", "WhatsApp Number (Display)",
        "WA Business Profile & Bio", "Instagram / Website", "Lagos Address / Area",
        "Signature Dishes / Products & Offers", "Rating & Reviews",
        "Suggested Flyer Headline", "Suggested Sub-Copy & CTA",
        "Recommended Palette & Visual Mood", "Google Maps / Photo Link",
        "Design Status", "Source API"
    ]
    briefs_rows: list[list[str]] = [briefs_header]

    stats = {}
    for r in master_rows[1:]:
        if not r or not str(r[0]).strip():
            continue
        try:
            num = int(str(r[0]).strip())
        except ValueError:
            continue
        brand = r[1].strip() if len(r) > 1 else ""
        owner = (r[2].strip() if len(r) > 2 else "")
        if owner == "—":
            owner = ""
        handle = r[3].strip() if len(r) > 3 else ""
        niche = r[4].strip() if len(r) > 4 else ""
        master_status = r[6].strip() if len(r) > 6 else ""
        raw_contact = r[7].strip() if len(r) > 7 else ""
        location = r[8].strip() if len(r) > 8 else ""
        summary = r[9].strip() if len(r) > 9 else ""

        local = leads_by_num.get(num, {})
        crm = crm_by_handle.get(handle.lower()) or crm_by_norm.get(norm_name(brand))

        # Phone resolution (prefer leads_24 -> Master -> CRM)
        phone_e164 = ""
        phone_disp = ""
        if local.get("is_direct") and local.get("phone_e164"):
            phone_e164 = str(local["phone_e164"]).strip()
            phone_disp = str(local.get("phone_display", "")).strip()
        if not phone_e164:
            phone_e164, phone_disp = extract_ng_phone_e164(raw_contact)
        if not phone_e164 and crm and len(crm) > 22:
            phone_e164, phone_disp = extract_ng_phone_e164(crm[22])

        wa_chat_id = f"{phone_e164}@c.us" if phone_e164 else ""

        # Drive design matching
        df = drive_by_num.get(num)
        if not df:
            # Handle AG_Chops_and_Grills.png (#31) or name-based matches
            nb = norm_name(brand)
            for k, cand in drive_by_norm.items():
                if nb and (nb in k or k in nb):
                    df = cand
                    break
        drive_id = df["id"] if df else ""
        drive_name = df["name"] if df else ""

        # CRM status cross-check (protect all 29 sent & 7 replied leads!)
        crm_score = (crm[10].strip() if crm and len(crm) > 10 else "10") or "10"
        crm_cdate = (crm[12].strip() if crm and len(crm) > 12 else "")
        crm_resp = (crm[13].strip().lower() if crm and len(crm) > 13 else "")
        crm_samp = (crm[14].strip().lower() if crm and len(crm) > 14 else "")
        crm_heat = (crm[15].strip() if crm and len(crm) > 15 else "Cold") or "Cold"

        is_flagged = bool(local.get("flagged")) or ("Flagged" in master_status)
        is_skip = "SKIP" in master_status.upper() or "BRAZIL" in brand.upper()

        first_sent = ""
        last_out = ""
        last_in = ""
        fup_count = "0"
        next_fup = ""
        status = ""
        heat = crm_heat

        if is_skip:
            status = "Opted Out"
            heat = "Cold"
        elif crm_resp == "yes":
            # Already replied! Never cold-send or auto-bump
            if crm_heat.lower() == "hot":
                status = "Hot"
            elif crm_heat.lower() == "warm":
                status = "Replied"
            else:
                status = "Cold — Objection"
            first_sent = crm_cdate or "2026-12-05"
            last_out = first_sent
            last_in = crm_cdate or "2026-12-05"
        elif crm_samp == "yes" or "Sample Sent" in master_status:
            # Sent on Dec 1 / Dec 5, no reply yet -> ready for Follow-Up #1!
            status = "Sent"
            heat = "Warm"
            first_sent = crm_cdate or "2026-12-05"
            last_out = first_sent
            next_fup = followup_due_iso
        elif is_flagged:
            status = "Flagged"
            heat = "Cold"
        elif not phone_e164:
            status = "Needs Phone"
            heat = "Cold"
        elif drive_id:
            status = "Ready"
            heat = "Cold"
        else:
            status = "Needs Design"
            heat = "Cold"

        stats[status] = stats.get(status, 0) + 1
        opener = build_flash_opener(brand, owner, niche, local.get("message", ""))
        note_parts = []
        if is_flagged and local.get("flag_reason"):
            note_parts.append(f"QC Hold: {local['flag_reason']}")
        if summary:
            note_parts.append(summary[:180])
        notes = " | ".join(note_parts)

        queue_rows.append([
            str(num), brand, owner, handle, niche,
            phone_e164, wa_chat_id, "", "Unchecked" if phone_e164 else "No Direct Phone",
            drive_id, drive_name, status, heat,
            crm_score, opener, "default",
            first_sent, last_out, last_in,
            fup_count, next_fup, "", notes
        ])

        # Seed Design Briefs tab for direct-WA brands that still Need Design or Flagged re-roll
        if phone_e164 and status in ("Needs Design", "Flagged"):
            briefs_rows.append([
                str(num), brand, niche, phone_disp or phone_e164,
                "Pending WAHA Profile Check", handle, location or "Lagos, Nigeria",
                summary or niche, "Curated Sprint Brand",
                f"{brand.upper()} DECEMBER SPECIAL",
                f"Order now via WhatsApp {phone_disp or phone_e164} — Fast Lagos Delivery",
                "Luxury 35mm Editorial — Match Brand Niche Palette",
                f"https://www.instagram.com/{handle.lstrip('@')}/" if handle.startswith("@") else "",
                "Needs Design" if status == "Needs Design" else "Needs PNG Re-Roll (Flagged)",
                "Existing Directory"
            ])

    # 3. Build Bot Config tab
    config_rows = [
        ["Setting Key", "Value", "Description / Notes"],
        ["automation_paused", "TRUE", "SAFETY MASTER SWITCH — Set to FALSE only after sandbox test passes!"],
        ["daily_outreach_target", "30", "Max bespoke cold flyers sent per day per session (default = 30)"],
        ["daily_followup_target", "25", "Max automated +48h/+96h follow-ups per day"],
        ["low_design_alert_threshold", "15", "Email + WA alert when Ready bespoke designs drop below this count"],
        ["active_hours_wat", "09:00-19:00", "Lagos WAT sending window (Mon–Sat)"],
        ["lead_source", "serper", "WF0B lead source: 'serper' (2,500 free no-card) or 'apify' ($5/mo free)"],
        ["waha_session", "default", "Primary WAHA session on https://waha.balos.tech"],
        ["rate_card_drive_file_id", "PASTE_YOUR_RATE_CARD_DRIVE_FILE_ID_HERE", "Google Drive File ID of your December Promo Rate Card image"],
        ["portfolio_url", "https://mrtee-xs.github.io/flyer-portfolio/", "Live flyer portfolio link shared ONLY after a prospect replies"],
        ["bank_transfer_details", "PASTE_YOUR_BANK_NAME_ACCOUNT_NUMBER_AND_NAME_HERE", "Sent by AI Closer when a hot lead confirms a package (keep private in Sheet, never in Git)"],
        ["hot_lead_notify_email", "balogunjoshuaolamiku@gmail.com", "Instant Gmail alert recipient for hot buyers, receipts, and low-design warnings"],
        ["hot_lead_notify_wa", "2349169768208@c.us", "WhatsApp self-chat ID for instant alerts"],
        ["sample_food_drive_id", "1haCu6EifUTy1Guoq1rIyzSQPr3BpK9An", "Portfolio/Food brands sample JPG sent on inbound sample request"],
        ["sample_beauty_drive_id", "1_JA1sAmcma_KuGQ1YCOaBV7faifg6Xba", "Nuban Beauty clean flyer sent on beauty/skincare sample request"],
        ["sample_sme_drive_id", "1wUJ2pDoq3pSZD8xx8rEkAA6RX-l8K2CJ", "Portfolio/SMEs sample JPG sent on retail/general SME sample request"],
        ["promo_rate_card_text", "🔥 DECEMBER FLASH PROMO:\n• Single Flyer: ₦3,000 (reg ₦7k) — 24h\n• Starter Pack (3 + 1 FREE = 4 flyers): ₦10,000 — 24–48h\n• Growth Pack (5 + 2 FREE = 7 flyers): ₦18,000 — 48h (50% deposit)\n• Campaign Pack (10 + 4 FREE = 14 flyers): ₦35,000 — 48–72h (50% deposit)\n• Menu / Price List: ₦8,000 — 24–48h\nAll include 2 free revisions & 100% digit/spelling QC.", "Canonical promo pricing text read dynamically by WF3 AI Closer"],
        ["last_sheet_sync_utc", now_iso, "Auto-updated by sync scripts & WF0A"]
    ]

    # 4. Create any missing tabs cleanly
    target_tabs = [
        ("Autonomous Outreach Queue", queue_rows, "#111827"),
        ("Design Briefs (Flyer Factory)", briefs_rows, "#1E3A8A"),
        ("Bot Config", config_rows, "#065F46"),
    ]

    for tab_name, rows_data, header_bg in target_tabs:
        if tab_name not in sheet_map:
            subprocess.check_call([
                "gsheets", "mutate", "add-sheet", SHEET_ID, "--title", tab_name
            ])
            # Refresh sheet IDs
            sheets = run_json(["gsheets", "readonly", "list-sheets", SHEET_ID, "--json"])
            sheet_map = {s["title"]: s["id"] for s in sheets}

        sid = sheet_map[tab_name]
        # Write via batch JSON (safe with commas, newlines, currency symbols)
        batch_file = Path("/tmp/sheet_batch.json")
        batch_file.write_text(json.dumps([
            {"op": "write", "range": f"'{tab_name}'!A1", "data": rows_data}
        ], ensure_ascii=False), encoding="utf-8")
        subprocess.check_call([
            "gsheets", "mutate", "batch", SHEET_ID, "-f", str(batch_file)
        ])

        # Format header row + freeze row 1
        num_cols = len(rows_data[0])
        subprocess.check_call([
            "gsheets", "mutate", "format", SHEET_ID,
            "--sheet-id", str(sid),
            "--start-row", "0", "--end-row", "1",
            "--start-col", "0", "--end-col", str(num_cols),
            "--bold", "--bg-color", header_bg, "--fg-color", "#FFFFFF", "--wrap"
        ])
        subprocess.check_call([
            "gsheets", "mutate", "freeze", SHEET_ID,
            "--sheet-id", str(sid), "--rows", "1", "--cols", "2"
        ])

    print("\n=== GOOGLE SHEET TABS CREATED & POPULATED ===")
    print("Autonomous Outreach Queue rows:", len(queue_rows) - 1)
    print("Status breakdown:", json.dumps(stats, indent=2))
    print("Design Briefs (Flyer Factory) seeded rows:", len(briefs_rows) - 1)
    print("Bot Config rows:", len(config_rows) - 1)


if __name__ == "__main__":
    main()
