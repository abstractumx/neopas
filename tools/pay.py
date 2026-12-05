#!/usr/bin/env python3
"""Stripe CLI for the agency (Connect: each club is a connected account).

Prices are never typed here: they come from knowledge/events/. Checkout sessions are
created by the website; this tool onboards clubs, publishes clubs/events to the site,
creates promo codes within the cap, and reads payments.

Examples:
  python3 tools/pay.py setup                          # guided Stripe setup: what is done, what to do next
  python3 tools/pay.py setup --copy-key               # give the site the keys from .env (values never shown)
  python3 tools/pay.py doctor
  python3 tools/pay.py club-onboard club-slug        # prints the Stripe onboarding link to send the club
  python3 tools/pay.py club-status club-slug
  python3 tools/pay.py publish                        # push clubs + events to the website
  python3 tools/pay.py promo-create --code EARLY10 --percent 10 --max-uses 100 --expires 2027-01-31
  python3 tools/pay.py payments --days 7

Trying payments in test mode on this computer (refused with a live key):
  python3 tools/pay.py demo-venue                     # a test payout account for the preview's sample venues
  python3 tools/pay.py demo-venue --status
  python3 tools/pay.py listen                         # pass Stripe's payment confirmations on to the local site
"""
import argparse
import datetime
import json
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

import knowledge
from _common import ROOT, ApiError, die, guardrails, http, load_env, log_action, out, require_env

BASE = "https://api.stripe.com/v1"
STATE_PATH = os.path.join(ROOT, "config", "stripe_state.json")


def call(method, path, form=None, params=None):
    key = require_env("STRIPE_KEY")
    return http(method, BASE + path, headers={"Authorization": f"Bearer {key}"}, form=form, params=params)


def load_state():
    if os.path.exists(STATE_PATH):
        with open(STATE_PATH) as fh:
            return json.load(fh)
    return {"clubs": {}}


def save_state(state):
    with open(STATE_PATH, "w") as fh:
        json.dump(state, fh, indent=2)


def is_live():
    return require_env("STRIPE_KEY").split("_")[1:2] == ["live"]


def paid_sessions(since_ts):
    """All completed, paid Checkout sessions created after since_ts (unix seconds)."""
    sessions, after = [], None
    while True:
        params = {"limit": 100, "status": "complete", "created[gte]": int(since_ts)}
        if after:
            params["starting_after"] = after
        page = call("GET", "/checkout/sessions", params=params)
        sessions.extend(s for s in page["data"] if s.get("payment_status") == "paid")
        if not page.get("has_more") or not page["data"]:
            return sessions
        after = page["data"][-1]["id"]


def cmd_doctor(_args):
    report = {"mode": "LIVE" if is_live() else "test"}
    for name, path in (("balance_read", "/balance"), ("sessions_read", "/checkout/sessions?limit=1"),
                       ("connect_accounts_read", "/accounts?limit=1")):
        try:
            call("GET", path)
            report[name] = "ok"
        except ApiError as err:
            report[name] = f"FAILED ({err.status}): {err.body[:160]}"
    try:
        account = call("GET", "/account")
        report["account_country"] = account.get("country")          # also the country Apple Pay must be told
        report["account_charges_enabled"] = account.get("charges_enabled")
    except ApiError as err:
        report["account_read"] = f"FAILED ({err.status}): {err.body[:160]}"
    state = load_state()
    report["demo_venue"] = state.get("demo_account")
    report["clubs_onboarded"] = sorted(state["clubs"])
    report["clubs_missing_stripe_account"] = sorted(set(knowledge.clubs()) - set(state["clubs"]))
    out(report)
    if any(str(v).startswith("FAILED") for v in report.values()):
        raise SystemExit(1)


def cmd_club_onboard(args):
    club = knowledge.clubs().get(args.club) or die(f"no club file knowledge/clubs/{args.club}.md")
    site = require_env("SITE_URL").rstrip("/")
    state = load_state()
    account_id = state["clubs"].get(args.club)
    if not account_id:
        form = {"type": "express", "capabilities[transfers][requested]": "true",
                "business_profile[name]": club["name"], "metadata[club]": args.club}
        if club.get("contact_email"):
            form["email"] = club["contact_email"]
        if club.get("country"):
            form["country"] = club["country"]
        account_id = call("POST", "/accounts", form=form)["id"]
        state["clubs"][args.club] = account_id
        save_state(state)
        log_action("stripe", "account.create", {"club": args.club, "account": account_id})
    link = call("POST", "/account_links", form={"account": account_id, "type": "account_onboarding",
                                                 "refresh_url": site + "/", "return_url": site + "/"})
    out({"club": args.club, "stripe_account": account_id, "onboarding_url": link["url"],
         "note": "Send this link to the club. It expires in a few minutes; rerun to get a fresh one."})


