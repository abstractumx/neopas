#!/usr/bin/env python3
"""Copy paid Stripe checkouts into HubSpot: contact (customer) + deal. Safe to run repeatedly.

  python3 tools/sync_payments.py            # everything not yet synced from the last 30 days
  python3 tools/sync_payments.py --days 90 --dry-run
"""
import argparse
import datetime
import json
import os
import time

import hs
import pay
from _common import ROOT, ApiError, die, log_action, out

STATE_PATH = os.path.join(ROOT, "config", "sync_state.json")


def load_done():
    if os.path.exists(STATE_PATH):
        with open(STATE_PATH) as fh:
            return set(json.load(fh)["synced_sessions"])
    return set()


def save_done(done):
    with open(STATE_PATH, "w") as fh:
        json.dump({"synced_sessions": sorted(done)}, fh)


def sync_one(session):
    details = session.get("customer_details") or {}
    email = (details.get("email") or "").lower()
    if not email:
        return "skipped: no email"
    meta = session.get("metadata") or {}
    address = details.get("address") or {}
    quantity = int(meta.get("quantity") or 1)
    amount = session["amount_total"] / 100

    existing = hs.find_contact(email)
    old = (existing or {}).get("properties", {})
    props = {
        "lifecyclestage": "customer",
        "agency_tickets_bought": str(int(float(old.get("agency_tickets_bought") or 0)) + quantity),
        "agency_total_spent": str(round(float(old.get("agency_total_spent") or 0) + amount, 2)),
        "agency_last_event": meta.get("event", ""),
        "agency_last_purchase_date": datetime.date.fromtimestamp(session["created"]).isoformat(),
    }
    name = (details.get("name") or "").strip()
    if name and not old.get("firstname"):
        first, _, last = name.partition(" ")
        props["firstname"], props["lastname"] = first, last
    if address.get("city") and not old.get("city"):
        props["city"] = address["city"]
    if address.get("country") and not old.get("country"):
        props["country"] = address["country"]
    if meta.get("club") and not old.get("agency_favorite_club"):
        props["agency_favorite_club"] = meta["club"]
    if meta.get("age_confirmed") == "true":
        props["agency_age_confirmed"] = "true"
    # Opt-in is only ever switched on here, and never for someone who has opted out before.
    if meta.get("marketing_opt_in") == "true" and old.get("agency_opt_in") != "false":
        props["agency_opt_in"] = "true"

    hs.upsert_contact(email, props)
    deal_name = f"{quantity}x {meta.get('ticket_type', 'ticket')} - {meta.get('event', 'event')}"
    hs.create_deal(email, deal_name, amount, {"dealstage": "closedwon", "pipeline": "default",
                                               "closedate": datetime.datetime.fromtimestamp(session["created"]).strftime("%Y-%m-%dT%H:%M:%SZ"),
                                               "description": f"stripe:{session['id']} campaign:{meta.get('campaign') or '-'}"})
    return "synced"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    try:
        done = load_done()
        sessions = [s for s in pay.paid_sessions(time.time() - args.days * 86400) if s["id"] not in done]
        if args.dry_run:
            return out({"would_sync": len(sessions)})
        results = {"synced": 0, "skipped": 0, "failed": []}
        for session in sorted(sessions, key=lambda s: s["created"]):
            try:
                outcome = sync_one(session)
            except (ApiError, SystemExit) as err:
                results["failed"].append({"session": session["id"], "error": str(err)[:200]})
                continue
            results["synced" if outcome == "synced" else "skipped"] += 1
            done.add(session["id"])
            save_done(done)
        log_action("hubspot", "payments.sync", {"synced": results["synced"], "failed": len(results["failed"])})
        out(results)
        if results["failed"]:
            raise SystemExit(1)
    except ApiError as err:
        die(f"API {err.status}: {err.body[:500]}")


if __name__ == "__main__":
    main()
