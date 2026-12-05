#!/usr/bin/env python3
"""The development board: check it, look at it, and publish it to the owner's Development page.

The board is development/board.yml (what is being built, planned or waiting) and
development/system.yml (how the parts fit, which agent is on which team). This tool adds what can
be read from the repository itself (the sprints in git, the agents in .claude/agents/, the app's
version, a few counts) and sends one snapshot to the website, where only the owner sees it at
/development. Nothing of it reaches the iPhone app.

  python3 tools/devboard.py check             # mistakes in the board: ids, references, statuses
  python3 tools/devboard.py show              # the board in short, in the terminal
  python3 tools/devboard.py snapshot          # the JSON that publish would send
  python3 tools/devboard.py publish           # send it to the site (SITE_URL, SITE_ADMIN_TOKEN in .env)
  python3 tools/devboard.py publish --dry-run # say what would be sent and where, send nothing
"""
import argparse
import collections
import glob
import os
import re
import subprocess
import urllib.parse

import yaml

from _common import ROOT, ApiError, die, http, load_env, log_action, now_iso, out, require_env

BOARD = os.path.join(ROOT, "development", "board.yml")
SYSTEM = os.path.join(ROOT, "development", "system.yml")

HORIZONS = ("now", "next", "later")
STATUSES = ("not_started", "in_progress", "blocked", "done")
AREAS = ("payments", "site", "app", "agency", "system")
SIZES = ("S", "M", "L")
SEVERITIES = ("high", "medium", "low")
SPRINTS_SHOWN = 30

# Where a changed file belongs, for the "areas" of a sprint. First match wins.
AREA_OF_PATH = (
    ("website/", "site"), ("iphone-app/", "app"), ("development/", "system"), ("tools/devboard.py", "system"),
    (".claude/", "system"), ("CLAUDE.md", "system"), ("README.md", "system"), (".gitignore", "system"),
    ("investors/", "business"), ("tools/pay.py", "payments"), ("config/passes.yml", "payments"),
    ("tools/", "agency"), ("knowledge/", "agency"), ("config/", "agency"), ("campaigns/", "agency"),
    ("Business Contact/", "agency"), ("reports/", "agency"),
)


def _read(path):
    if not os.path.exists(path):
        die(f"{os.path.relpath(path, ROOT)} is missing.")
    with open(path) as fh:
        try:
            return yaml.safe_load(fh) or {}
        except yaml.YAMLError as err:
            die(f"{os.path.relpath(path, ROOT)} is not valid YAML: {err}")


def _text(value):
    """Dates and numbers from YAML as plain text; folded text without its line breaks."""
    return " ".join(str(value).split()) if value is not None else None


def _clean(item, keys):
    """Only the known keys, as text (lists stay lists of text); empty values left out."""
    result = {}
    for key in keys:
        value = item.get(key)
        if value in (None, "", []):
            continue
        result[key] = [_text(v) for v in value] if isinstance(value, list) else value if isinstance(value, int) else _text(value)
    return result


# ---------------------------------------------------------------------------------- checking

