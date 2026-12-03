#!/usr/bin/env python3
"""
15-Day ₦500k Graphics Sprint — Automated WhatsApp Image + Caption Sender
=========================================================================
Sends each brand's Google Flow poster + personalized message TOGETHER as one
unified WhatsApp photo-with-caption message via WhatsApp Web (Playwright).

Features:
  - Persistent WhatsApp Web session (scan QR code ONCE in ./wa_session_profile)
  - Auto-matches posters in ./posters/ by lead number (e.g. 19.png, 19_papas.jpg)
    or brand keyword (e.g. papas_grill.png, zeelicious.jpg)
  - Anti-ban safety: randomized 35–65s delays + 15 sends/run default cap
  - Duplicate protection via ./sent_log.json (never double-sends unless --resend)
  - --dry-run mode to verify poster matching before opening WhatsApp
  - --review mode to auto-attach poster + caption and wait for your Enter key

Usage Examples:
  python send_whatsapp_batch.py --dry-run
  python send_whatsapp_batch.py --batch 4
  python send_whatsapp_batch.py --leads 19,20,21,22 --review
  python send_whatsapp_batch.py --all --max-per-run 15 --min-delay 40 --max-delay 70
"""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".jfif", ".webp"}
BASE_DIR = Path(__file__).resolve().parent
LEADS_FILE = BASE_DIR / "leads_24.json"
DEFAULT_POSTERS_DIR = BASE_DIR / "posters"
SESSION_DIR = BASE_DIR / "wa_session_profile"
SENT_LOG_FILE = BASE_DIR / "sent_log.json"


