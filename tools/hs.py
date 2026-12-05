#!/usr/bin/env python3
"""HubSpot CLI for the agency. Uses the date-based REST API with a service key.

Examples:
  python3 tools/hs.py doctor
  python3 tools/hs.py setup-properties
  python3 tools/hs.py contact-upsert --email a@b.com firstname=Ada city=Milano
  python3 tools/hs.py contact-search --where agency_opt_in=true --props email,city
  python3 tools/hs.py list-create "Past attendees - Club X"
  python3 tools/hs.py list-add 123 --emails a@b.com,c@d.com
  python3 tools/hs.py deal-create --email a@b.com --name "2x Standard - Event" --amount 30
  python3 tools/hs.py opt-out --email a@b.com
"""
import argparse
import os

from _common import ApiError, die, guardrails, http, log_action, out, parse_kv, require_env

BASE = "https://api.hubapi.com"
VERSION = os.environ.get("HUBSPOT_API_VERSION", "2026-09")

# The agency's custom contact properties. Free allows 10 in total; keep this list at or below that.
AGENCY_PROPERTIES = [
    ("agency_opt_in", "Marketing opt-in", "bool"),
    ("agency_age_confirmed", "Age confirmed (legal age)", "bool"),
    ("agency_favorite_club", "Favorite club", "string"),
    ("agency_favorite_genre", "Favorite genre", "string"),
    ("agency_tickets_bought", "Tickets bought (total)", "number"),
    ("agency_total_spent", "Total spent", "number"),
    ("agency_last_event", "Last event attended", "string"),
    ("agency_last_purchase_date", "Last purchase date", "date"),
]
DEFAULT_PROPS = "email,firstname,lastname,city,country,hs_email_optout," + ",".join(p[0] for p in AGENCY_PROPERTIES)


def call(method, path, **kwargs):
    token = require_env("HUBSPOT_ACCESS_TOKEN")
    return http(method, BASE + path, headers={"Authorization": f"Bearer {token}"}, **kwargs)


def objects(kind):
    return f"/crm/objects/{VERSION}/{kind}"


def find_contact(email, props=DEFAULT_PROPS):
    body = {"filterGroups": [{"filters": [{"propertyName": "email", "operator": "EQ", "value": email}]}],
            "properties": props.split(","), "limit": 1}
    results = call("POST", objects("contacts") + "/search", json_body=body).get("results", [])
    return results[0] if results else None


def search_contacts(where, props=DEFAULT_PROPS, limit=None):
    """where: {'prop': 'value'} (all must match). Pages through every result."""
    filters = [{"propertyName": k, "operator": "EQ", "value": v} for k, v in where.items()]
    body = {"properties": props.split(","), "limit": 200}
    if filters:
        body["filterGroups"] = [{"filters": filters}]
    found, after = [], None
    while True:
        if after:
            body["after"] = after
        page = call("POST", objects("contacts") + "/search", json_body=body)
        found.extend(page.get("results", []))
        after = page.get("paging", {}).get("next", {}).get("after")
        if not after or (limit and len(found) >= limit):
            break
    return found[:limit] if limit else found


def upsert_contact(email, properties):
    existing = find_contact(email, "email")
    if existing:
        result = call("PATCH", f"{objects('contacts')}/{existing['id']}", json_body={"properties": properties})
        log_action("hubspot", "contact.update", {"id": existing["id"], "properties": sorted(properties)})
    else:
        result = call("POST", objects("contacts"), json_body={"properties": dict(properties, email=email)})
        log_action("hubspot", "contact.create", {"id": result["id"], "properties": sorted(properties)})
    return result


def create_deal(email, name, amount, extra=None):
    contact = find_contact(email, "email") or die(f"no contact with email {email}")
    labels = call("GET", f"/crm/associations/{VERSION}/deals/contacts/labels").get("results", [])
    type_id = next((l["typeId"] for l in labels if l.get("category") == "HUBSPOT_DEFINED" and not l.get("label")), None)
    if type_id is None:
        die("could not find the default deal-to-contact association type")
    properties = dict(extra or {}, dealname=name, amount=str(amount))
    body = {"properties": properties, "associations": [{
        "to": {"id": contact["id"]},
        "types": [{"associationCategory": "HUBSPOT_DEFINED", "associationTypeId": type_id}]}]}
    deal = call("POST", objects("deals"), json_body=body)
    log_action("hubspot", "deal.create", {"id": deal["id"], "contact": contact["id"], "amount": amount})
    return deal


def cmd_doctor(_args):
    report = {"api_version": VERSION}
    checks = {
        "account": ("GET", f"/account-info/{VERSION}/details", None),
        "contacts_read": ("POST", objects("contacts") + "/search", {"limit": 1}),
        "properties_read": ("GET", f"/crm/properties/{VERSION}/contacts", None),
        "lists_read": ("POST", f"/crm/lists/{VERSION}/search", {"count": 1}),
        "deals_read": ("POST", objects("deals") + "/search", {"limit": 1}),
    }
    for name, (method, path, body) in checks.items():
        try:
            result = call(method, path, json_body=body)
            report[name] = "ok"
            if name == "account":
                report["account_detail"] = {k: result.get(k) for k in ("portalId", "accountType", "timeZone", "companyCurrency")}
            if name == "contacts_read":
                report["contacts_total"] = result.get("total")
            if name == "properties_read":
                names = {p["name"] for p in result.get("results", [])}
                report["agency_properties_missing"] = [p[0] for p in AGENCY_PROPERTIES if p[0] not in names]
        except ApiError as err:
            report[name] = f"FAILED ({err.status}): {err.body[:200]}"
    out(report)
    if any(str(v).startswith("FAILED") for v in report.values()):
        raise SystemExit(1)