def cmd_club_status(args):
    account_id = load_state()["clubs"].get(args.club) or die(f"club '{args.club}' has no Stripe account yet (run club-onboard)")
    account = call("GET", f"/accounts/{account_id}")
    out({"club": args.club, "stripe_account": account_id,
         "details_submitted": account.get("details_submitted"),
         "transfers": (account.get("capabilities") or {}).get("transfers"),
         "payouts_enabled": account.get("payouts_enabled"),
         "still_needed": (account.get("requirements") or {}).get("currently_due", [])})


def cmd_demo_venue(args):
    """A payout account for trying payments: the preview's invented sample venues are paid into it.

    Test mode only. It is not a venue: nothing is written to knowledge/ and nothing is published.
    """
    if is_live():
        die("demo-venue refused: STRIPE_KEY is a live key. The demo venue exists only in test mode.")
    state = load_state()
    account_id = state.get("demo_account")
    if args.status:
        account_id or die("no demo venue yet (run: python3 tools/pay.py demo-venue)")
        account = call("GET", f"/accounts/{account_id}")
        transfers = (account.get("capabilities") or {}).get("transfers")
        return out({"stripe_account": account_id, "details_submitted": account.get("details_submitted"),
                    "transfers": transfers, "ready": transfers == "active",
                    "still_needed": (account.get("requirements") or {}).get("currently_due", [])})
    if not account_id:
        country = args.country or call("GET", "/account").get("country")
        try:
            account_id = call("POST", "/accounts", form={
                "type": "express", "country": country, "capabilities[transfers][requested]": "true",
                "business_profile[name]": "NEOPAS demo venue (test)", "metadata[purpose]": "demo"})["id"]
        except ApiError as err:
            if "signed up for Connect" in err.body:
                state["connect_signup_needed"] = True
                save_state(state)
                die("Stripe refused: Connect's sign-up is not finished on this Stripe account, so no venue account can be "
                    f"created. Finish it in the dashboard (Connect → Get started), then run this again: https://dashboard.stripe.com/connect")
            raise
        state.pop("connect_signup_needed", None)
        state["demo_account"] = account_id
        save_state(state)
        log_action("stripe", "account.create", {"purpose": "demo venue (test mode)", "account": account_id})
    load_env()
    site = (os.environ.get("SITE_URL") or "http://localhost:3100").rstrip("/")
    link = call("POST", "/account_links", form={"account": account_id, "type": "account_onboarding",
                                                 "refresh_url": site + "/", "return_url": site + "/"})
    out({"stripe_account": account_id, "onboarding_url": link["url"],
         "note": "Open the link and fill the form with Stripe's test values. It expires in a few minutes; rerun for a fresh one. "
                 "Then: python3 tools/pay.py demo-venue --status"})


LISTEN_EVENTS = ("checkout.session.completed", "checkout.session.async_payment_succeeded",
                 "checkout.session.async_payment_failed", "checkout.session.expired",
                 "payment_intent.succeeded", "payment_intent.canceled")


def set_site_env(name, value):
    """Set one line of website/.env.local without showing the value."""
    path = os.path.join(ROOT, "website", ".env.local")
    lines = open(path).read().splitlines() if os.path.exists(path) else []
    kept = [line for line in lines if not line.startswith(name + "=")]
    at = next((i for i, line in enumerate(lines) if line.startswith(name + "=")), len(kept))
    kept.insert(min(at, len(kept)), f"{name}={value}")
    with open(path, "w") as fh:
        fh.write("\n".join(kept) + "\n")


def cmd_listen(args):
    """Pass Stripe's test-mode payment events on to the site running on this computer.

    Stripe cannot call a computer at home, so its own helper (`stripe`, logged in once by the owner
    with `stripe login`) fetches the events and hands them to the site. Runs until stopped.
    """
    exe = shutil.which("stripe") or die("Stripe's helper is not installed. Run: brew install stripe/stripe-cli/stripe")
    if urllib.parse.urlparse(args.to).hostname not in ("localhost", "127.0.0.1"):
        die("listen refused: it only forwards to a site on this computer (http://localhost:...).")
    load_env()
    key = os.environ.get("STRIPE_KEY", "")
    env = dict(os.environ)
    if key:
        # The helper uses the agency's test key (passed in its environment, never printed): no `stripe login`.
        if _key_kind(key)[1] != "test":
            die("listen refused: STRIPE_KEY is not a test key. The local listener is for test mode only.")
        env["STRIPE_API_KEY"] = key
    probe = subprocess.run([exe, "listen", "--print-secret"], capture_output=True, text=True, timeout=120, env=env)
    secret = probe.stdout.strip().splitlines()[-1] if probe.stdout.strip() else ""
    if probe.returncode != 0 or not secret.startswith("whsec_"):
        die("Stripe's helper is not logged in or could not reach Stripe. Run: stripe login   (" + probe.stderr.strip()[:200] + ")")
    set_site_env("STRIPE_WEBHOOK_SECRET", secret)
    log_action("stripe", "webhook.listen", {"forward_to": args.to, "mode": "test"})
    print(f"Signing secret saved to website/.env.local (restart the site once). Forwarding test events to {args.to} ...", flush=True)
    os.execve(exe, [exe, "listen", "--forward-to", args.to, "--events", ",".join(LISTEN_EVENTS)], env)


