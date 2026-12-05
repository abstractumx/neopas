#!/usr/bin/env python3
"""Rank event leads (knowledge/leads/*.md) by how likely they are to sell through us.

  python3 tools/scout.py demand            # where our buyers are and what they buy (from Stripe sales)
  python3 tools/scout.py score             # rank every open lead, with the reason for each score
  python3 tools/scout.py score --top 5
  python3 tools/scout.py check             # leads with missing fields, past dates or duplicates

Scores are 0-100. Weights are in config/scout.yml. With little sales data the audience parts
are neutral and the output says so: treat early rankings as a shortlist, not a forecast.
"""
import argparse
import collections
import datetime
import math
import os
import time

import yaml

import knowledge
from _common import ROOT, ApiError, die, out

OPEN_STATUSES = ("new", "contacted", "negotiating")
REQUIRED = ("name", "type", "city", "country", "date", "official_url", "source_urls", "status", "found_on")


def config():
    with open(os.path.join(ROOT, "config", "scout.yml")) as fh:
        return yaml.safe_load(fh)


def genres_of(item):
    raw = item.get("genres") or ""
    parts = raw if isinstance(raw, list) else str(raw).split(",")
    return {g.strip().lower() for g in parts if g and g.strip()}


def leads():
    return {lead["slug"]: lead for lead in knowledge._load("leads")}


def as_date(value):
    return datetime.date.fromisoformat(value) if isinstance(value, str) else value


def demand(days):
    """Tickets sold by country, city and genre. Empty (not an error) when Stripe is not connected."""
    result = {"tickets": 0, "by_country": collections.Counter(), "by_city": collections.Counter(),
              "by_genre": collections.Counter(), "note": None}
    if not os.environ.get("STRIPE_KEY"):
        from _common import load_env
        load_env()
    if not os.environ.get("STRIPE_KEY"):
        result["note"] = "Stripe is not connected: no sales data."
        return result
    import pay
    try:
        sessions = pay.paid_sessions(time.time() - days * 86400)
    except ApiError as err:
        result["note"] = f"Stripe could not be read ({err.status}): no sales data."
        return result
    clubs = knowledge.clubs()
    for session in sessions:
        meta = session.get("metadata") or {}
        quantity = int(meta.get("quantity") or 1)
        address = (session.get("customer_details") or {}).get("address") or {}
        result["tickets"] += quantity
        if address.get("country"):
            result["by_country"][address["country"].upper()] += quantity
        if address.get("city"):
            result["by_city"][address["city"].strip().lower()] += quantity
        for genre in genres_of(clubs.get(meta.get("club"), {})):
            result["by_genre"][genre] += quantity
    return result


def score_lead(lead, data, cfg, today):
    weights, parts, notes = cfg["weights"], {}, []
    enough = data["tickets"] >= cfg["min_tickets_for_audience_scores"]

    # Audience location: share of our tickets bought from the lead's city (full) or country (half).
    if enough:
        city_share = data["by_city"][str(lead["city"]).strip().lower()] / data["tickets"]
        country_share = data["by_country"][str(lead["country"]).upper()] / data["tickets"]
        parts["audience_location"] = min(1.0, city_share * 4 + country_share * 1.5)
    else:
        parts["audience_location"] = 0.5
        notes.append("audience location neutral (too few sales yet)")

    # Genre: share of our tickets sold at venues sharing a genre with the lead.
    lead_genres = genres_of(lead)
    if enough and lead_genres:
        share = sum(data["by_genre"][g] for g in lead_genres) / max(1, sum(data["by_genre"].values()))
        parts["genre_match"] = min(1.0, share * 1.5)
    else:
        parts["genre_match"] = 0.5
        notes.append("genre match neutral (no genres on the lead)" if enough else "genre match neutral (too few sales yet)")

    # Timing: enough runway to sign, publish and run a countdown campaign.
    days_left = (as_date(lead["date"]) - today).days
    ideal_min, ideal_max = cfg["ideal_days_ahead"]
    if days_left < cfg["minimum_days_ahead"]:
        parts["timing"] = 0.0
        notes.append(f"only {days_left} days away")
    elif days_left < ideal_min:
        parts["timing"] = 0.3 + 0.7 * (days_left - cfg["minimum_days_ahead"]) / (ideal_min - cfg["minimum_days_ahead"])
    elif days_left <= ideal_max:
        parts["timing"] = 1.0
    else:
        parts["timing"] = max(0.3, 1.0 - (days_left - ideal_max) / 365)

    # Economics: commission we could earn if we sold our assumed share of capacity.
    capacity, price = lead.get("capacity"), lead.get("price_from")
    if capacity and price:
        pool = float(capacity) * cfg["assumed_share_of_capacity"] * float(price) * cfg["assumed_commission_percent"] / 100
        parts["economics"] = min(1.0, math.log10(max(pool, 1)) / math.log10(cfg["commission_pool_for_full_score"]))
        expected = round(pool)
    else:
        parts["economics"], expected = 0.3, None
        notes.append("capacity or price unknown")

    # Access: can we actually get an agreement?
    if lead.get("exclusive_ticketing") is True:
        parts["access"] = 0.0
        notes.append("exclusive ticketing partner: unlikely to sign")
    else:
        parts["access"] = 0.4 + (0.4 if lead.get("contact_email") else 0) + (0.2 if lead.get("ticketing") else 0)
        if not lead.get("contact_email"):
            notes.append("no contact found")

    total = sum(parts[name] * weights[name] for name in weights)
    return {"lead": lead["slug"], "name": lead["name"], "city": lead["city"], "country": lead["country"],
            "date": str(lead["date"]), "status": lead["status"], "score": round(total),
            "parts": {name: round(parts[name] * weights[name], 1) for name in weights},
            "expected_commission_if_assumptions_hold": expected, "notes": notes}


