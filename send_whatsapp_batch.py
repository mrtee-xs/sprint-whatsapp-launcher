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
import base64
import json
import queue
import random
import re
import sys
import threading
import time
import webbrowser
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".jfif", ".webp"}
BASE_DIR = Path(__file__).resolve().parent
LEADS_FILE = BASE_DIR / "leads_24.json"
INDEX_HTML_FILE = BASE_DIR / "index.html"
VCF_FILE = BASE_DIR / "sprint_12_clean_contacts.vcf"
DEFAULT_POSTERS_DIR = BASE_DIR / "posters"
POSTER_CACHE_DIR = BASE_DIR / ".poster_cache"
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


def load_embedded_posters(index_html: Path = INDEX_HTML_FILE) -> dict[str, dict[str, str]]:
    """Extract baked-in HD poster payloads from index.html so no manual download is needed."""
    if not index_html.exists():
        return {}
    try:
        html = index_html.read_text(encoding="utf-8")
    except OSError:
        return {}
    match = re.search(
        r'<script id="embeddedPosters" type="application/json">(.*?)</script>',
        html,
        re.S,
    )
    if not match:
        return {}
    try:
        payload = json.loads(match.group(1))
        return payload if isinstance(payload, dict) else {}
    except json.JSONDecodeError:
        return {}


def extract_embedded_poster(
    lead_num: int,
    embedded: dict[str, dict[str, str]],
    cache_dir: Path = POSTER_CACHE_DIR,
) -> Path | None:
    """Decode and cache a baked-in poster from index.html to disk on demand."""
    entry = embedded.get(str(lead_num))
    if not isinstance(entry, dict):
        return None
    data_url = entry.get("dataUrl", "")
    if "," not in data_url:
        return None
    _, b64_data = data_url.split(",", 1)
    try:
        raw = base64.b64decode(b64_data)
    except Exception:
        return None

    raw_name = Path(str(entry.get("name") or f"{lead_num:02d}_poster.jpg")).name
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", raw_name).strip("._") or f"{lead_num:02d}_poster.jpg"
    if not re.match(rf"^0*{lead_num}(?:\D|$)", safe_name):
        safe_name = f"{lead_num:02d}_{safe_name}"

    cache_dir.mkdir(parents=True, exist_ok=True)
    out_path = cache_dir / safe_name
    if out_path.exists() and out_path.stat().st_size == len(raw):
        return out_path
    out_path.write_bytes(raw)
    return out_path


