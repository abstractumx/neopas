#!/usr/bin/env python3
"""Settings of the site online (Vercel + Neon), moved there without ever showing a value.

The site is deployed from website/ with the Vercel CLI (website/README.md, "Deploying to Vercel +
Neon"). This tool does the part that involves secrets: it reads them where they already are
(.env, website/.env.local, Neon) and hands them to Vercel through standard input. Nothing it
prints or logs contains a value.

  python3 tools/deploy.py status                 # signed in? linked? which settings are set, which are missing
  python3 tools/deploy.py env-push --dry-run     # what would be set on the site online, by name
  python3 tools/deploy.py env-push               # set them (production)
  python3 tools/deploy.py neon-url --project-id <id>   # the database address from Neon into DATABASE_URL

Discovery-only launch: the Stripe settings are left out on purpose, so nothing can be bought by
mistake. `env-push --with NAME` adds one more setting from website/.env.local when the owner asks.
"""
import argparse
import os
import re
import secrets
import subprocess

from _common import ROOT, die, load_env, log_action, out

WEBSITE = os.path.join(ROOT, "website")
LIVE_SITE = "https://neopas.com"

# Readable settings with a fixed value online (the local value wins for the last three, when set).
PLAIN = {"SITE_URL": LIVE_SITE, "REQUIRE_LOGIN_TO_BROWSE": "false", "APPLE_APP_BUNDLE_ID": "com.neopas.tickets",
         "CURRENCY": "eur", "SITE_TIMEZONE": "Europe/Rome", "PASS_CANCEL_HOURS": "24"}
LOCAL_WINS = ("CURRENCY", "SITE_TIMEZONE", "PASS_CANCEL_HOURS")
# Secrets copied from website/.env.local when they are set there.
COPIED = ("OWNER_PASSPHRASE", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
          "APPLE_CLIENT_ID", "APPLE_TEAM_ID", "APPLE_KEY_ID", "APPLE_PRIVATE_KEY")
# Never set by env-push without --with: payments stay off until the owner switches them on, and
# the door scanner stays closed online while there is no ticket to scan (a PIN is a short secret).
HELD_BACK = ("STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PUBLISHABLE_KEY", "APPLE_PAY_MERCHANT_ID",
             "APPLE_PAY_COUNTRY", "STAFF_PIN", "ANTHROPIC_API_KEY", "HUBSPOT_ACCESS_TOKEN", "UNSUBSCRIBE_SECRET")
MIN_LENGTH = {"ADMIN_TOKEN": 32, "OWNER_PASSPHRASE": 12}
NAME = re.compile(r"^[A-Z][A-Z0-9_]*$")


def local_settings():
    """name -> value from website/.env.local (values stay inside this process)."""
    path = os.path.join(WEBSITE, ".env.local")
    found = {}
    if os.path.exists(path):
        with open(path) as fh:
            for line in fh.read().splitlines():
                if "=" in line and not line.lstrip().startswith("#"):
                    key, value = line.split("=", 1)
                    value = value.strip().strip('"').strip("'")
                    if value:
                        found[key.strip()] = value
    return found