def problems(board, system):
    """Everything wrong with the two files, as sentences. Empty when they are fine."""
    found = []
    roadmap = board.get("roadmap") or []
    waiting = board.get("waiting_on_owner") or []
    ids = collections.Counter(str(i.get("id")) for group in ("roadmap", "waiting_on_owner", "issues", "milestones")
                              for i in board.get(group) or [])
    found += [f"id {key} is used {count} times" for key, count in ids.items() if count > 1]
    known = {str(i.get("id")) for i in roadmap} | {str(i.get("id")) for i in waiting}

    status = board.get("status") or {}
    found += [f"status.{key} is missing" for key in ("stage", "summary", "updated") if not status.get(key)]

    for item in roadmap:
        name = item.get("id", "a roadmap item without id")
        if not re.fullmatch(r"D-\d{2,}", str(item.get("id", ""))):
            found.append(f"{name}: a roadmap id looks like D-07")
        found += [f"{name}: {key} is missing" for key in ("title", "area", "horizon", "status") if not item.get(key)]
        for key, allowed in (("horizon", HORIZONS), ("status", STATUSES), ("area", AREAS), ("size", SIZES)):
            if item.get(key) and item[key] not in allowed:
                found.append(f"{name}: {key} is '{item[key]}', expected one of {', '.join(allowed)}")
        for other in item.get("depends_on") or []:
            if other not in known:
                found.append(f"{name}: depends on {other}, which is not on the board")
        if item.get("status") == "blocked" and not item.get("depends_on"):
            found.append(f"{name}: blocked, but depends_on does not say by what")
    done = {i["id"] for i in roadmap if i.get("status") == "done"}

    for item in waiting:
        name = item.get("id", "a waiting item without id")
        if not re.fullmatch(r"DEP-\d+", str(item.get("id", ""))):
            found.append(f"{name}: an id for something waiting on the owner looks like DEP-3")
        found += [f"{name}: {key} is missing" for key in ("title", "how") if not item.get(key)]
        found += [f"{name}: blocks {other}, which is not on the roadmap" for other in item.get("blocks") or [] if other not in known]
        found += [f"{name}: link {link} is not https" for link in item.get("links") or [] if not str(link).startswith("https://")]

    picks = board.get("next_up") or []
    if len(picks) > 3:
        found.append(f"next_up has {len(picks)} items; three at most")
    for pick in picks:
        if pick.get("id") not in known:
            found.append(f"next_up: {pick.get('id')} is not on the board")
        elif pick["id"] in done:
            found.append(f"next_up: {pick['id']} is already done")

    for stone in board.get("milestones") or []:
        name = stone.get("id", "a milestone without id")
        found += [f"{name}: {key} is missing" for key in ("title", "exit", "items") if not stone.get(key)]
        found += [f"{name}: item {other} is not on the roadmap" for other in stone.get("items") or [] if other not in known]

    for issue in board.get("issues") or []:
        name = issue.get("id", "an issue without id")
        if not re.fullmatch(r"A-\d{2,}", str(issue.get("id", ""))):
            found.append(f"{name}: an issue id looks like A-04")
        found += [f"{name}: {key} is missing" for key in ("title", "severity", "status") if not issue.get(key)]
        if issue.get("severity") and issue["severity"] not in SEVERITIES:
            found.append(f"{name}: severity is '{issue['severity']}', expected one of {', '.join(SEVERITIES)}")
        if issue.get("status") and issue["status"] not in ("open", "closed"):
            found.append(f"{name}: status is '{issue['status']}', expected open or closed")

    for release in board.get("releases") or []:
        found += [f"a release is missing {key}" for key in ("product", "version", "status") if not release.get(key)]
    app = app_version()
    newest_app = next((r for r in board.get("releases") or [] if r.get("product") == "iPhone app"), None)
    if app and newest_app and str(newest_app.get("version")) != app:
        found.append(f"releases: the newest iPhone app release says {newest_app.get('version')}, the Xcode project says {app}")

    parts = {c.get("id") for c in system.get("components") or []}
    for part in system.get("components") or []:
        found += [f"system: {part.get('id')} talks to {other}, which is not a component" for other in part.get("talks_to") or [] if other not in parts]
    on_file = set(agents_on_file())
    for team, names in (system.get("teams") or {}).items():
        found += [f"system: team {team} names {name}, but .claude/agents/{name}.md does not exist" for name in names if name not in on_file]
    return found


# ------------------------------------------------------------------- read from the repository

def _git(*args):
    return subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=True, check=False).stdout


def sprints(limit=SPRINTS_SHOWN):
    """The sprints in git, newest first: every commit named Sprint-NN-title[-part-N], grouped by
    number and title (sessions working at the same time can share a number)."""
    groups = collections.OrderedDict()
    log = _git("log", "--date=short", "--format=@@%ad %s", "--numstat")
    current = None
    for line in log.splitlines():
        if line.startswith("@@"):
            date, _, subject = line[2:].partition(" ")
            match = re.match(r"(Sprint-\d+)-([A-Za-z0-9-]+)", subject)
            current = None
            if match:
                number, title = match.group(1), re.sub(r"-part-\d+$", "", match.group(2))
                current = groups.setdefault((number, title), {
                    "id": number, "title": title.replace("-", " "), "date": date, "commits": 0,
                    "added": 0, "removed": 0, "areas": collections.Counter(), "closed": False})
                current["commits"] += 1
                current["closed"] = current["closed"] or not re.search(r"-part-\d+$", match.group(2))
        elif current and line.strip():
            added, removed, path = (line.split("\t") + ["", ""])[:3]
            if added.isdigit() and removed.isdigit():
                current["added"] += int(added)
                current["removed"] += int(removed)
                area = next((name for prefix, name in AREA_OF_PATH if path.startswith(prefix)), "other")
                current["areas"][area] += int(added) + int(removed)
    result = []
    for group in list(groups.values())[:limit]:
        group["areas"] = [name for name, _ in group["areas"].most_common(3)]
        if not group.pop("closed"):
            group["title"] += " (not closed yet)"
        result.append(group)
    return result