# ---- Guided Stripe setup ------------------------------------------------------------------
# One checklist from "nothing connected" to "selling for real". Each step checks itself, says
# why it matters, what to do and which Stripe page to open. Values of keys are never printed.

def _site_url():
    load_env()
    return (os.environ.get("SITE_URL") or "http://localhost:3100").rstrip("/")


def _site_env_set():
    """Names of the variables website/.env.local sets to a non-empty value (never the values)."""
    path = os.path.join(ROOT, "website", ".env.local")
    names = set()
    if os.path.exists(path):
        for line in open(path).read().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                key, value = line.split("=", 1)
                if value.strip().strip('"').strip("'"):
                    names.add(key.strip())
    return names


def _site_payments():
    try:
        return http("GET", _site_url() + "/api/v1/payments")["data"]
    except (ApiError, KeyError, TypeError):
        return None


def _webhook_state():
    """'set' if the site verifies Stripe's signature, 'missing' if it has no signing secret, None if unreachable."""
    try:
        http("POST", _site_url() + "/api/stripe/webhook", json_body={})
        return "set"
    except ApiError as err:
        if err.status == 0:
            return None
        return "missing" if "not_configured" in err.body else "set"


def _key_kind(key):
    """What a Stripe key is, from its public prefix only: (kind, mode). The value itself is never shown.
    kind: none, secret (sk_), restricted (rk_), publishable (pk_) or unknown; mode: test, live or None."""
    if not key:
        return "none", None
    prefix, _, rest = key.partition("_")
    mode = rest.split("_", 1)[0]
    kinds = {"sk": "secret", "rk": "restricted", "pk": "publishable"}
    if prefix not in kinds or mode not in ("test", "live"):
        return "unknown", None
    return kinds[prefix], mode