def vercel(*args, value=None, timeout=180):
    """Run the Vercel CLI in website/. `value` goes to standard input, never to the command line."""
    try:
        return subprocess.run(["npx", "--yes", "vercel", *args], cwd=WEBSITE, input=value if value is not None else "",
                              capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        die("Vercel did not answer in time: " + " ".join(args[:2]))


def signed_in():
    done = vercel("whoami")
    name = (done.stdout or "").strip().splitlines()
    return name[-1] if done.returncode == 0 and name else None


def linked():
    return os.path.exists(os.path.join(WEBSITE, ".vercel", "project.json"))


def online_names():
    """Names of the settings Vercel has for production (it never gives the values back)."""
    done = vercel("env", "ls", "production")
    if done.returncode != 0:
        die("Vercel refused to list the settings: " + (done.stderr or done.stdout).strip()[-300:])
    names = set()
    for line in (done.stdout + "\n" + done.stderr).splitlines():
        first = line.strip().split(" ")[0] if line.strip() else ""
        if NAME.match(first) and len(first) > 2:
            names.add(first)
    return names


def plan(extra=()):
    """What env-push would set: [(name, value, secret?, where it comes from)], and what it cannot set and why."""
    load_env()
    local = local_settings()
    todo, cannot = [], {}
    for name, value in PLAIN.items():
        todo.append((name, local.get(name, value) if name in LOCAL_WINS else value, False, "fixed value"))
    admin = os.environ.get("SITE_ADMIN_TOKEN") or ""
    if not admin:
        cannot["ADMIN_TOKEN"] = "SITE_ADMIN_TOKEN is not set in .env (the tools publish with it)"
    elif len(admin) < MIN_LENGTH["ADMIN_TOKEN"]:
        cannot["ADMIN_TOKEN"] = (f"SITE_ADMIN_TOKEN in .env is shorter than {MIN_LENGTH['ADMIN_TOKEN']} characters: too weak for a public "
                                 "site. The owner replaces it in .env (SITE_ADMIN_TOKEN) and website/.env.local (ADMIN_TOKEN) "
                                 "with the output of `openssl rand -hex 32`")
    else:
        todo.append(("ADMIN_TOKEN", admin, True, ".env (SITE_ADMIN_TOKEN)"))
    for name in (*COPIED, *extra):
        value = local.get(name)
        if not value:
            cannot[name] = "not set in website/.env.local"
        elif len(value) < MIN_LENGTH.get(name, 1):
            cannot[name] = f"shorter than {MIN_LENGTH[name]} characters in website/.env.local"
        else:
            todo.append((name, value, True, "website/.env.local"))
    return todo, cannot


def cmd_status(args):
    who = signed_in()
    todo, cannot = plan()
    report = {"vercel_signed_in_as": who, "linked_to_a_vercel_project": linked(),
              "set_locally": sorted(local_settings()), "cannot_be_set_yet": cannot}
    if who and linked():
        online = online_names()
        wanted = {name for name, *_ in todo} | {"AUTH_SECRET", "DATABASE_URL"}
        report["set_online"] = sorted(online)
        report["missing_online"] = sorted(wanted - online)
    out(report)


def cmd_env_push(args):
    for name in args.with_:
        if not NAME.match(name):
            die(f"{name} is not a setting name.")
    todo, cannot = plan(args.with_)
    if args.dry_run:
        return out({"dry_run": True, "would_set": [{"name": n, "secret": s, "from": src} for n, _, s, src in todo],
                    "would_generate_if_missing": ["AUTH_SECRET"], "cannot_be_set_yet": cannot,
                    "left_out_on_purpose": [n for n in HELD_BACK if n not in args.with_]})
    if not signed_in():
        die("Vercel is not signed in on this Mac: the owner runs `npx vercel login` in website/ first.")
    if not linked():
        die("website/ is not linked to a Vercel project yet: run `npx vercel link` in website/ first.")
    online = online_names()
    if "AUTH_SECRET" not in online:
        # Nobody needs to know this one: it only signs cookies. A new value signs everyone out.
        todo.append(("AUTH_SECRET", secrets.token_urlsafe(48), True, "generated"))
    done, failed = [], {}
    for name, value, secret, _ in todo:
        result = vercel("env", "add", name, "--environment", "production", "--sensitive" if secret else "--no-sensitive",
                        "--force", "--yes", value=value)
        if result.returncode == 0:
            done.append(name)
        else:
            # The CLI's message, with the value cut out in case it echoes it.
            failed[name] = (result.stderr or result.stdout).replace(value, "<value>").strip()[-200:]
    log_action("vercel", "env-push", {"set": done, "failed": sorted(failed), "environment": "production"})
    out({"set": done, "failed": failed, "cannot_be_set_yet": cannot,
         "next": "Deploy again for the new settings to take effect: npx vercel --prod in website/."})


def cmd_neon_url(args):
    if not signed_in() or not linked():
        die("Vercel must be signed in and website/ linked to a project first.")
    cmd = ["npx", "--yes", "neonctl", "connection-string", "--project-id", args.project_id, "--pooled"]
    if args.database:
        cmd += ["--database-name", args.database]
    try:
        neon = subprocess.run(cmd, cwd=WEBSITE, capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        die("Neon did not answer in time.")
    url = (neon.stdout or "").strip().splitlines()[-1] if neon.stdout.strip() else ""
    if neon.returncode != 0 or not url.startswith("postgres"):
        die("Neon gave no database address: " + (neon.stderr or "").strip()[-300:])
    result = vercel("env", "add", "DATABASE_URL", "--environment", "production", "--sensitive", "--force", "--yes", value=url)
    if result.returncode != 0:
        die("Vercel refused DATABASE_URL: " + (result.stderr or result.stdout).replace(url, "<value>").strip()[-200:])
    log_action("vercel", "env-push", {"set": ["DATABASE_URL"], "from": f"neon project {args.project_id}", "environment": "production"})
    out({"set": ["DATABASE_URL"], "pooled": True, "neon_project": args.project_id})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("status", help="what is signed in, linked, set and missing").set_defaults(run=cmd_status)
    push = sub.add_parser("env-push", help="set the site's production settings on Vercel (values never shown)")
    push.add_argument("--dry-run", action="store_true")
    push.add_argument("--with", dest="with_", action="append", default=[], metavar="NAME",
                      help="one more setting to copy from website/.env.local (repeatable); only when the owner asks")
    push.set_defaults(run=cmd_env_push)
    neon = sub.add_parser("neon-url", help="copy the pooled database address from Neon into DATABASE_URL on Vercel")
    neon.add_argument("--project-id", required=True)
    neon.add_argument("--database", default=None)
    neon.set_defaults(run=cmd_neon_url)
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
