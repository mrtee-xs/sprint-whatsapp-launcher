#!/usr/bin/env python3
"""
Validate & Deploy all 6 Design Outreach Workflows to n8n.balos.tech via MCP
===========================================================================
Requires N8N_ACCESS_TOKEN in environment.
Usage:
  python3 deploy_workflows.py --validate-only
  python3 deploy_workflows.py --deploy
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path

MCP_URL = "https://n8n.balos.tech/mcp-server/http"
FOLDER_ID = "BzJr1uSzWxvLVvge"  # Design Outreach folder
WORKFLOWS_DIR = Path(__file__).resolve().parent.parent / "workflows"

WORKFLOW_SPECS = [
    (
        "00a_drive_designs_sync.ts",
        "Design Outreach — 0A. Drive Designs & Sheet Sync",
        "Watches Google Drive designs/ every 15m, matches new PNGs to Autonomous Outreach Queue, promotes Needs Design -> Ready, and updates Design Briefs.",
    ),
    (
        "00b_active_wa_lead_feeder.ts",
        "Design Outreach — 0B. Active-on-WhatsApp Lead Feeder (Serper + Apify)",
        "Daily active Lagos SME lead feeder via Serper.dev or Apify with 3-layer WAHA Active/Business verification and NVIDIA Design Brief generation.",
    ),
    (
        "01_bespoke_flyer_drip.ts",
        "Design Outreach — 1. 30/Day Bespoke Flyer Drip Sender",
        "Sends 1 bespoke Drive PNG (converted to JPEG) per 15m tick (09:00-19:00 WAT) with WAHA check-exists + chat history guard + ₦3k Flash caption.",
    ),
    (
        "02_autonomous_followups.ts",
        "Design Outreach — 2. Autonomous Follow-Up Engine",
        "Hourly +48h/+96h follow-up sender using NVIDIA Nemotron free model (with Groq fallback) and strict 2-bump ceiling.",
    ),
    (
        "03_ai_sales_closer.ts",
        "Design Outreach — 3. AI Sales Closer & Rate Card Bot",
        "WAHA webhook closer in Balogun voice (NVIDIA free model) with Personal Chat Shield, 24h Human Takeover lock, @lid resolution, Rate Card image, and Gmail/WA alerts.",
    ),
    (
        "04_daily_reset_watchdog_digest.ts",
        "Design Outreach — 4. Daily Reset, WAHA Watchdog & 7pm Digest",
        "00:05 WAT quota reset, 30m WAHA session health monitor, and 19:00 WAT KPI digest + low-design-buffer alert.",
    ),
    (
        "05_boss_command_router.ts",
        "Design Outreach — 5. Boss Private WhatsApp Command Router",
        "Private Boss WhatsApp command & reporting sub-workflow strictly whitelisted to authorized owner numbers with 1-line confirmation previews.",
    ),
]


def parse_sse(text: str) -> dict:
    for line in text.splitlines():
        if line.startswith("data: "):
            return json.loads(line[6:])
    return json.loads(text)


def rpc(method: str, params: dict, req_id: int = 1) -> dict:
    tok = os.environ.get("N8N_ACCESS_TOKEN")
    if not tok:
        sys.exit("[ERROR] N8N_ACCESS_TOKEN is not set in environment.")
    req = urllib.request.Request(
        MCP_URL,
        data=json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}).encode(),
        headers={
            "Authorization": f"Bearer {tok}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        return parse_sse(resp.read().decode("utf-8", errors="replace"))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--validate-only", action="store_true")
    parser.add_argument("--deploy", action="store_true")
    args = parser.parse_args()

    # Check existing workflows in Design Outreach folder to avoid duplicates
    existing_res = rpc("tools/call", {"name": "search_workflows", "arguments": {"folderId": FOLDER_ID, "limit": 50}}, 1)
    existing_data = json.loads(existing_res["result"]["content"][0]["text"]).get("data", [])
    existing_by_name = {w["name"]: w["id"] for w in existing_data}

    all_ok = True
    deployed = []
    for idx, (fname, wf_name, wf_desc) in enumerate(WORKFLOW_SPECS, start=1):
        code = (WORKFLOWS_DIR / fname).read_text(encoding="utf-8")
        val = rpc("tools/call", {"name": "validate_workflow", "arguments": {"code": code}}, idx * 10)
        res_obj = val.get("result", {})
        txt = res_obj.get("content", [{}])[0].get("text", "")
        is_err = res_obj.get("isError", False)
        parsed = {}
        try:
            parsed = json.loads(txt)
        except Exception:
            pass
        valid = (not is_err) and (parsed.get("valid", True) is True) and not parsed.get("errors")
        status_str = "VALID" if valid else "INVALID"
        print(f"[{status_str}] {fname} -> {txt[:400]}")
        if not valid:
            all_ok = False
            continue

        if args.deploy:
            if wf_name in existing_by_name:
                print(f"   -> Already exists in Design Outreach folder: id={existing_by_name[wf_name]} (skipping create)")
                deployed.append((wf_name, existing_by_name[wf_name]))
                continue
            cr = rpc("tools/call", {
                "name": "create_workflow_from_code",
                "arguments": {
                    "code": code,
                    "name": wf_name,
                    "description": wf_desc,
                    "versionName": "Initial autonomous outreach build",
                    "versionDescription": wf_desc,
                    "projectId": "fGNtZh0NZmXAjS6B",
                    "folderId": FOLDER_ID,
                },
            }, idx * 10 + 1)
            cr_res = cr.get("result", {})
            cr_txt = cr_res.get("content", [{}])[0].get("text", "")
            if cr_res.get("isError"):
                print(f"   -> CREATE FAILED: {cr_txt[:400]}")
                all_ok = False
            else:
                cr_parsed = json.loads(cr_txt)
                wid = cr_parsed.get("id") or cr_parsed.get("workflowId")
                print(f"   -> CREATED DRAFT: id={wid} url=https://n8n.balos.tech/workflow/{wid}")
                deployed.append((wf_name, wid))

    if not all_ok:
        sys.exit(1)

    if args.deploy:
        print("\n=== DEPLOYED WORKFLOWS IN 'Design Outreach' FOLDER ===")
        for name, wid in deployed:
            print(f" - {name}: https://n8n.balos.tech/workflow/{wid}")


if __name__ == "__main__":
    main()