def load_leads(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        sys.exit(f"[ERROR] Leads file not found: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def load_sent_log(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}


def save_sent_log(path: Path, data: dict[str, Any]) -> None:
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def find_poster_for_lead(lead: dict[str, Any], posters_dir: Path) -> Path | None:
    """Match a poster image in posters_dir by leading lead number or brand keywords."""
    if not posters_dir.exists():
        return None

    files = sorted(
        p for p in posters_dir.iterdir()
        if p.is_file() and p.suffix.lower() in IMAGE_EXTS
    )
    if not files:
        return None

    num = int(lead["num"])
    # 1) Exact leading number match: 01.png, 1_ubana.jpg, #19-papas.png, lead_20.png
    num_patterns = [
        re.compile(rf"^#?0*{num}(?:\D|$)", re.IGNORECASE),
        re.compile(rf"^(?:lead|brand|poster)[_\-\s]*0*{num}(?:\D|$)", re.IGNORECASE),
    ]
    for f in files:
        stem = f.stem.strip()
        if any(pat.search(stem) for pat in num_patterns):
            return f

    # 2) Keyword match on filename
    keywords = [k.lower() for k in lead.get("keywords", []) if len(k) >= 3]
    for f in files:
        low = f.stem.lower()
        if any(kw in low for kw in keywords):
            return f

    return None


def filter_leads(
    leads: list[dict[str, Any]],
    batch: int | None,
    lead_nums: list[int] | None,
    send_all: bool,
) -> list[dict[str, Any]]:
    if lead_nums:
        wanted = set(lead_nums)
        return [l for l in leads if int(l["num"]) in wanted]
    if batch is not None:
        return [l for l in leads if int(l["batch"]) == batch]
    if send_all:
        return leads
    return leads


def type_multiline_caption(page: Any, caption_box: Any, text: str) -> None:
    """Type caption with Shift+Enter for newlines so WhatsApp doesn't prematurely send."""
    caption_box.click()
    lines = text.splitlines()
    for idx, line in enumerate(lines):
        if line:
            page.keyboard.insert_text(line)
        if idx < len(lines) - 1:
            page.keyboard.press("Shift+Enter")


def send_single_lead(
    page: Any,
    lead: dict[str, Any],
    poster_path: Path,
    review_mode: bool = False,
) -> tuple[bool, str]:
    """Navigate to brand's chat on WhatsApp Web, attach poster + caption, and send."""
    phone = lead["phone_e164"]
    url = f"https://web.whatsapp.com/send?phone={phone}"
    page.goto(url, wait_until="domcontentloaded", timeout=60_000)

    # Wait for either the chat compose box OR an invalid-number dialog
    compose_selector = (
        'footer div[contenteditable="true"][role="textbox"], '
        'div[aria-label="Type a message"][contenteditable="true"]'
    )
    invalid_selector = 'div:has-text("Phone number shared via url is invalid")'

    deadline = time.time() + 45
    chat_ready = False
    while time.time() < deadline:
        if page.locator(invalid_selector).count() > 0:
            return False, "Invalid WhatsApp number reported by WhatsApp Web"
        if page.locator(compose_selector).count() > 0:
            chat_ready = True
            break
        time.sleep(0.5)

    if not chat_ready:
        return False, "Timed out waiting for chat to load (check WhatsApp Web login/internet)"

    time.sleep(1.2)

    # Click the Attach ('+' or paperclip) button in the chat footer
    attach_selectors = [
        'footer button[title="Attach"]',
        'footer button[aria-label="Attach"]',
        'footer span[data-icon="plus"]',
        'footer span[data-icon="plus-rounded"]',
        'footer span[data-icon="clip"]',
        'footer span[data-icon="attach-menu-plus"]',
    ]
    attached_clicked = False
    for sel in attach_selectors:
        loc = page.locator(sel).first
        if loc.count() > 0 and loc.is_visible():
            loc.click()
            attached_clicked = True
            break

    if not attached_clicked:
        return False, "Could not locate Attach (+) button in WhatsApp Web footer"

    time.sleep(0.8)

    # Locate the hidden Photos & Videos file input and inject poster directly
    file_input_selectors = [
        'input[type="file"][accept*="image"]',
        'input[type="file"][accept*="video"]',
        'input[type="file"]',
    ]
    file_input = None
    for sel in file_input_selectors:
        loc = page.locator(sel)
        if loc.count() > 0:
            file_input = loc.first
            break

    if file_input is None:
        return False, "Could not locate media file input after clicking Attach"

    file_input.set_input_files(str(poster_path.resolve()))

    # Wait for the full-screen media preview modal + caption box to appear
    caption_selectors = [
        'div[aria-label="Add a caption"][contenteditable="true"]',
        'div[aria-label="Type a message"][contenteditable="true"]',
        'div[data-testid="media-caption-input-container"] div[contenteditable="true"]',
        'div[role="textbox"][contenteditable="true"]',
    ]
    caption_box = None
    cap_deadline = time.time() + 20
    while time.time() < cap_deadline:
        for sel in caption_selectors:
            loc = page.locator(sel)
            if loc.count() > 0:
                # Pick the last visible textbox (the media overlay sits on top of footer)
                candidate = loc.last
                if candidate.is_visible():
                    caption_box = candidate
                    break
        if caption_box is not None:
            break
        time.sleep(0.4)

    if caption_box is None:
        return False, "Image preview loaded but caption input box was not found"

    time.sleep(0.6)
    type_multiline_caption(page, caption_box, lead["message"])
    time.sleep(0.6)

    if review_mode:
        ans = input(
            f"   [REVIEW] Poster '{poster_path.name}' + caption ready for #{lead['num']} {lead['name']}.\n"
            f"   Press ENTER to send (or type 's' + ENTER to skip): "
        ).strip().lower()
        if ans == "s":
            page.keyboard.press("Escape")
            return False, "Skipped by user in review mode"

    # Click the green Send button in the media overlay
    send_selectors = [
        'div[role="button"][aria-label="Send"]',
        'button[aria-label="Send"]',
        'span[data-icon="send"]',
        'span[data-icon="wds-ic-send-filled"]',
    ]
    sent_clicked = False
    for sel in send_selectors:
        loc = page.locator(sel)
        if loc.count() > 0 and loc.last.is_visible():
            loc.last.click()
            sent_clicked = True
            break

    if not sent_clicked:
        # Fallback: Enter sends from the caption box
        page.keyboard.press("Enter")

    # Wait briefly to let the image upload start/complete cleanly before navigating away
    time.sleep(4.5)
    return True, "Sent image + caption"


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Send Google Flow posters + personalized captions via WhatsApp Web."
    )
    parser.add_argument("--batch", type=int, choices=[1, 2, 3, 4], help="Filter by batch number (1-4)")
    parser.add_argument("--leads", type=str, help="Comma-separated lead numbers, e.g. 19,20,21,22")
    parser.add_argument("--all", action="store_true", help="Target all 24 leads (respects --max-per-run)")
    parser.add_argument("--posters-dir", type=Path, default=DEFAULT_POSTERS_DIR, help="Folder containing posters")
    parser.add_argument("--dry-run", action="store_true", help="Check poster matches without opening WhatsApp")
    parser.add_argument("--review", action="store_true", help="Pause after attaching each poster for manual confirmation")
    parser.add_argument("--resend", action="store_true", help="Include brands already marked sent in sent_log.json")
    parser.add_argument("--include-flagged", action="store_true", help="Include QC-flagged leads (default: skipped for safety)")
    parser.add_argument("--max-per-run", type=int, default=15, help="Safety cap per run (default: 15)")
    parser.add_argument("--min-delay", type=int, default=35, help="Minimum delay in seconds between sends (default: 35)")
    parser.add_argument("--max-delay", type=int, default=65, help="Maximum delay in seconds between sends (default: 65)")
    args = parser.parse_args()

    lead_nums = None
    if args.leads:
        lead_nums = [int(x.strip()) for x in args.leads.split(",") if x.strip()]

    leads = load_leads(LEADS_FILE)
    selected = filter_leads(leads, args.batch, lead_nums, args.all)
    sent_log = load_sent_log(SENT_LOG_FILE)

    ready_queue: list[tuple[dict[str, Any], Path]] = []
    flagged_leads: list[dict[str, Any]] = []
    manual_links: list[dict[str, Any]] = []
    missing_posters: list[dict[str, Any]] = []
    already_sent: list[dict[str, Any]] = []

    for lead in selected:
        key = str(lead["num"])
        if lead.get("flagged") and not args.include_flagged:
            flagged_leads.append(lead)
            continue
        if not lead["is_direct"]:
            manual_links.append(lead)
            continue
        if key in sent_log and sent_log[key].get("status") == "sent" and not args.resend:
            already_sent.append(lead)
            continue
        poster = find_poster_for_lead(lead, args.posters_dir)
        if poster is None:
            missing_posters.append(lead)
            continue
        ready_queue.append((lead, poster))

    print("\n================ WHATSAPP OUTREACH PREFLIGHT ================")
    print(f"Posters folder   : {args.posters_dir}")
    print(f"Ready to send    : {len(ready_queue)} (capped at {args.max_per_run}/run)")
    print(f"Flagged (HOLD)   : {len(flagged_leads)} (excluded due to poster QC issues)")
    print(f"Already sent     : {len(already_sent)}")
    print(f"Missing posters  : {len(missing_posters)}")
    print(f"Manual short/IG  : {len(manual_links)} (use the 1-Tap Launcher for these)")
    print("=============================================================\n")

    for lead, poster in ready_queue[: args.max_per_run]:
        print(f"  [READY]   #{lead['num']:02d} {lead['name']:34s} -> {lead['phone_e164']} | Poster: {poster.name}")

    if flagged_leads:
        print("\n  FLAGGED — DO NOT SEND YET (poster has text/phone issues):")
        for lead in flagged_leads:
            print(f"  [FLAGGED] #{lead['num']:02d} {lead['name']} -> {lead.get('flag_reason', 'QC defect')}")

    if missing_posters:
        print("\n  Missing posters (drop image named e.g. '19.png' into ./posters/):")
        for lead in missing_posters:
            print(f"  [MISSING] #{lead['num']:02d} {lead['name']} ({lead['handle']})")

    if manual_links:
        print("\n  Non-phone leads (short-link / Linktree / IG WA button — use HTML Cockpit):")
        for lead in manual_links:
            print(f"  [MANUAL]  #{lead['num']:02d} {lead['name']} -> {lead['wa_raw']}")

    if args.dry_run:
        print("\n[DRY RUN COMPLETE] No messages were sent.")
        return

    if not ready_queue:
        print("\n[DONE] Nothing queued to send. Add posters to ./posters/ or pass --resend.")
        return

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        sys.exit(
            "\n[ERROR] Playwright is not installed.\n"
            "Run:\n  pip install -r requirements.txt\n  playwright install chromium\n"
        )

    queue = ready_queue[: args.max_per_run]
    SESSION_DIR.mkdir(parents=True, exist_ok=True)

    print(f"\nLaunching Chromium with persistent session: {SESSION_DIR}")
    print("If this is your first run, scan the WhatsApp Web QR code in the browser window.\n")

    with sync_playwright() as p:
        context = p.chromium.launch_persistent_context(
            user_data_dir=str(SESSION_DIR),
            headless=False,
            viewport={"width": 1280, "height": 840},
        )
        page = context.pages[0] if context.pages else context.new_page()
        page.goto("https://web.whatsapp.com", wait_until="domcontentloaded", timeout=60_000)

        print("Waiting for WhatsApp Web login (scan QR code if prompted)...")
        # Wait until main chat list or search box loads
        page.wait_for_selector(
            'div[aria-label="Chat list"], div[aria-label="Search input textbox"], span[data-icon="new-chat-outline"]',
            timeout=180_000,
        )
        print("WhatsApp Web is logged in! Starting batch...\n")

        sent_count = 0
        for idx, (lead, poster) in enumerate(queue, start=1):
            print(f"[{idx}/{len(queue)}] Sending #{lead['num']:02d} {lead['name']} ({lead['phone_display']})...")
            try:
                ok, detail = send_single_lead(page, lead, poster, review_mode=args.review)
            except Exception as exc:
                ok, detail = False, f"Exception: {exc}"

            sent_log[str(lead["num"])] = {
                "name": lead["name"],
                "handle": lead["handle"],
                "phone": lead["phone_e164"],
                "poster": poster.name,
                "status": "sent" if ok else "failed",
                "detail": detail,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
            save_sent_log(SENT_LOG_FILE, sent_log)

            status_tag = "OK" if ok else "FAIL"
            print(f"   -> [{status_tag}] {detail}")
            if ok:
                sent_count += 1

            # Randomized human-like delay between sends (skip after last)
            if idx < len(queue):
                delay = random.randint(min(args.min_delay, args.max_delay), max(args.min_delay, args.max_delay))
                print(f"   Waiting {delay}s before next brand (anti-ban safety)...")
                time.sleep(delay)

        print(f"\n[FINISHED] Sent {sent_count}/{len(queue)} brands. Log saved to {SENT_LOG_FILE}")
        input("Press ENTER to close the browser window...")
        context.close()


if __name__ == "__main__":
    main()
