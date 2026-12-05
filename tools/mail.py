#!/usr/bin/env python3
"""Marketing email sender (Resend) with the guardrails built in.

Who may be mailed comes from HubSpot. A contact is mailed only if agency_opt_in is true,
agency_age_confirmed is true and HubSpot's own opt-out flag is not set.

The HTML must contain {{unsubscribe_url}}. {{firstname}} is optional. The postal address
from config/guardrails.yml is appended as a footer.

Examples:
  python3 tools/mail.py send --campaign nye-2026 --subject "NYE: last tickets" --html campaigns/nye-2026/email1.html --test
  python3 tools/mail.py send --campaign nye-2026 --subject "NYE: last tickets" --html campaigns/nye-2026/email1.html --where agency_favorite_club=club-slug
  python3 tools/mail.py stats
"""
import argparse
import collections
import datetime
import hashlib
import hmac
import html as html_lib
import time
import urllib.parse

import hs
from _common import ApiError, die, guardrails, http, log_action, out, parse_kv, read_log, require_env


def unsubscribe_url(email):
    site = require_env("SITE_URL").rstrip("/")
    secret = require_env("UNSUBSCRIBE_SECRET")
    sig = hmac.new(secret.encode(), email.lower().encode(), hashlib.sha256).hexdigest()
    return f"{site}/unsubscribe?" + urllib.parse.urlencode({"email": email.lower(), "sig": sig})


def may_mail(contact):
    props = contact.get("properties", {})
    return (props.get("email") and props.get("agency_opt_in") == "true"
            and props.get("agency_age_confirmed") == "true" and props.get("hs_email_optout") != "true")


def sent_entries():
    return [e for e in read_log() if e["system"] == "email" and e["action"] == "send"]


def render(template, contact_props, address):
    email = contact_props["email"]
    link = unsubscribe_url(email)
    body = template.replace("{{unsubscribe_url}}", html_lib.escape(link, quote=True))
    body = body.replace("{{firstname}}", html_lib.escape(contact_props.get("firstname") or ""))
    footer = (f'<p style="font-size:12px;color:#888;margin-top:32px">{html_lib.escape(address)}<br>'
              f'<a href="{html_lib.escape(link, quote=True)}">Unsubscribe</a></p>')
    return body + footer, link


def cmd_send(args):
    rules = guardrails()["email"]
    if not rules.get("postal_address"):
        die("email.postal_address is empty in config/guardrails.yml. A legal sender address is required to send.")
    with open(args.html) as fh:
        template = fh.read()
    if "{{unsubscribe_url}}" not in template:
        die("the HTML has no {{unsubscribe_url}} placeholder. Every marketing email needs an unsubscribe link.")
    content_hash = hashlib.sha256((args.subject + template).encode()).hexdigest()[:16]
    history = sent_entries()

    if args.test:
        if not rules.get("test_recipients"):
            die("email.test_recipients is empty in config/guardrails.yml.")
        recipients = [{"email": address, "firstname": "Test"} for address in rules["test_recipients"]]
    else:
        tested = any(e["detail"]["campaign"] == args.campaign and e["detail"]["hash"] == content_hash
                     and e["detail"]["test"] for e in history)
        if rules.get("test_list_first") and not tested:
            die("this exact email has not been sent to the test list yet. Run the same command with --test first.")
        contacts = hs.search_contacts(parse_kv(args.where))
        allowed = [c["properties"] for c in contacts if may_mail(c)]
        already = {e["detail"]["to"] for e in history
                   if e["detail"]["campaign"] == args.campaign and e["detail"]["hash"] == content_hash and not e["detail"]["test"]}
        week_ago = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=7)).isoformat()
        recent = collections.Counter(e["detail"]["to"] for e in history if not e["detail"]["test"] and e["ts"] >= week_ago)
        weekly_max = rules.get("max_per_contact_per_week", 2)
        fresh = [p for p in allowed if p["email"].lower() not in already]
        recipients = [p for p in fresh if recent[p["email"].lower()] < weekly_max]
        skipped = {"not_allowed": len(contacts) - len(allowed), "already_sent": len(allowed) - len(fresh),
                   "weekly_limit_reached": len(fresh) - len(recipients)}

        today = datetime.date.today().isoformat()
        sent_today = sum(1 for e in history if e["ts"][:10] == today and not e["detail"]["test"])
        sent_campaign = sum(1 for e in history if e["detail"]["campaign"] == args.campaign and not e["detail"]["test"])
        room = min(rules["daily_send_cap"] - sent_today, rules["campaign_send_cap"] - sent_campaign)
        if len(recipients) > room:
            die(f"send refused: {len(recipients)} recipients but only {max(room, 0)} left under the caps "
                f"(daily {rules['daily_send_cap']}, sent today {sent_today}; campaign {rules['campaign_send_cap']}, "
                f"sent {sent_campaign}). Narrow the audience with --where or ask the owner to raise the cap.")

    if args.dry_run:
        return out({"would_send": len(recipients), "test": args.test, "sample": [r["email"] for r in recipients[:5]]})

    key = require_env("EMAIL_API_KEY")
    sender = require_env("EMAIL_FROM")
    sent, failed = 0, []
    for props in recipients:
        body, link = render(template, props, rules["postal_address"])
        payload = {"from": sender, "to": [props["email"]], "subject": args.subject, "html": body,
                   "headers": {"List-Unsubscribe": f"<{link}>"},
                   "tags": [{"name": "campaign", "value": args.campaign}]}
        try:
            http("POST", "https://api.resend.com/emails", headers={"Authorization": f"Bearer {key}"}, json_body=payload)
        except ApiError as err:
            failed.append({"to": props["email"], "error": f"{err.status}: {err.body[:120]}"})
            continue
        log_action("email", "send", {"campaign": args.campaign, "to": props["email"].lower(),
                                     "subject": args.subject, "hash": content_hash, "test": args.test})
        sent += 1
        time.sleep(0.6)  # stay under the provider's rate limit
    result = {"campaign": args.campaign, "test": args.test, "sent": sent, "failed": failed}
    if not args.test:
        result["skipped"] = skipped
    out(result)
    if failed:
        raise SystemExit(1)


def cmd_stats(_args):
    per_campaign = collections.Counter()
    tests = collections.Counter()
    for entry in sent_entries():
        (tests if entry["detail"]["test"] else per_campaign)[entry["detail"]["campaign"]] += 1
    out({"sent": dict(per_campaign), "test_sends": dict(tests)})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("send")
    p.add_argument("--campaign", required=True); p.add_argument("--subject", required=True)
    p.add_argument("--html", required=True, help="path to the HTML file")
    p.add_argument("--where", nargs="*", help="HubSpot filters prop=value (all must match)")
    p.add_argument("--test", action="store_true", help="send only to the test recipients")
    p.add_argument("--dry-run", action="store_true", help="show who would be mailed, send nothing")
    p.set_defaults(fn=cmd_send)
    sub.add_parser("stats").set_defaults(fn=cmd_stats)
    args = parser.parse_args()
    try:
        args.fn(args)
    except ApiError as err:
        die(f"API {err.status}: {err.body[:500]}")


if __name__ == "__main__":
    main()