def _setup_steps(key_mode, allow_live=False):
    """Runs every check in order. A step whose prerequisite is not green waits."""
    load_env()
    key = os.environ.get("STRIPE_KEY", "")
    root_pk = os.environ.get("STRIPE_PUBLISHABLE_KEY", "").strip()
    site_env = _site_env_set()
    steps, account = [], None
    kind, kmode = _key_kind(key)
    put_secret = ("In the Stripe dashboard switch on Test mode (toggle at the top), open Developers → API keys, press Reveal on "
                  "the Secret key (sk_test_…) and paste it into .env at the project root as STRIPE_KEY=sk_test_…  "
                  "The publishable key (pk_test_…) goes on its own line: STRIPE_PUBLISHABLE_KEY=pk_test_…  "
                  "Paste them yourself: agents never read .env, and never paste the secret key in the chat.")

    def step(id_, title, status, detail, do, links):
        steps.append({"id": id_, "title": title, "status": status, "detail": detail, "do": do, "links": links})
        return status == "ok"

    # 1. The agency's own key.
    if not key:
        ok_key = step("key", "Stripe key for the agency tools", "todo", "STRIPE_KEY is not in .env yet.",
                      "Stripe → Developers → API keys, in TEST mode: copy the Secret key (sk_test_…) and paste it into the .env file "
                      "at the project root as STRIPE_KEY=sk_test_…  Paste it yourself: agents never read .env, and never paste it in the chat.",
                      ["https://dashboard.stripe.com/test/apikeys"])
    elif kind == "publishable":
        ok_key = step("key", "Stripe key for the agency tools", "todo",
                      f"STRIPE_KEY holds the publishable key (pk_{kmode}_…). That one is public: it only opens Stripe's payment "
                      "screen in the app and cannot charge or pay venues. STRIPE_KEY needs the Secret key.",
                      put_secret, ["https://dashboard.stripe.com/test/apikeys"])
    elif kind == "unknown":
        ok_key = step("key", "Stripe key for the agency tools", "todo",
                      "STRIPE_KEY does not look like a Stripe key (it should start with sk_test_).",
                      put_secret, ["https://dashboard.stripe.com/test/apikeys"])
    elif kmode == "live" and not allow_live:
        ok_key = step("key", "Stripe key for the agency tools", "todo",
                      f"STRIPE_KEY is a LIVE {kind} key. Setup runs in test mode first, so nothing real is charged; "
                      "the live key comes back at step 8, when the owner decides to sell for real.",
                      put_secret, ["https://dashboard.stripe.com/test/apikeys"])
    else:
        try:
            account = call("GET", "/account")
            mode = "LIVE" if is_live() else "test"
            ok_key = step("key", "Stripe key for the agency tools", "ok",
                          f"{mode} key for {account.get('settings', {}).get('dashboard', {}).get('display_name') or account.get('id')} ({account.get('country')}).",
                          "", [])
        except ApiError as err:
            why = ("Stripe does not recognise it: copied in part, or deleted (401)." if err.status == 401 else
                   "This restricted key may not read the account: use the Secret key (403)." if kind == "restricted" else
                   f"Stripe refused the key ({err.status}).")
            ok_key = step("key", "Stripe key for the agency tools", "todo", why, put_secret,
                          ["https://dashboard.stripe.com/test/apikeys"])

    # 2. Connect: venues are connected accounts; NEOPAS takes the payment, pays the venue and keeps the commission.
    connect_do = ("Stripe → Connect → Get started. Choose: platform/marketplace; venues get Express accounts; NEOPAS collects the "
                  "payment and pays out the venue (destination charges, commission kept as an application fee). Then fill the "
                  "platform profile.")
    connect_links = ["https://dashboard.stripe.com/test/connect/accounts/overview", "https://dashboard.stripe.com/settings/connect/platform-profile"]
    if not ok_key:
        ok_connect = step("connect", "Connect (pay venues, keep the commission)", "waiting", "Needs step 1.", connect_do, connect_links)
    else:
        try:
            listed = call("GET", "/accounts", params={"limit": 1}).get("data") or []
            if not listed and load_state().get("connect_signup_needed"):
                raise ApiError(400, "Stripe refused to create a venue account: Connect's sign-up is not finished")
            ok_connect = step("connect", "Connect (pay venues, keep the commission)", "ok",
                              "Venue accounts exist." if listed else "Stripe lets this account manage venue accounts (confirmed when the first one is created, step 5).", "", [])
        except ApiError as err:
            ok_connect = step("connect", "Connect (pay venues, keep the commission)", "todo",
                              f"Connect is not enabled yet ({err.status}).", connect_do, connect_links)

    # 3. The website's keys.
    site_do = ("Run: python3 tools/pay.py setup --copy-key  (copies STRIPE_KEY and STRIPE_PUBLISHABLE_KEY from .env into "
               "website/.env.local without showing them), then restart the site."
               if root_pk else
               "Put the publishable key (pk_test_…, same API keys page) in .env as STRIPE_PUBLISHABLE_KEY=pk_test_…, or pass it: "
               "python3 tools/pay.py setup --copy-key --publishable-key pk_test_…  Then restart the site.")
    pay = _site_payments()
    has_pk = "STRIPE_PUBLISHABLE_KEY" in site_env
    if pay is None:
        ok_site = step("site_keys", "Website can take payments", "todo", f"The site at {_site_url()} does not answer. Start it first.", site_do, [])
    elif pay.get("checkout_page") and has_pk:
        ok_site = step("site_keys", "Website can take payments", "ok", "Secret and publishable keys are set on the site.", "", [])
    else:
        missing = [n for n, ok in (("STRIPE_SECRET_KEY", pay.get("checkout_page")), ("STRIPE_PUBLISHABLE_KEY", has_pk)) if not ok]
        ok_site = step("site_keys", "Website can take payments", "todo" if ok_key else "waiting",
                       "Missing on the site: " + ", ".join(missing) + ".", site_do, ["https://dashboard.stripe.com/test/apikeys"])

    # 4. Webhook: how Stripe tells the site that the money arrived (tickets are issued then, not before).
    local = urllib.parse.urlparse(_site_url()).hostname in ("localhost", "127.0.0.1") or _site_url().endswith(".local:3100")
    hook = _webhook_state()
    listening = subprocess.run(["pgrep", "-f", "stripe listen"], capture_output=True).returncode == 0
    hook_do = ("On this Mac: brew install stripe/stripe-cli/stripe, then stripe login (once), then keep "
               "python3 tools/pay.py listen running (an agent can start it in the background). "
               f"On the public site: Stripe → Developers → Webhooks → add {_site_url()}/api/stripe/webhook with the events "
               + ", ".join(LISTEN_EVENTS) + ", and put its signing secret in the site's STRIPE_WEBHOOK_SECRET.")
    if hook == "set" and (listening or not local):
        ok_hook = step("webhook", "Payment confirmations reach the site (webhook)", "ok",
                       "The site checks Stripe's signature" + (" and the local listener is running." if local else "."), "", [])
    else:
        why = "The site has no signing secret yet." if hook == "missing" else ("The site does not answer." if hook is None else "The local listener (pay.py listen) is not running.")
        ok_hook = step("webhook", "Payment confirmations reach the site (webhook)", "todo" if ok_site else "waiting", why, hook_do,
                       ["https://dashboard.stripe.com/test/webhooks", "https://docs.stripe.com/stripe-cli"])

    # 5. A test venue account, so the sample venues can be paid.
    demo = load_state().get("demo_account")
    demo_do = ("Run: python3 tools/pay.py demo-venue, open the link and fill it with Stripe's test values (test phone and "
               "SMS code 000000, test bank account), then python3 tools/pay.py demo-venue --status. Then give the sample "
               "venues this account: stop the site, run  SEED_STRIPE_ACCOUNT=<the acct_ id> npm run seed  in website/, start "
               "the site again and run  python3 tools/pay.py publish --only discover passes.")
    demo_links = ["https://docs.stripe.com/connect/testing"]
    if not ok_connect:
        ok_demo = step("demo_venue", "Test venue payout account", "waiting", "Needs step 2.", demo_do, demo_links)
    elif key_mode == "live":
        ok_demo = step("demo_venue", "Test venue payout account", "ok", "Not needed with a live key: real venues use club-onboard.", "", [])
    elif not demo:
        ok_demo = step("demo_venue", "Test venue payout account", "todo", "No test venue account yet.", demo_do, demo_links)
    else:
        try:
            acct = call("GET", f"/accounts/{demo}")
            ready = (acct.get("capabilities") or {}).get("transfers") == "active"
            ok_demo = step("demo_venue", "Test venue payout account", "ok" if ready else "todo",
                           f"{demo}: " + ("ready to receive payouts." if ready else "onboarding not finished."), "" if ready else demo_do, [] if ready else demo_links)
        except ApiError as err:
            ok_demo = step("demo_venue", "Test venue payout account", "todo", f"Stripe does not know {demo} ({err.status}).", demo_do, demo_links)

    # 6. One test purchase all the way: payment → webhook → tickets with QR.
    buy_do = ("In the app (or on the site) buy a ticket and pay with the test card 4242 4242 4242 4242, any future date, any "
              "CVC. The ticket with its QR code must then appear under Tickets, in the app and on the site.")
    if not (ok_site and ok_hook and ok_demo):
        step("test_purchase", "A test purchase goes all the way through", "waiting", "Needs steps 3, 4 and 5.", buy_do, ["https://docs.stripe.com/testing#cards"])
        ok_buy = False
    else:
        count = len(paid_sessions(time.time() - 30 * 86400))
        ok_buy = step("test_purchase", "A test purchase goes all the way through", "ok" if count else "todo",
                      f"{count} paid checkout(s) in the last 30 days." if count else "No paid checkout yet.", "" if count else buy_do,
                      [] if count else ["https://docs.stripe.com/testing#cards"])

    # 7. Apple Pay in the app (optional for selling, recommended).
    ap_do = ("Follow iphone-app/README.md, section Apple Pay: a Merchant ID at Apple, the iOS certificate exchanged in "
             "Stripe (Settings → Payment methods → Apple Pay), APPLE_PAY_MERCHANT_ID in website/.env.local, and the Apple Pay "
             "capability in Xcode.")
    ap = (pay or {}).get("apple_pay")
    step("apple_pay", "Apple Pay in the app (recommended)", "ok" if ap else ("todo" if ok_site else "waiting"),
         f"Merchant {ap['merchant_id']}." if ap else "Not set up.", "" if ap else ap_do,
         [] if ap else ["https://dashboard.stripe.com/settings/payment_methods", "https://developer.apple.com/account/resources/identifiers/list/merchant"])

    # 8. Live.
    live_do = ("Activate the Stripe account (business details and bank account), then: live keys in .env and on the site, a live "
               "webhook endpoint, and each real venue onboarded with python3 tools/pay.py club-onboard <venue> (only venues with "
               "reseller_agreement: yes).")
    if key_mode == "live" and account and account.get("charges_enabled"):
        step("live", "Selling for real (live mode)", "ok", "Live key and the account can take payments.", "", [])
    else:
        step("live", "Selling for real (live mode)", "todo" if ok_buy else "waiting",
             "Only after a test purchase works end to end." if not ok_buy else "Everything works in test mode.", live_do,
             ["https://dashboard.stripe.com/account/onboarding"])
    return steps