def agents_on_file():
    """name -> what the agent does (the first sentence of its description), from .claude/agents/."""
    found = {}
    for path in sorted(glob.glob(os.path.join(ROOT, ".claude", "agents", "*.md"))):
        with open(path) as fh:
            text = fh.read()
        if not text.startswith("---"):
            continue
        # Read line by line, not as YAML: a description may contain a colon ("Reports: weekly ...").
        header = {}
        for line in text.split("---", 2)[1].splitlines():
            key, colon, value = line.partition(":")
            if colon and re.fullmatch(r"[a-z_-]+", key):
                header[key] = value.strip().strip("\"'")
        name = header.get("name") or os.path.splitext(os.path.basename(path))[0]
        description = " ".join(str(header.get("description") or "").split())
        found[name] = re.split(r"(?<=[.!?])\s", description, maxsplit=1)[0]
    return found


def app_version():
    """'1.0.0 (1)' from the Xcode project, or None when it cannot be read."""
    path = os.path.join(ROOT, "iphone-app", "Neopas.xcodeproj", "project.pbxproj")
    if not os.path.exists(path):
        return None
    with open(path) as fh:
        text = fh.read()
    version = re.search(r"MARKETING_VERSION = ([^;]+);", text)
    build = re.search(r"CURRENT_PROJECT_VERSION = ([^;]+);", text)
    return f"{version.group(1).strip()} ({build.group(1).strip()})" if version and build else None


def totals():
    import knowledge  # here, so `check` and `show` work even if a knowledge file is broken
    figures = collections.OrderedDict()
    clubs = knowledge.clubs()
    signed = [c for c in clubs.values() if c.get("reseller_agreement") is True]
    leads = knowledge._load("leads")
    listed = knowledge.discover_listings({c["name"].strip().lower() for c in clubs.values()})
    figures["Signed venues"] = len(signed)
    figures["Leads on file"] = len(leads)
    figures["Listed on the site"] = len(listed)
    if app_version():
        figures["App version"] = app_version()
    figures["Sprints"] = len(sprints(limit=None))
    figures["Agents"] = len(agents_on_file())
    return figures


# ------------------------------------------------------------------------------- the snapshot

def snapshot():
    board, system = _read(BOARD), _read(SYSTEM)
    wrong = problems(board, system)
    if wrong:
        die("the board has mistakes, nothing was built:\n  - " + "\n  - ".join(wrong))

    roadmap = board.get("roadmap") or []
    waiting = board.get("waiting_on_owner") or []
    by_id = {i["id"]: i for i in roadmap + waiting}
    done = {i["id"] for i in roadmap if i.get("status") == "done"}

    def named(pick):
        item = by_id[pick["id"]]
        who = item.get("who") or ("the owner" if pick["id"].startswith("DEP-") else None)
        return _clean({**pick, "title": item["title"], "area": item.get("area"), "who": who}, ("id", "title", "why", "area", "who"))

    stones = []
    for stone in board.get("milestones") or []:
        items = stone.get("items") or []
        finished = sum(1 for i in items if i in done)
        state = "Reached" if items and finished == len(items) else "In progress" if finished or any(
            by_id[i].get("status") == "in_progress" for i in items) else "Not started"
        stones.append({**_clean(stone, ("id", "title", "exit")), "status": state, "done": finished, "total": len(items)})

    on_file = agents_on_file()
    team_of = {name: team for team, names in (system.get("teams") or {}).items() for name in names}
    return {
        "generated_at": now_iso(),
        "commit": _git("rev-parse", "--short", "HEAD").strip() or None,
        "branch": _git("rev-parse", "--abbrev-ref", "HEAD").strip() or None,
        "totals": totals(),
        "status": _clean(board.get("status") or {}, ("stage", "summary", "updated")),
        "waiting_on_owner": [_clean(i, ("id", "title", "how", "links", "blocks", "since")) for i in waiting
                             if not i.get("done")],
        "next_up": [named(p) for p in board.get("next_up") or []],
        "in_progress": [_clean(i, ("id", "title", "area", "who", "since")) for i in roadmap if i.get("status") == "in_progress"],
        "roadmap": [_clean(i, ("id", "title", "area", "horizon", "status", "size", "depends_on", "note")) for i in roadmap],
        "releases": [_clean(r, ("product", "version", "status", "date", "notes")) for r in board.get("releases") or []],
        "milestones": stones,
        "sprints": sprints(),
        "issues": [_clean(i, ("id", "title", "severity", "area", "status", "note")) for i in board.get("issues") or []],
        "decisions": sorted((_clean(d, ("date", "decision")) for d in board.get("decisions") or []),
                            key=lambda d: d.get("date", ""), reverse=True),
        "system": {
            "components": [_clean(c, ("id", "name", "what", "tech", "where", "talks_to")) for c in system.get("components") or []],
            "flows": [_clean(f, ("title", "steps")) for f in system.get("flows") or []],
        },
        "agents": [{"name": name, "group": team_of.get(name, "Agency"), "does": does} for name, does in on_file.items()],
    }