def check_leads():
    problems, seen = [], {}
    live = {(c["name"].strip().lower(), str(c["city"]).strip().lower()) for c in knowledge.clubs().values()}
    for slug, lead in leads().items():
        missing = [f for f in REQUIRED if not lead.get(f)]
        if missing:
            problems.append({"lead": slug, "problem": f"missing {', '.join(missing)}"})
            continue
        if lead["status"] not in OPEN_STATUSES + ("signed", "rejected"):
            problems.append({"lead": slug, "problem": f"unknown status '{lead['status']}'"})
        if lead["status"] in OPEN_STATUSES and as_date(lead["date"]) < datetime.date.today():
            problems.append({"lead": slug, "problem": "date has passed: set status to rejected or update the date"})
        key = (str(lead["name"]).strip().lower(), str(lead["city"]).strip().lower(), str(lead["date"]))
        if key in seen:
            problems.append({"lead": slug, "problem": f"duplicate of {seen[key]}"})
        seen[key] = slug
        if key[:2] in live and lead["status"] in OPEN_STATUSES:
            problems.append({"lead": slug, "problem": "this venue is already in knowledge/clubs/"})
    return problems


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("demand"); p.add_argument("--days", type=int, default=180)
    p = sub.add_parser("score"); p.add_argument("--days", type=int, default=180); p.add_argument("--top", type=int)
    sub.add_parser("check")
    args = parser.parse_args()

    if args.command == "check":
        problems = check_leads()
        out({"leads": len(leads()), "problems": problems})
        raise SystemExit(1 if problems else 0)

    data = demand(args.days)
    if args.command == "demand":
        return out({"days": args.days, "tickets": data["tickets"], "note": data["note"],
                    "top_countries": data["by_country"].most_common(10), "top_cities": data["by_city"].most_common(15),
                    "top_genres": data["by_genre"].most_common(10)})

    cfg, today = config(), datetime.date.today()
    bad = {p["lead"] for p in check_leads() if p["problem"].startswith(("missing", "unknown"))}
    ranked = [score_lead(lead, data, cfg, today) for slug, lead in leads().items()
              if lead.get("status") in OPEN_STATUSES and slug not in bad]
    ranked.sort(key=lambda row: row["score"], reverse=True)
    confidence = ("low: fewer than %d tickets sold, audience scores are neutral" % cfg["min_tickets_for_audience_scores"]
                  if data["tickets"] < cfg["min_tickets_for_audience_scores"] else "based on %d tickets sold" % data["tickets"])
    out({"confidence": confidence, "sales_data_note": data["note"], "skipped_incomplete": sorted(bad),
         "ranking": ranked[:args.top] if args.top else ranked})


if __name__ == "__main__":
    main()