def cmd_setup(args):
    """The guided path to connect Stripe: checks each step and says what to do next, with the Stripe link."""
    load_env()
    key = os.environ.get("STRIPE_KEY", "")
    kind, kmode = _key_kind(key)
    mode = kmode or ("none" if not key else "test")
    if args.copy_key or args.publishable_key:
        # The publishable key: given on the command line, or from .env when copying.
        pk = (args.publishable_key or (os.environ.get("STRIPE_PUBLISHABLE_KEY", "") if args.copy_key else "")).strip()
        if args.copy_key:
            key or die("--copy-key: STRIPE_KEY is not in .env yet (step 1).")
            if kind not in ("secret", "restricted"):
                die("--copy-key refused: STRIPE_KEY holds " + ("the publishable key (pk_…)" if kind == "publishable" else "something that is not a Stripe secret key")
                    + ". Put the Secret key (sk_test_…) there first: see step 1.")
            if mode == "live" and not args.live:
                die("--copy-key refused: STRIPE_KEY is a live key. Finish every test step first; add --live only when the owner says so.")
        from_cli = bool(args.publishable_key)
        skipped_pk = None
        if pk:
            expected = "pk_live_" if mode == "live" else "pk_test_"
            if not pk.startswith(expected) and not from_cli and args.copy_key:
                # Card payments need only the secret key; the publishable key is for Apple Pay. Leave it out.
                pk_kind, pk_mode = _key_kind(pk)
                skipped_pk = f"a {pk_mode} {pk_kind} key" if pk_mode else "not a Stripe key"
                pk = ""
            elif not pk.startswith(expected):
                pk_kind, pk_mode = _key_kind(pk)
                found = (f"a {pk_mode} {pk_kind} key ({pk.split('_')[0]}_{pk_mode}_…)" if pk_mode else "not a Stripe key")
                die(f"The publishable key must start with {expected} to match the {mode if mode != 'none' else 'test'} secret key; "
                    f"STRIPE_PUBLISHABLE_KEY is {found}."
                    + (" Never give a secret key to the site's public side." if pk_kind in ("secret", "restricted") else "")
                    + (" Copy the Publishable key from the same page in Test mode: https://dashboard.stripe.com/test/apikeys" if mode == "test" else ""))
        if args.copy_key:
            set_site_env("STRIPE_SECRET_KEY", key)
        if pk:
            set_site_env("STRIPE_PUBLISHABLE_KEY", pk)
        log_action("site", "env.set", {"names": [n for n, on in (("STRIPE_SECRET_KEY", args.copy_key), ("STRIPE_PUBLISHABLE_KEY", bool(pk))) if on]})
        print("Saved to website/.env.local (values not shown). The site reloads it; restart it if payments still say not configured.\n")
        if skipped_pk:
            print(f"Not copied: STRIPE_PUBLISHABLE_KEY in .env is {skipped_pk}, not a {mode} publishable key ({'pk_live_' if mode == 'live' else 'pk_test_'}…). "
                  "Card payments work without it; Apple Pay waits until it is fixed (https://dashboard.stripe.com/test/apikeys).\n")
    steps = _setup_steps(mode, allow_live=args.live)
    if args.json:
        return out({"mode": mode, "steps": steps, "next": next((s["id"] for s in steps if s["status"] != "ok"), None)})
    marks = {"ok": "✓", "todo": "✗", "waiting": "·"}
    label = {"none": "no key yet", "publishable": "STRIPE_KEY holds the publishable key, not the secret one",
             "unknown": "STRIPE_KEY is not a Stripe key"}.get(kind, f"{mode} mode")
    print(f"Stripe setup — {label}\n")
    nxt = next((s for s in steps if s["status"] == "todo"), None)
    for i, s in enumerate(steps, 1):
        print(f"  {marks[s['status']]} {i}. {s['title']}" + ("   ← next" if s is nxt else ""))
    if nxt:
        print(f"\nNext — {steps.index(nxt) + 1}. {nxt['title']}\n  Now: {nxt['detail']}\n  Do:  {nxt['do']}")
        for link in nxt["links"]:
            print(f"  Open: {link}")
    else:
        print("\nAll steps are green.")