# ------------------------------------------------------------------------------- the commands

def cmd_check(_args):
    wrong = problems(_read(BOARD), _read(SYSTEM))
    out({"board": "development/board.yml", "system": "development/system.yml", "problems": wrong})
    if wrong:
        raise SystemExit(1)


def cmd_show(_args):
    shot = snapshot()
    print(f"{shot['status']['stage']} (board updated {shot['status']['updated']}, commit {shot['commit']} on {shot['branch']})\n")
    print("Waiting on the owner:")
    for item in shot["waiting_on_owner"]:
        print(f"  {item['id']:<6} {item['title']}" + (f"  -> blocks {', '.join(item['blocks'])}" if item.get("blocks") else ""))
    print("\nNext up:")
    for item in shot["next_up"]:
        print(f"  {item['id']:<6} {item['title']}")
    for horizon in HORIZONS:
        rows = [i for i in shot["roadmap"] if i["horizon"] == horizon and i["status"] != "done"]
        print(f"\nRoadmap, {horizon} ({len(rows)}):")
        for item in rows:
            print(f"  {item['id']:<6} {item['status']:<12} {item['area']:<9} {item['title']}")
    print(f"\nDone on the roadmap: {sum(1 for i in shot['roadmap'] if i['status'] == 'done')}"
          f" · open issues: {sum(1 for i in shot['issues'] if i['status'] == 'open')}"
          f" · sprints in git: {shot['totals']['Sprints']}")
    for stone in shot["milestones"]:
        print(f"  {stone['id']} {stone['title']}: {stone['done']}/{stone['total']} ({stone['status']})")


def cmd_snapshot(_args):
    out(snapshot())


def cmd_publish(args):
    shot = snapshot()
    load_env()
    site = (args.site or os.environ.get("SITE_URL") or "").rstrip("/")
    if not site:
        die("SITE_URL is not set. Add it to .env, or name the site with --site http://localhost:3100.")
    # The admin token travels with the board: plain http only to this Mac, https everywhere else.
    target = urllib.parse.urlsplit(site)
    if target.scheme != "https" and not (target.scheme == "http" and target.hostname in ("localhost", "127.0.0.1", "::1")):
        die(f"not published: {site} is not https. Only http://localhost may be plain http, because the admin token is sent with the board.")
    summary = {"site": site, "commit": shot["commit"], "roadmap": len(shot["roadmap"]),
               "waiting_on_owner": len(shot["waiting_on_owner"]), "sprints": len(shot["sprints"]),
               "issues": len(shot["issues"]), "agents": len(shot["agents"])}
    if args.dry_run:
        out({"dry_run": True, "would_send": summary})
        return
    token = require_env("SITE_ADMIN_TOKEN")
    try:
        result = http("POST", site + "/api/admin/devboard", headers={"Authorization": f"Bearer {token}"}, json_body=shot)
    except ApiError as err:
        hint = {401: "the site refused the admin token (SITE_ADMIN_TOKEN must equal the site's ADMIN_TOKEN)",
                404: "this site does not have the Development page yet (deploy or restart it first)",
                0: "the site did not answer; is it running?"}.get(err.status, "the site refused the board")
        die(f"not published: {hint}. {err}")
    log_action("site", "devboard-publish", summary)
    out({"published": result, "page": site + "/development", **summary})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("check", help="find mistakes in the board").set_defaults(run=cmd_check)
    sub.add_parser("show", help="the board in short").set_defaults(run=cmd_show)
    sub.add_parser("snapshot", help="print the JSON that publish sends").set_defaults(run=cmd_snapshot)
    publish = sub.add_parser("publish", help="send the board to the site's Development page")
    publish.add_argument("--dry-run", action="store_true", help="say what would be sent and where; send nothing")
    publish.add_argument("--site", help="another site than SITE_URL, e.g. http://localhost:3100 for the preview on this Mac")
    publish.set_defaults(run=cmd_publish)
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
