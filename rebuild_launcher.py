#!/usr/bin/env python3
"""
Rebuild Live Phone 1-Tap WhatsApp Launcher (index.html + Contacts VCF)
======================================================================
Merges newly verified clean posters from ./posters/ with existing embedded
posters already inside index.html, updates leads_24.json, regenerates
index.html and sprint_12_clean_contacts.vcf, and keeps flagged leads excluded.

Usage:
  # After dropping verified Batch 4 PNGs (19..24) into ./posters/:
  python rebuild_launcher.py --approve 19,20,21,22,23,24

  # After fixing flagged Batch 3 posters (13..17) into ./posters/:
  python rebuild_launcher.py --approve 13,14,15,16,17

  # Flag a lead with a defect reason (removes its embedded poster):
  python rebuild_launcher.py --flag 19 "Wrong phone digit"

  # Then push live to GitHub Pages:
  git add index.html leads_24.json sprint_12_clean_contacts.vcf
  git commit -m "Update live Phone 1-Tap WhatsApp Launcher"
  git push
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import re
import sys
from pathlib import Path

from PIL import Image

BASE_DIR = Path(__file__).resolve().parent
INDEX_HTML = BASE_DIR / "index.html"
LEADS_JSON = BASE_DIR / "leads_24.json"
VCF_FILE = BASE_DIR / "sprint_12_clean_contacts.vcf"
POSTERS_DIR = BASE_DIR / "posters"
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".jfif", ".webp"}


def find_poster_file(lead: dict, posters_dir: Path) -> Path | None:
    if not posters_dir.exists():
        return None
    files = sorted(
        p for p in posters_dir.iterdir()
        if p.is_file() and p.suffix.lower() in IMAGE_EXTS
        and "_copy" not in p.stem.lower()
        and "_alt" not in p.stem.lower()
    )
    num = int(lead["num"])
    for f in files:
        if re.match(rf"^#?0*{num}(?:\D|$)", f.stem.strip(), re.IGNORECASE):
            return f
    kws = [k.lower() for k in lead.get("keywords", []) if len(k) >= 3]
    for f in files:
        # Never keyword-match a poster explicitly prefixed with another lead number
        if re.match(r"^#?\d+(?:\D|$)", f.stem.strip()):
            continue
        if any(k in f.stem.lower() for k in kws):
            return f
    return None


def encode_hd_jpeg(img_path: Path, max_w: int = 960, max_h: int = 1200, quality: int = 85) -> dict:
    im = Image.open(img_path).convert("RGB")
    im.thumbnail((max_w, max_h), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=quality, optimize=True)
    raw = buf.getvalue()
    out_name = img_path.stem + ".jpg"
    return {
        "name": out_name,
        "dataUrl": "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii"),
    }


def extract_json_script(html: str, script_id: str) -> tuple[dict | list | str, re.Match]:
    pat = re.compile(
        rf'(<script id="{re.escape(script_id)}" type="application/json">)(.*?)(</script>)',
        re.S,
    )
    m = pat.search(html)
    if not m:
        sys.exit(f"[ERROR] Could not find <script id=\"{script_id}\"> inside {INDEX_HTML}")
    return json.loads(m.group(2)), m


def replace_json_script(html: str, script_id: str, payload: object) -> str:
    pat = re.compile(
        rf'(<script id="{re.escape(script_id)}" type="application/json">)(.*?)(</script>)',
        re.S,
    )
    serialized = json.dumps(payload, ensure_ascii=False)
    new_html, count = pat.subn(lambda m: m.group(1) + serialized + m.group(3), html, count=1)
    if count != 1:
        sys.exit(f"[ERROR] Failed replacing <script id=\"{script_id}\">")
    return new_html


def build_vcf(leads: list[dict]) -> tuple[str, int]:
    blocks = []
    for l in leads:
        if l.get("status") == "ready" and l.get("is_direct") and not l.get("flagged"):
            n = f"{int(l['num']):02d}"
            fn = f"{n} {l['name']}"
            tel = f"+{l['phone_e164']}"
            blocks.append(
                "BEGIN:VCARD\n"
                "VERSION:3.0\n"
                f"N:;{fn};;;\n"
                f"FN:{fn}\n"
                f"ORG:{l['name']}\n"
                f"TEL;TYPE=CELL,VOICE:{tel}\n"
                f"NOTE:IG {l['handle']} | Poster: {l.get('poster_file', '')}\n"
                "END:VCARD\n"
            )
    return "".join(blocks), len(blocks)


def format_num_ranges(nums: list[int]) -> str:
    if not nums:
        return ""
    s = sorted(set(nums))
    parts: list[str] = []
    start = prev = s[0]
    for n in s[1:] + [None]:
        if n is not None and n == prev + 1:
            prev = n
        else:
            parts.append(f"#{start:02d}" if start == prev else f"#{start:02d}–#{prev:02d}")
            if n is not None:
                start = prev = n
    return " &amp; ".join(parts)


def main() -> None:
    parser = argparse.ArgumentParser(description="Rebuild index.html & VCF with newly verified clean posters.")
    parser.add_argument("--approve", type=str, default="", help="Comma-separated lead numbers that passed visual QC (e.g. 19,20,21)")
    parser.add_argument("--flag", nargs=2, metavar=("NUM", "REASON"), action="append", default=[], help="Flag a lead as defective")
    parser.add_argument("--posters-dir", type=Path, default=POSTERS_DIR, help="Directory with newly rendered PNG posters")
    args = parser.parse_args()

    if not INDEX_HTML.exists() or not LEADS_JSON.exists():
        sys.exit("[ERROR] Run this script inside the sprint-whatsapp-launcher repo root.")

    html = INDEX_HTML.read_text(encoding="utf-8")
    leads = json.loads(LEADS_JSON.read_text(encoding="utf-8"))
    embedded, _ = extract_json_script(html, "embeddedPosters")
    assert isinstance(embedded, dict)

    approved_set = {int(x.strip()) for x in args.approve.split(",") if x.strip()}
    flag_map = {int(num): reason for num, reason in args.flag}

    updated_posters = 0
    for lead in leads:
        num = int(lead["num"])
        key = str(num)

        if num in flag_map:
            lead["status"] = "flagged"
            lead["flagged"] = True
            lead["flag_reason"] = flag_map[num]
            embedded.pop(key, None)
            print(f"  [FLAGGED]  #{num:02d} {lead['name']} -> {flag_map[num]}")
            continue

        if num in approved_set:
            lead["status"] = "ready"
            lead["flagged"] = False
            lead["flag_reason"] = ""

        # Skip embedding flagged leads
        if lead.get("flagged"):
            embedded.pop(key, None)
            continue

        poster_path = find_poster_file(lead, args.posters_dir)
        if poster_path is not None:
            embedded[key] = encode_hd_jpeg(poster_path)
            lead["poster_file"] = poster_path.name
            if lead.get("status") == "pending":
                lead["status"] = "ready"
            updated_posters += 1
            print(f"  [EMBEDDED] #{num:02d} {lead['name']:30s} <- {poster_path.name}")

    # Rebuild contacts VCF for all ready direct-WA brands
    vcf_text, vcf_count = build_vcf(leads)
    VCF_FILE.write_text(vcf_text, encoding="utf-8")

    # Save updated leads_24.json
    LEADS_JSON.write_text(json.dumps(leads, indent=2, ensure_ascii=False), encoding="utf-8")

    # Inject updated JSON payloads into index.html
    ready_leads = [l for l in leads if l.get("status") == "ready"]
    ready_count = len(ready_leads)
    flagged_count = sum(1 for l in leads if l.get("flagged"))
    max_num = max((int(l["num"]) for l in leads), default=0)
    range_html = format_num_ranges([int(l["num"]) for l in ready_leads])
    html = replace_json_script(html, "appData", leads)
    html = replace_json_script(html, "embeddedPosters", embedded)
    html = replace_json_script(html, "vcfData", vcf_text)

    # Refresh header, title, badge, and footer counts cleanly
    html = re.sub(
        r"<title>Phone 1-Tap WhatsApp Launcher — \d+ Clean Posters Pre-Loaded</title>",
        f"<title>Phone 1-Tap WhatsApp Launcher — {len(embedded)} Clean Posters Pre-Loaded</title>",
        html,
    )
    html = re.sub(r"✅ \d+ HD Posters Pre-Loaded", f"✅ {len(embedded)} HD Posters Pre-Loaded", html)
    html = re.sub(r"🚩 \d+ Flagged Excluded", f"🚩 {flagged_count} Flagged Excluded", html)
    html = re.sub(r"📇 1-Tap Save \d+ Contacts \(\.vcf\)", f"📇 1-Tap Save {vcf_count} Contacts (.vcf)", html)
    html = re.sub(r'(<span id="hdrReadyCount">)\d+(</span>)', lambda m: m.group(1) + str(ready_count) + m.group(2), html)
    html = re.sub(r'(<span id="hdrRangeText">).*?(</span>)', lambda m: m.group(1) + range_html + m.group(2), html)
    html = re.sub(r'(<code id="hdrMaxCode"[^>]*>)\d+(</code>)', lambda m: m.group(1) + f"{max_num:02d}" + m.group(2), html)
    html = re.sub(r"0 / \d+ Clean Ready Sent", f"0 / {ready_count} Clean Ready Sent", html)
    html = re.sub(r'(<span id="footerVcfCount">)\d+(</span>)', lambda m: m.group(1) + str(vcf_count) + m.group(2), html)
    html = re.sub(r'(<code id="footerMaxNum">)\d+(</code>)', lambda m: m.group(1) + f"{max_num:02d}" + m.group(2), html)

    INDEX_HTML.write_text(html, encoding="utf-8")
    print(
        f"\n[DONE] Rebuilt index.html ({len(html)/1024/1024:.2f} MB) with {len(embedded)} clean HD posters, "
        f"{ready_count} ready leads, {flagged_count} flagged holds, and {vcf_count} VCF contacts!"
    )
    if updated_posters:
        print("Next: git add index.html leads_24.json sprint_12_clean_contacts.vcf && git commit -m 'Update launcher' && git push")


if __name__ == "__main__":
    main()