def find_poster_for_lead(lead: dict[str, Any], posters_dir: Path) -> Path | None:
    """Match a poster image in posters_dir by leading lead number or brand keywords."""
    if not posters_dir.exists():
        return None

    files = sorted(
        p for p in posters_dir.iterdir()
        if p.is_file()
        and p.suffix.lower() in IMAGE_EXTS
        and "_copy" not in p.stem.lower()
        and "_alt" not in p.stem.lower()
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

    # 2) Keyword match on filename (never match a file prefixed with another lead number)
    keywords = [k.lower() for k in lead.get("keywords", []) if len(k) >= 3]
    for f in files:
        stem = f.stem.strip()
        if re.match(r"^#?\d+(?:\D|$)", stem):
            continue
        low = stem.lower()
        if any(kw in low for kw in keywords):
            return f

    return None


def resolve_poster_for_lead(
    lead: dict[str, Any],
    posters_dir: Path,
    embedded: dict[str, dict[str, str]],
    cache_dir: Path = POSTER_CACHE_DIR,
) -> tuple[Path | None, str]:
    """Prefer full-res ./posters/ file; fall back to HD JPEG baked into index.html."""
    local = find_poster_for_lead(lead, posters_dir)
    if local is not None:
        return local, "local"
    cached = extract_embedded_poster(int(lead["num"]), embedded, cache_dir)
    if cached is not None:
        return cached, "embedded"
    return None, "missing"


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


def _find_last_visible(
    page: Any,
    selector: str,
    outside_footer: bool = False,
    min_left: float = 0.0,
) -> Any | None:
    loc = page.locator(selector)
    count = loc.count()
    for idx in range(count - 1, -1, -1):
        cand = loc.nth(idx)
        try:
            if not cand.is_visible():
                continue
            if outside_footer or min_left > 0:
                ok = cand.evaluate(
                    "(el, minLeft) => el.closest('footer') === null && el.getBoundingClientRect().left > minLeft",
                    min_left,
                )
                if not ok:
                    continue
            return cand
        except Exception:
            continue
    return None


def _wait_for_media_caption_box(page: Any, timeout: float = 25.0) -> Any | None:
    """Locate the media preview caption input box without matching chat footer or sidebar search."""
    explicit_selectors = [
        'div[aria-label="Add a caption"][contenteditable="true"]',
        'div[aria-label*="caption" i][contenteditable="true"]',
        'div[aria-placeholder*="caption" i][contenteditable="true"]',
        'div[data-testid="media-caption-input-container"] div[contenteditable="true"]',
    ]
    overlay_send_selectors = [
        'div[role="button"][aria-label="Send"]',
        'button[aria-label="Send"]',
        'button[data-testid="send"]',
        'span[data-icon="wds-ic-send-filled"]',
        'span[data-icon="send"]',
    ]

    deadline = time.time() + timeout
    while time.time() < deadline:
        for sel in explicit_selectors:
            cand = _find_last_visible(page, sel)
            if cand is not None:
                return cand

        overlay_ready = any(
            _find_last_visible(page, sel, outside_footer=True) is not None
            for sel in overlay_send_selectors
        )
        if overlay_ready:
            cand = _find_last_visible(
                page,
                'div[contenteditable="true"][role="textbox"]',
                outside_footer=True,
                min_left=280.0,
            )
            if cand is not None:
                return cand

        time.sleep(0.4)

    return None


def send_single_lead(
    page: Any,
    lead: dict[str, Any],
    poster_path: Path,
    review_mode: bool = False,
    custom_message: str | None = None,
    auto_send: bool = True,
) -> tuple[bool, str, str]:
    """Navigate to brand's chat on WhatsApp Web, attach poster + caption, and send."""
    caption_text = custom_message if custom_message is not None else lead["message"]
    phone = lead["phone_e164"]
    url = f"https://web.whatsapp.com/send?phone={phone}"
    page.goto(url, wait_until="domcontentloaded", timeout=60_000)

    # Wait for either the chat compose box OR an invalid-number dialog
    compose_selector = (
        'footer div[contenteditable="true"][role="textbox"], '
        'footer div[contenteditable="true"][data-tab="10"], '
        'div[aria-label="Type a message"][contenteditable="true"]'
    )
    invalid_selector = 'div:has-text("Phone number shared via url is invalid")'

    deadline = time.time() + 45
    chat_ready = False
    while time.time() < deadline:
        if page.locator(invalid_selector).count() > 0:
            return False, "failed", "Invalid WhatsApp number reported by WhatsApp Web"
        if page.locator(compose_selector).count() > 0:
            chat_ready = True
            break
        time.sleep(0.5)

    if not chat_ready:
        return False, "failed", "Timed out waiting for chat to load (check WhatsApp Web login/internet)"

    time.sleep(1.2)

    # Click the Attach ('+' or paperclip) button in the chat footer
    attach_selectors = [
        'footer button[title="Attach"]',
        'footer button[aria-label="Attach"]',
        'footer button[aria-label*="Attach" i]',
        'footer div[role="button"][aria-label*="Attach" i]',
        'footer span[data-icon="plus"]',
        'footer span[data-icon="plus-rounded"]',
        'footer span[data-icon="plus-large"]',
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
        return False, "failed", "Could not locate Attach (+) button in WhatsApp Web footer"

    # Poll up to 6s for Photos & Videos file input (prioritize image+video to avoid Sticker input)
    file_input_selectors = [
        'input[type="file"][accept*="image"][accept*="video"]',
        'input[type="file"][accept*="image/*"]',
        'input[type="file"][accept*="image"]',
        'input[type="file"]',
    ]
    file_input = None
    file_deadline = time.time() + 6.0
    while time.time() < file_deadline:
        for sel in file_input_selectors:
            loc = page.locator(sel)
            if loc.count() > 0:
                file_input = loc.first
                break
        if file_input is not None:
            break
        time.sleep(0.25)

    if file_input is None:
        return False, "failed", "Could not locate media file input after clicking Attach"

    file_input.set_input_files(str(poster_path.resolve()))

    # Wait for the full-screen media preview modal + caption box to appear
    caption_box = _wait_for_media_caption_box(page, timeout=25.0)
    if caption_box is None:
        return False, "failed", "Image preview loaded but caption input box was not found"

    time.sleep(0.6)
    type_multiline_caption(page, caption_box, caption_text)
    time.sleep(0.6)

    if not auto_send:
        return True, "staged", f"Staged '{poster_path.name}' + caption in WhatsApp Web — click Send in WhatsApp"

    if review_mode:
        ans = input(
            f"   [REVIEW] Poster '{poster_path.name}' + caption ready for #{lead['num']} {lead['name']}.\n"
            f"   Press ENTER to send (or type 's' + ENTER to skip): "
        ).strip().lower()
        if ans == "s":
            page.keyboard.press("Escape")
            return False, "skipped", "Skipped by user in review mode"

    # Click the green Send button in the media overlay
    send_selectors = [
        'div[role="button"][aria-label="Send"]',
        'button[aria-label="Send"]',
        'button[data-testid="send"]',
        'div[role="button"]:has(span[data-icon="wds-ic-send-filled"])',
        'div[role="button"]:has(span[data-icon="send"])',
        'span[data-icon="wds-ic-send-filled"]',
        'span[data-icon="send"]',
    ]
    sent_clicked = False
    for sel in send_selectors:
        cand = _find_last_visible(page, sel)
        if cand is not None:
            cand.click()
            sent_clicked = True
            break

    if not sent_clicked:
        # Fallback: Enter sends from the caption box
        page.keyboard.press("Enter")

    # Wait briefly to let the image upload start/complete cleanly before navigating away
    time.sleep(4.0)
    return True, "sent", "Sent poster + message together"


def run_ui_server(
    args: argparse.Namespace,
    leads: list[dict[str, Any]],
    embedded: dict[str, dict[str, str]],
) -> None:
    """Serve the 1-Click HTML Launcher on localhost and execute Playwright sends on the main thread."""
    if not INDEX_HTML_FILE.exists():
        sys.exit(f"[ERROR] Launcher HTML not found: {INDEX_HTML_FILE}")

    lead_by_num: dict[int, dict[str, Any]] = {int(l["num"]): l for l in leads}

    # Pre-resolve ready direct leads so cached embedded posters are ready & counts are accurate
    resolved_count = 0
    for lead in leads:
        if lead.get("status") == "ready" and lead.get("is_direct") and not lead.get("flagged"):
            poster_path, _ = resolve_poster_for_lead(lead, args.posters_dir, embedded)
            if poster_path is not None:
                resolved_count += 1

    state_lock = threading.Lock()
    stop_event = threading.Event()
    cmd_queue: queue.Queue[tuple[Any, ...]] = queue.Queue()

    state: dict[str, Any] = {
        "wa_launched": False,
        "wa_logged_in": False,
        "busy": False,
        "mode": "idle",
        "current_lead": None,
        "current_name": "",
        "status_message": f"Ready — {resolved_count} direct brands pre-loaded (click any 1-Click Send button).",
        "queue_remaining": [],
        "last_result": None,
        "sent_log": load_sent_log(SENT_LOG_FILE),
        "ready_direct_count": resolved_count,
    }

    def set_state(**updates: Any) -> None:
        with state_lock:
            state.update(updates)

    def get_snapshot() -> dict[str, Any]:
        with state_lock:
            return {
                "ok": True,
                "bridge": True,
                "ready_direct_count": state["ready_direct_count"],
                "wa_launched": state["wa_launched"],
                "wa_logged_in": state["wa_logged_in"],
                "busy": state["busy"],
                "mode": state["mode"],
                "current_lead": state["current_lead"],
                "current_name": state["current_name"],
                "status_message": state["status_message"],
                "queue_remaining": list(state["queue_remaining"]),
                "last_result": state["last_result"],
                "sent_log": dict(state["sent_log"]),
            }

    class BridgeHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *msg_args: Any) -> None:
            # Keep terminal output focused on WhatsApp outreach events
            return

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_bytes(self, code: int, content_type: str, data: bytes) -> None:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _read_json_body(self) -> dict[str, Any] | None:
            try:
                length = int(self.headers.get("Content-Length", "0") or 0)
            except ValueError:
                return None
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            try:
                parsed = json.loads(raw.decode("utf-8"))
                return parsed if isinstance(parsed, dict) else None
            except Exception:
                return None

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path in ("/", "/index.html"):
                self._send_bytes(200, "text/html; charset=utf-8", INDEX_HTML_FILE.read_bytes())
                return
            if path == "/sprint_12_clean_contacts.vcf":
                if not VCF_FILE.exists():
                    self._send_json(404, {"ok": False, "error": "VCF file not found"})
                    return
                self._send_bytes(200, "text/vcard; charset=utf-8", VCF_FILE.read_bytes())
                return
            if path == "/api/status":
                self._send_json(200, get_snapshot())
                return
            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self) -> None:
            path = urlparse(self.path).path

            if path == "/api/stop":
                stop_event.set()
                set_state(status_message="Stop requested — finishing active browser step cleanly...")
                self._send_json(200, {"ok": True})
                return

            if path == "/api/open-wa":
                with state_lock:
                    if state["busy"]:
                        self._send_json(409, {"ok": False, "error": "Auto-sender is busy with another task."})
                        return
                    state["busy"] = True
                    state["mode"] = "launching"
                    state["current_lead"] = None
                    state["current_name"] = ""
                    state["status_message"] = "Opening WhatsApp Web Chromium window..."
                cmd_queue.put(("open_wa",))
                self._send_json(202, {"ok": True})
                return

            if path == "/api/send":
                payload = self._read_json_body()
                if payload is None:
                    self._send_json(400, {"ok": False, "error": "Invalid JSON body"})
                    return
                try:
                    num = int(payload.get("num"))
                except (TypeError, ValueError):
                    self._send_json(400, {"ok": False, "error": "Missing valid lead 'num'"})
                    return

                lead = lead_by_num.get(num)
                if lead is None:
                    self._send_json(400, {"ok": False, "error": f"Unknown lead #{num}"})
                    return
                if lead.get("flagged"):
                    self._send_json(400, {"ok": False, "error": f"Lead #{num:02d} {lead['name']} is flagged — fix poster first."})
                    return
                if not lead.get("is_direct"):
                    self._send_json(400, {"ok": False, "error": f"Lead #{num:02d} {lead['name']} uses a short/IG link (no direct WhatsApp number)."})
                    return

                poster_path, _ = resolve_poster_for_lead(lead, args.posters_dir, embedded)
                if poster_path is None:
                    self._send_json(400, {"ok": False, "error": f"No poster image found for #{num:02d} {lead['name']}"})
                    return

                custom_msg = payload.get("message")
                if custom_msg is not None and not isinstance(custom_msg, str):
                    custom_msg = str(custom_msg)
                auto_send = bool(payload.get("auto_send", True))

                with state_lock:
                    if state["busy"]:
                        self._send_json(409, {"ok": False, "error": "Auto-sender is already running a send."})
                        return
                    state["busy"] = True
                    state["mode"] = "sending"
                    state["current_lead"] = num
                    state["current_name"] = lead["name"]
                    state["queue_remaining"] = []
                    state["status_message"] = f"Preparing #{num:02d} {lead['name']} ({poster_path.name})..."

                cmd_queue.put(("send_one", lead, poster_path, custom_msg, auto_send))
                self._send_json(202, {"ok": True, "num": num})
                return

            if path == "/api/send-batch":
                payload = self._read_json_body()
                if payload is None:
                    self._send_json(400, {"ok": False, "error": "Invalid JSON body"})
                    return
                raw_nums = payload.get("nums", [])
                if not isinstance(raw_nums, list):
                    self._send_json(400, {"ok": False, "error": "'nums' must be a list of lead numbers"})
                    return

                custom_messages = payload.get("messages") or {}
                if not isinstance(custom_messages, dict):
                    custom_messages = {}

                auto_send = bool(payload.get("auto_send", True))
                try:
                    min_delay = int(payload.get("min_delay", args.min_delay))
                except (TypeError, ValueError):
                    min_delay = args.min_delay
                try:
                    max_delay = int(payload.get("max_delay", args.max_delay))
                except (TypeError, ValueError):
                    max_delay = args.max_delay

                items: list[tuple[dict[str, Any], Path, str | None]] = []
                for raw_n in raw_nums:
                    try:
                        n = int(raw_n)
                    except (TypeError, ValueError):
                        continue
                    lead = lead_by_num.get(n)
                    if not lead or lead.get("flagged") or not lead.get("is_direct"):
                        continue
                    poster_path, _ = resolve_poster_for_lead(lead, args.posters_dir, embedded)
                    if poster_path is None:
                        continue
                    cmsg = custom_messages.get(str(n))
                    if cmsg is not None and not isinstance(cmsg, str):
                        cmsg = str(cmsg)
                    items.append((lead, poster_path, cmsg))

                if not items:
                    self._send_json(400, {"ok": False, "error": "No valid clean direct leads with posters matched batch request."})
                    return

                with state_lock:
                    if state["busy"]:
                        self._send_json(409, {"ok": False, "error": "Auto-sender is already running."})
                        return
                    stop_event.clear()
                    state["busy"] = True
                    state["mode"] = "batch"
                    state["current_lead"] = items[0][0]["num"]
                    state["current_name"] = items[0][0]["name"]
                    state["queue_remaining"] = [int(l["num"]) for l, _, _ in items]
                    state["status_message"] = f"Starting auto-send batch for {len(items)} brands..."

                cmd_queue.put(("send_batch", items, min_delay, max_delay, auto_send))
                self._send_json(202, {"ok": True, "count": len(items)})
                return

            self._send_json(404, {"ok": False, "error": "Not found"})

    server = ThreadingHTTPServer(("127.0.0.1", args.port), BridgeHandler)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    url = f"http://127.0.0.1:{args.port}/"
    print("\n================ 1-CLICK LAPTOP AUTO-SENDER UI ================")
    print(f"Dashboard URL : {url}")
    print(f"Direct Ready  : {resolved_count} brands (posters auto-extracted if ./posters/ is empty)")
    print(f"Flagged HOLD  : {sum(1 for l in leads if l.get('flagged'))} excluded (#13–#17)")
    print("Press Ctrl+C in this terminal to stop the local bridge cleanly.")
    print("===============================================================\n")

    if not args.no_browser:
        webbrowser.open(url)

    pw_cm: Any = None
    context: Any = None
    page: Any = None

    def close_browser() -> None:
        nonlocal pw_cm, context, page
        try:
            if context is not None:
                context.close()
        except Exception:
            pass
        context = None
        page = None
        try:
            if pw_cm is not None:
                pw_cm.__exit__(None, None, None)
        except Exception:
            pass
        pw_cm = None

    def ensure_wa_logged_in() -> Any:
        nonlocal pw_cm, context, page
        from playwright.sync_api import sync_playwright

        # Detect user-closed browser or tab and relaunch cleanly
        if context is not None:
            try:
                if page is None or page.is_closed():
                    if context.pages:
                        page = context.pages[0]
                    else:
                        close_browser()
            except Exception:
                close_browser()

        if context is None:
            SESSION_DIR.mkdir(parents=True, exist_ok=True)
            set_state(
                wa_launched=True,
                wa_logged_in=False,
                status_message="Launching Chromium for WhatsApp Web (scan QR if first time)...",
            )
            pw_cm = sync_playwright()
            pw = pw_cm.__enter__()
            context = pw.chromium.launch_persistent_context(
                user_data_dir=str(SESSION_DIR),
                headless=False,
                viewport={"width": 1280, "height": 840},
            )
            page = context.pages[0] if context.pages else context.new_page()
            page.goto("https://web.whatsapp.com", wait_until="domcontentloaded", timeout=60_000)

        logged_in_sel = (
            'div[aria-label="Chat list"], '
            'div[aria-label="Search input textbox"], '
            'span[data-icon="new-chat-outline"]'
        )
        if page.locator(logged_in_sel).count() == 0:
            if "web.whatsapp.com" not in (page.url or ""):
                page.goto("https://web.whatsapp.com", wait_until="domcontentloaded", timeout=60_000)
            set_state(
                wa_launched=True,
                wa_logged_in=False,
                status_message="Scan WhatsApp Web QR code in the Chromium window...",
            )
            page.wait_for_selector(logged_in_sel, timeout=180_000)

        set_state(wa_launched=True, wa_logged_in=True)
        return page

    def record_log(lead: dict[str, Any], poster: Path, status_label: str, detail: str) -> None:
        key = str(lead["num"])
        entry = {
            "name": lead["name"],
            "handle": lead["handle"],
            "phone": lead["phone_e164"],
            "poster": poster.name,
            "status": status_label,
            "detail": detail,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        with state_lock:
            sent_log = dict(state["sent_log"])
            sent_log[key] = entry
            state["sent_log"] = sent_log
            state["last_result"] = {"num": int(lead["num"]), **entry}
        save_sent_log(SENT_LOG_FILE, sent_log)

    try:
        while True:
            try:
                cmd = cmd_queue.get(timeout=0.25)
            except queue.Empty:
                continue

            action = cmd[0]
            try:
                if action == "open_wa":
                    ensure_wa_logged_in()
                    set_state(status_message="WhatsApp Web is logged in and ready!")

                elif action == "send_one":
                    _, lead, poster_path, custom_msg, auto_send = cmd
                    try:
                        wa_page = ensure_wa_logged_in()
                        set_state(
                            status_message=f"Sending #{int(lead['num']):02d} {lead['name']} ({poster_path.name})..."
                        )
                        ok, status_label, detail = send_single_lead(
                            wa_page,
                            lead,
                            poster_path,
                            review_mode=False,
                            custom_message=custom_msg,
                            auto_send=auto_send,
                        )
                    except Exception as exc:
                        ok, status_label, detail = False, "failed", f"Exception: {exc}"
                    record_log(lead, poster_path, status_label, detail)
                    print(f"[{'OK' if ok else 'FAIL'}] #{int(lead['num']):02d} {lead['name']}: {detail}")
                    set_state(status_message=f"#{int(lead['num']):02d} {lead['name']}: {detail}")

                elif action == "send_batch":
                    _, items, min_delay, max_delay, auto_send = cmd
                    sent_ok = 0
                    total = len(items)
                    try:
                        wa_page = ensure_wa_logged_in()
                        for idx, (lead, poster_path, custom_msg) in enumerate(items, start=1):
                            if stop_event.is_set():
                                set_state(status_message=f"Batch stopped ({sent_ok}/{total} completed).")
                                break
                            remaining_nums = [int(l["num"]) for l, _, _ in items[idx - 1:]]
                            set_state(
                                mode="batch",
                                current_lead=int(lead["num"]),
                                current_name=lead["name"],
                                queue_remaining=remaining_nums,
                                status_message=f"[{idx}/{total}] Sending #{int(lead['num']):02d} {lead['name']} ({poster_path.name})...",
                            )
                            try:
                                ok, status_label, detail = send_single_lead(
                                    wa_page,
                                    lead,
                                    poster_path,
                                    review_mode=False,
                                    custom_message=custom_msg,
                                    auto_send=auto_send,
                                )
                            except Exception as exc:
                                ok, status_label, detail = False, "failed", f"Exception: {exc}"
                            record_log(lead, poster_path, status_label, detail)
                            print(f"[{idx}/{total}] [{'OK' if ok else 'FAIL'}] #{int(lead['num']):02d} {lead['name']}: {detail}")
                            if ok:
                                sent_ok += 1

                            if idx < total and not stop_event.is_set():
                                lo = max(1, min(min_delay, max_delay))
                                hi = max(1, max(min_delay, max_delay))
                                delay = random.randint(lo, hi)
                                wait_end = time.time() + delay
                                while time.time() < wait_end:
                                    if stop_event.is_set():
                                        break
                                    rem_s = max(1, int(round(wait_end - time.time())))
                                    set_state(
                                        mode="waiting",
                                        queue_remaining=[int(l["num"]) for l, _, _ in items[idx:]],
                                        status_message=f"Sent {idx}/{total}. Waiting {rem_s}s before next brand (anti-ban delay)...",
                                    )
                                    time.sleep(0.5)

                        if not stop_event.is_set():
                            set_state(status_message=f"Batch complete! Sent {sent_ok}/{total} brands.")
                    except Exception as exc:
                        set_state(status_message=f"Batch aborted: {exc}")
            finally:
                set_state(busy=False, mode="idle", current_lead=None, current_name="", queue_remaining=[])

    except KeyboardInterrupt:
        print("\n[EXIT] Stopping 1-Click Auto-Sender cleanly...")
    finally:
        close_browser()
        server.shutdown()
        server.server_close()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Send Google Flow posters + personalized captions via WhatsApp Web."
    )
    parser.add_argument("--batch", type=int, help="Filter by batch number (e.g. 1, 2, 3, 4, 5)")
    parser.add_argument("--leads", type=str, help="Comma-separated lead numbers, e.g. 19,20,21,22")
    parser.add_argument("--all", action="store_true", help="Target all ready leads (respects --max-per-run)")
    parser.add_argument("--posters-dir", type=Path, default=DEFAULT_POSTERS_DIR, help="Folder containing posters")
    parser.add_argument("--dry-run", action="store_true", help="Check poster matches without opening WhatsApp")
    parser.add_argument("--review", action="store_true", help="Pause after attaching each poster for manual confirmation")
    parser.add_argument("--resend", action="store_true", help="Include brands already marked sent in sent_log.json")
    parser.add_argument("--include-flagged", action="store_true", help="Include QC-flagged leads (default: skipped for safety)")
    parser.add_argument("--max-per-run", type=int, default=15, help="Safety cap per run (default: 15)")
    parser.add_argument("--min-delay", type=int, default=35, help="Minimum delay in seconds between sends (default: 35)")
    parser.add_argument("--max-delay", type=int, default=65, help="Maximum delay in seconds between sends (default: 65)")
    parser.add_argument("--ui", action="store_true", help="Launch 1-click local visual Auto-Sender dashboard on 127.0.0.1")
    parser.add_argument("--port", type=int, default=8765, help="Port for --ui localhost dashboard (default: 8765)")
    parser.add_argument("--no-browser", action="store_true", help="Do not auto-open browser window when starting --ui")
    args = parser.parse_args()

    leads = load_leads(LEADS_FILE)
    embedded = load_embedded_posters(INDEX_HTML_FILE)

    if args.ui:
        run_ui_server(args, leads, embedded)
        return

    lead_nums = None
    if args.leads:
        lead_nums = [int(x.strip()) for x in args.leads.split(",") if x.strip()]

    selected = filter_leads(leads, args.batch, lead_nums, args.all)
    sent_log = load_sent_log(SENT_LOG_FILE)

    ready_queue: list[tuple[dict[str, Any], Path, str]] = []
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
        poster, source = resolve_poster_for_lead(lead, args.posters_dir, embedded)
        if poster is None:
            missing_posters.append(lead)
            continue
        ready_queue.append((lead, poster, source))

    print("\n================ WHATSAPP OUTREACH PREFLIGHT ================")
    print(f"Posters folder   : {args.posters_dir} (auto-fallback: index.html cache)")
    print(f"Ready to send    : {len(ready_queue)} (capped at {args.max_per_run}/run)")
    print(f"Flagged (HOLD)   : {len(flagged_leads)} (excluded due to poster QC issues)")
    print(f"Already sent     : {len(already_sent)}")
    print(f"Missing posters  : {len(missing_posters)}")
    print(f"Manual short/IG  : {len(manual_links)} (use the 1-Tap Launcher for these)")
    print("=============================================================\n")

    for lead, poster, source in ready_queue[: args.max_per_run]:
        src_tag = "local PNG" if source == "local" else "baked-in HD"
        print(f"  [READY]   #{lead['num']:02d} {lead['name']:34s} -> {lead['phone_e164']} | Poster: {poster.name} ({src_tag})")

    if flagged_leads:
        print("\n  FLAGGED — DO NOT SEND YET (poster has text/phone issues):")
        for lead in flagged_leads:
            print(f"  [FLAGGED] #{lead['num']:02d} {lead['name']} -> {lead.get('flag_reason', 'QC defect')}")

    if missing_posters:
        print("\n  Missing posters (drop image named e.g. '32.png' into ./posters/):")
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

    queue_items = ready_queue[: args.max_per_run]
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
        page.wait_for_selector(
            'div[aria-label="Chat list"], div[aria-label="Search input textbox"], span[data-icon="new-chat-outline"]',
            timeout=180_000,
        )
        print("WhatsApp Web is logged in! Starting batch...\n")

        sent_count = 0
        for idx, (lead, poster, _) in enumerate(queue_items, start=1):
            print(f"[{idx}/{len(queue_items)}] Sending #{lead['num']:02d} {lead['name']} ({lead['phone_display']})...")
            try:
                ok, status_label, detail = send_single_lead(page, lead, poster, review_mode=args.review)
            except Exception as exc:
                ok, status_label, detail = False, "failed", f"Exception: {exc}"

            sent_log[str(lead["num"])] = {
                "name": lead["name"],
                "handle": lead["handle"],
                "phone": lead["phone_e164"],
                "poster": poster.name,
                "status": status_label,
                "detail": detail,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
            save_sent_log(SENT_LOG_FILE, sent_log)

            status_tag = "OK" if ok else "FAIL"
            print(f"   -> [{status_tag}] {detail}")
            if ok:
                sent_count += 1

            # Randomized human-like delay between sends (skip after last)
            if idx < len(queue_items):
                delay = random.randint(min(args.min_delay, args.max_delay), max(args.min_delay, args.max_delay))
                print(f"   Waiting {delay}s before next brand (anti-ban safety)...")
                time.sleep(delay)

        print(f"\n[FINISHED] Sent {sent_count}/{len(queue_items)} brands. Log saved to {SENT_LOG_FILE}")
        input("Press ENTER to close the browser window...")
        context.close()


if __name__ == "__main__":
    main()