def cmd_setup_properties(_args):
    existing = {p["name"] for p in call("GET", f"/crm/properties/{VERSION}/contacts").get("results", [])}
    kinds = {"bool": ("enumeration", "booleancheckbox"), "string": ("string", "text"),
             "number": ("number", "number"), "date": ("date", "date")}
    created = []
    for name, label, kind in AGENCY_PROPERTIES:
        if name in existing:
            continue
        ptype, field = kinds[kind]
        body = {"name": name, "label": label, "groupName": "contactinformation", "type": ptype, "fieldType": field}
        if kind == "bool":
            body["options"] = [{"label": "Yes", "value": "true"}, {"label": "No", "value": "false"}]
        call("POST", f"/crm/properties/{VERSION}/contacts", json_body=body)
        log_action("hubspot", "property.create", {"name": name})
        created.append(name)
    out({"created": created, "already_present": [p[0] for p in AGENCY_PROPERTIES if p[0] in existing]})


def cmd_contact_upsert(args):
    out(upsert_contact(args.email, parse_kv(args.properties)))


def cmd_contact_get(args):
    out(find_contact(args.email, args.props) or die(f"no contact with email {args.email}"))


def cmd_contact_search(args):
    results = search_contacts(parse_kv(args.where), args.props, args.limit)
    out({"count": len(results), "results": results})


def cmd_contact_delete(args):
    if not guardrails()["safety"]["allow_deletes"]:
        die("deletes are disabled in config/guardrails.yml (safety.allow_deletes). Ask the owner.")
    contact = find_contact(args.email, "email") or die(f"no contact with email {args.email}")
    call("DELETE", f"{objects('contacts')}/{contact['id']}")
    log_action("hubspot", "contact.delete", {"id": contact["id"]})
    out({"deleted": contact["id"]})


def cmd_opt_out(args):
    """Record that a person wants no more marketing (personal offers, later in-app notifications).
    Permanent unless they opt in again themselves. We send no e-mail; the address only identifies the contact."""
    out(upsert_contact(args.email, {"agency_opt_in": "false"}))


def cmd_list_create(args):
    body = {"name": args.name, "objectTypeId": "0-1", "processingType": "MANUAL"}
    result = call("POST", f"/crm/lists/{VERSION}/", json_body=body)
    log_action("hubspot", "list.create", {"name": args.name})
    out(result)


def cmd_list_search(args):
    out(call("POST", f"/crm/lists/{VERSION}/search", json_body={"query": args.query or "", "count": 100}))


def cmd_list_add(args):
    ids = []
    for email in args.emails.split(","):
        contact = find_contact(email.strip(), "email") or die(f"no contact with email {email}")
        ids.append(contact["id"])
    result = call("PUT", f"/crm/lists/{VERSION}/{args.list_id}/memberships/add", json_body=ids)
    log_action("hubspot", "list.add", {"list": args.list_id, "count": len(ids)})
    out(result)


def cmd_list_members(args):
    out(call("GET", f"/crm/lists/{VERSION}/{args.list_id}/memberships", params={"limit": 250}))


def cmd_deal_create(args):
    out(create_deal(args.email, args.name, args.amount, parse_kv(args.properties)))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("doctor", help="check the token and what the account allows").set_defaults(fn=cmd_doctor)
    sub.add_parser("setup-properties", help="create the agency's contact properties").set_defaults(fn=cmd_setup_properties)

    p = sub.add_parser("contact-upsert"); p.add_argument("--email", required=True)
    p.add_argument("properties", nargs="*", help="key=value"); p.set_defaults(fn=cmd_contact_upsert)
    p = sub.add_parser("contact-get"); p.add_argument("--email", required=True)
    p.add_argument("--props", default=DEFAULT_PROPS); p.set_defaults(fn=cmd_contact_get)
    p = sub.add_parser("contact-search"); p.add_argument("--where", nargs="*", help="prop=value, all must match")
    p.add_argument("--props", default=DEFAULT_PROPS); p.add_argument("--limit", type=int); p.set_defaults(fn=cmd_contact_search)
    p = sub.add_parser("contact-delete"); p.add_argument("--email", required=True); p.set_defaults(fn=cmd_contact_delete)
    p = sub.add_parser("opt-out"); p.add_argument("--email", required=True); p.set_defaults(fn=cmd_opt_out)

    p = sub.add_parser("list-create"); p.add_argument("name"); p.set_defaults(fn=cmd_list_create)
    p = sub.add_parser("list-search"); p.add_argument("query", nargs="?"); p.set_defaults(fn=cmd_list_search)
    p = sub.add_parser("list-add"); p.add_argument("list_id"); p.add_argument("--emails", required=True)
    p.set_defaults(fn=cmd_list_add)
    p = sub.add_parser("list-members"); p.add_argument("list_id"); p.set_defaults(fn=cmd_list_members)

    p = sub.add_parser("deal-create"); p.add_argument("--email", required=True); p.add_argument("--name", required=True)
    p.add_argument("--amount", required=True, type=float); p.add_argument("properties", nargs="*", help="key=value")
    p.set_defaults(fn=cmd_deal_create)

    args = parser.parse_args()
    try:
        args.fn(args)
    except ApiError as err:
        die(f"HubSpot API {err.status}: {err.body[:500]}")


if __name__ == "__main__":
    main()
