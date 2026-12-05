#!/usr/bin/env python3
"""Global pass economics: does a pass price cover what we must pay venues?

  python3 tools/passes.py margin          # per plan: cost at different usage levels, break-even point
  python3 tools/passes.py coverage        # which venues and events accept passes, and how many seats

Each pass entry costs us a fixed fee: the venue's pass_fee_percent of the event's pass ticket price.
This is arithmetic on the current catalogue, not a forecast of how much holders will use a pass.
"""
import argparse

import knowledge
from _common import out

USAGE_LEVELS = (0.25, 0.5, 0.75, 1.0)


def pass_events():
    clubs = knowledge.clubs()
    rows = []
    for slug, event in knowledge.events().items():
        club = clubs[event["club"]]
        if not club["pass_accepted"] or club.get("reseller_agreement") is not True or int(event["pass_seats"]) <= 0:
            continue
        ticket = next(t for t in event["ticket_types"] if t["id"] == event["pass_ticket_type"])
        fee = round(float(ticket["price"]) * float(club["pass_fee_percent"]) / 100, 2)
        rows.append({"event": slug, "club": event["club"], "type": club["type"], "date": str(event["date"]),
                     "pass_seats": int(event["pass_seats"]), "ticket_price": float(ticket["price"]), "venue_fee": fee})
    return rows


def cmd_coverage(_args):
    rows = pass_events()
    out({"venues_accepting_passes": sorted({r["club"] for r in rows}), "events": len(rows),
         "pass_seats_total": sum(r["pass_seats"] for r in rows), "detail": rows})


def cmd_margin(_args):
    cfg, rows = knowledge.passes(), pass_events()
    if not rows:
        return out({"enabled": bool(cfg.get("enabled")), "problem":
                    "No event accepts passes yet (needs a venue with reseller_agreement: yes and pass_accepted: yes). "
                    "Nothing to calculate; do not enable passes."})
    fees = [r["venue_fee"] for r in rows]
    average, highest = sum(fees) / len(fees), max(fees)
    plans = []
    for plan in cfg["plans"]:
        entries_max = int(plan["months"]) * int(plan["events_per_month"])
        price = float(plan["price"]) if plan.get("price") is not None else None
        row = {"plan": plan["id"], "months": plan["months"], "max_entries": entries_max, "price": price,
               "worst_case_cost": round(entries_max * highest, 2),
               "cost_by_usage_at_average_fee": {f"{int(u * 100)}%": round(entries_max * u * average, 2) for u in USAGE_LEVELS},
               "price_to_break_even_at_50%_usage": round(entries_max * 0.5 * average, 2)}
        if price is None:
            row["verdict"] = "no price set"
        else:
            row["break_even_entries"] = round(price / average, 1)
            row["margin_by_usage"] = {k: round(price - v, 2) for k, v in row["cost_by_usage_at_average_fee"].items()}
            row["verdict"] = ("loses money even at 50% usage" if price < row["price_to_break_even_at_50%_usage"]
                              else "can lose money at full usage" if price < entries_max * average
                              else "covers full usage at the average fee" if price < row["worst_case_cost"]
                              else "covers even the worst case")
        plans.append(row)
    out({"enabled": bool(cfg.get("enabled")), "currency": cfg["currency"], "events_accepting_passes": len(rows),
         "venue_fee_per_entry": {"average": round(average, 2), "highest": highest, "lowest": min(fees)},
         "plans": plans,
         "note": "Usage levels are scenarios. Real usage is unknown until passes have been sold for a while."})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("margin").set_defaults(fn=cmd_margin)
    sub.add_parser("coverage").set_defaults(fn=cmd_coverage)
    args = parser.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