def upload_image(site, token, path, uploaded):
    """Send one poster picture to the site (POST /api/admin/media) and return its media id.

    The site keeps each picture once (the id is the hash of its bytes), so re-sending is harmless;
    within one run the same file is sent once."""
    if path not in uploaded:
        with open(path, "rb") as fh:
            data = fh.read()
        request = urllib.request.Request(site + "/api/admin/media", data=data, method="POST", headers={
            "Authorization": f"Bearer {token}", "Content-Type": "application/octet-stream", "User-Agent": "agency-tools/1.0"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                uploaded[path] = json.loads(response.read().decode())["id"]
        except urllib.error.HTTPError as err:
            raise ApiError(err.code, f"{os.path.relpath(path, ROOT)}: " + err.read().decode(errors="replace")) from None
        except urllib.error.URLError as err:
            raise ApiError(0, f"network error: {err.reason}") from None
    return uploaded[path]


def cmd_publish(args):
    """Push clubs and events from knowledge/ to the website (POST /api/admin/sync)."""
    load_env()
    site = require_env("SITE_URL").rstrip("/")
    token = require_env("SITE_ADMIN_TOKEN")
    state = load_state()
    all_clubs = knowledge.clubs()
    no_agreement = sorted(slug for slug, c in all_clubs.items() if c.get("reseller_agreement") is not True)
    clubs = [{"slug": slug, "name": c["name"], "city": c["city"], "address": c.get("address", ""),
              "genres": c.get("genres", ""), "commission_percent": c["commission_percent"],
              "type": c["type"], "country": c.get("country"), "timezone": c["timezone"],
              "currency": c["currency"], "latitude": c.get("latitude"), "longitude": c.get("longitude"),
              "pass_accepted": c["pass_accepted"], "pass_fee_percent": float(c["pass_fee_percent"]),
              "image": c["image_path"],  # a file path until uploaded below, then the site's media id
              "stripe_account": state["clubs"].get(slug)} for slug, c in all_clubs.items() if slug not in no_agreement]
    events = [{"slug": slug, "club": e["club"], "title": e["title"], "date": e["date"].isoformat(),
               "end_date": e["end_date"].isoformat() if e.get("end_date") else None,
               "doors": str(e.get("doors", "")), "min_age": e["min_age"], "lineup": e.get("lineup", ""),
               "pass_seats": int(e["pass_seats"]), "pass_ticket_type": e["pass_ticket_type"],
               "description": e["description"],
               "early_opens_at": e["early_opens_at"], "public_sale_at": e["public_sale_at"],
               "audience_age": e["audience_age"], "audience_style": e["audience_style"],
               "image": e["image_path"], "soundcloud_url": e["soundcloud_url"],
               "ticket_types": [{"id": t["id"], "name": t["name"], "price": float(t["price"]),
                                 "capacity": int(t["capacity"]), "early_bird": t["early_bird"],
                                 "commission_percent": t["commission_percent"]} for t in e["ticket_types"]]}
              for slug, e in knowledge.events().items() if e["club"] not in no_agreement]
    discover = knowledge.discover_listings({c["name"].strip().lower() for c in all_clubs.values()})
    pass_cfg = knowledge.passes()
    payload = {"clubs": clubs, "events": events, "discover": discover,
               "passes": {"enabled": bool(pass_cfg.get("enabled")), "currency": pass_cfg["currency"],
                          "plans": [{"id": p["id"], "name": p["name"],
                                     **({"lifetime": True} if p["lifetime"] else {"months": int(p["months"])}),
                                     "price": float(p["price"]) if p.get("price") is not None else None,
                                     "events_per_month": int(p["events_per_month"])} for p in pass_cfg["plans"]]}}
    if args.only:
        # Keys left out are not touched by the site; empty clubs/events upsert nothing.
        payload = {"clubs": clubs if "clubs" in args.only else [], "events": events if "events" in args.only else [],
                   **{key: payload[key] for key in ("discover", "passes") if key in args.only}}
    pictured = [item for item in payload["clubs"] + payload["events"] if item.get("image")]
    if args.dry_run:
        for item in pictured:
            item["image"] = os.path.relpath(item["image"], ROOT)
        return out(dict(payload, not_published_no_reseller_agreement=no_agreement))
    # Poster pictures go first: the sync may only name pictures the site already stores.
    uploaded = {}
    for item in pictured:
        item["image"] = upload_image(site, token, item["image"], uploaded)
    result = http("POST", site + "/api/admin/sync", headers={"Authorization": f"Bearer {token}"}, json_body=payload)
    log_action("site", "publish", {"only": args.only, "clubs": len(payload["clubs"]), "events": len(payload["events"]),
                                   "discover": len(payload.get("discover", [])), "images": len(uploaded)})
    out({"published": result, "not_published_no_reseller_agreement": no_agreement, "clubs_without_stripe_account": [c["slug"] for c in clubs if not c["stripe_account"]]})


def cmd_promo_create(args):
    cap = guardrails()["pricing"]["max_discount_percent"]
    if not 0 < args.percent <= cap:
        die(f"discount {args.percent}% refused: must be above 0 and at most {cap}% (config/guardrails.yml)")
    if not args.max_uses and not args.expires:
        die("a promo code needs --max-uses or --expires, so it cannot run forever")
    coupon_form = {"percent_off": args.percent, "duration": "once", "name": f"{args.code} ({args.percent}%)"}
    promo_form = {"code": args.code.upper()}
    if args.max_uses:
        promo_form["max_redemptions"] = args.max_uses
    if args.expires:
        end = datetime.datetime.combine(datetime.date.fromisoformat(args.expires), datetime.time(23, 59, 59))
        if end < datetime.datetime.now():
            die("--expires is in the past")
        promo_form["expires_at"] = int(end.timestamp())
    if args.campaign:
        promo_form["metadata[campaign]"] = args.campaign
    coupon = call("POST", "/coupons", form=coupon_form)
    promo_form["coupon"] = coupon["id"]
    promo = call("POST", "/promotion_codes", form=promo_form)
    log_action("stripe", "promo.create", {"code": promo["code"], "percent": args.percent, "campaign": args.campaign})
    out({"code": promo["code"], "percent": args.percent, "id": promo["id"],
         "max_uses": args.max_uses, "expires": args.expires})


def cmd_payments(args):
    sessions = paid_sessions(time.time() - args.days * 86400)
    rows = [{"when": datetime.datetime.fromtimestamp(s["created"]).isoformat(timespec="minutes"),
             "email": (s.get("customer_details") or {}).get("email"),
             "amount": s["amount_total"] / 100, "currency": s["currency"],
             "event": s["metadata"].get("event"), "ticket_type": s["metadata"].get("ticket_type"),
             "quantity": s["metadata"].get("quantity"), "club": s["metadata"].get("club"),
             "campaign": s["metadata"].get("campaign") or None} for s in sessions]
    out({"days": args.days, "count": len(rows), "total": round(sum(r["amount"] for r in rows), 2), "payments": rows})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("doctor").set_defaults(fn=cmd_doctor)
    p = sub.add_parser("club-onboard"); p.add_argument("club"); p.set_defaults(fn=cmd_club_onboard)
    p = sub.add_parser("club-status"); p.add_argument("club"); p.set_defaults(fn=cmd_club_status)
    p = sub.add_parser("publish"); p.add_argument("--dry-run", action="store_true")
    p.add_argument("--only", nargs="+", choices=["clubs", "events", "discover", "passes"],
                   help="publish only these parts; the rest stays as it is on the site")
    p.set_defaults(fn=cmd_publish)
    p = sub.add_parser("promo-create"); p.add_argument("--code", required=True)
    p.add_argument("--percent", required=True, type=float); p.add_argument("--max-uses", type=int)
    p.add_argument("--expires", help="YYYY-MM-DD"); p.add_argument("--campaign"); p.set_defaults(fn=cmd_promo_create)
    p = sub.add_parser("payments"); p.add_argument("--days", type=int, default=7); p.set_defaults(fn=cmd_payments)
    p = sub.add_parser("demo-venue", help="test mode: a payout account for the preview's sample venues")
    p.add_argument("--status", action="store_true"); p.add_argument("--country", help="ISO-2; default: the Stripe account's country")
    p.set_defaults(fn=cmd_demo_venue)
    p = sub.add_parser("setup", help="guided Stripe setup: checks each step and says what to do next")
    p.add_argument("--copy-key", action="store_true", help="copy STRIPE_KEY (and STRIPE_PUBLISHABLE_KEY, if in .env) to the website (not shown)")
    p.add_argument("--publishable-key", help="the pk_test_… key (public) for the website and the app")
    p.add_argument("--live", action="store_true", help="accept a live key (only when the owner says so)")
    p.add_argument("--json", action="store_true"); p.set_defaults(fn=cmd_setup)
    p = sub.add_parser("listen", help="test mode: pass Stripe's payment events on to the local site")
    p.add_argument("--to", default="http://localhost:3100/api/stripe/webhook"); p.set_defaults(fn=cmd_listen)
    args = parser.parse_args()
    try:
        args.fn(args)
    except ApiError as err:
        die(f"API {err.status}: {err.body[:500]}")


if __name__ == "__main__":
    main()
