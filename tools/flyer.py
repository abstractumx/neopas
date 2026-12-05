#!/usr/bin/env python3
"""Flyers and posters for an event: checks the facts, adds the QR code, renders print and social files.

The design is an HTML file written by the flyer-designer agent in campaigns/<id>/flyers/. This tool
does not design anything: it refuses a flyer whose facts do not match knowledge/, puts the QR code
(and the printed link) where the design says, and renders it with Chrome on this Mac.

In the HTML:
  {{qr}}    replaced by the QR code (SVG) of https://neopas.com/events/<slug>?campaign=<id>
            (required on print formats)
  {{link}}  replaced by the short printed link, e.g. neopas.com/events/<slug>
Fonts and images must be local files (for example .claude/skills/canvas-design/canvas-fonts/ or
campaigns/<id>/flyers/assets/); remote URLs are refused.

Formats (print sizes include 3 mm bleed on every side; keep text 8 mm inside the trim):
  a5      148 x 210 mm flyer       -> PDF + PNG preview
  a4      210 x 297 mm poster      -> PDF + PNG preview
  a3      297 x 420 mm poster      -> PDF + PNG preview
  post    1080 x 1350 px (feed)    -> PNG
  square  1080 x 1080 px           -> PNG
  story   1080 x 1920 px (stories) -> PNG

Examples:
  python3 tools/flyer.py formats
  python3 tools/flyer.py check  --campaign nye-2026 --event nye-2026 --html campaigns/nye-2026/flyers/main.html
  python3 tools/flyer.py render --campaign nye-2026 --event nye-2026 --html campaigns/nye-2026/flyers/main.html --format a5 a3 story
"""
import argparse
import datetime
import html as htmlmod
import os
import re
import shutil
import subprocess
import tempfile

import knowledge
from _common import ROOT, die, out

PUBLIC_SITE = "https://neopas.com"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
QR_LIB = os.path.join(ROOT, "website", "node_modules", "qrcode")
BLEED_MM, SAFE_MM = 3, 8

PRINT = {"a5": (148, 210), "a4": (210, 297), "a3": (297, 420)}
SOCIAL = {"post": (1080, 1350), "square": (1080, 1080), "story": (1080, 1920)}

# Words a flyer may not carry. Flyers stay up for days, so scarcity is never checkable on them;
# drinking offers break the adults-only rule (CLAUDE.md rule 9).
REFUSED = [
    (r"sold[\s-]*out|last tickets|ultimi biglietti|selling fast|only \d+ left|quasi esaurit|few tickets left",
     "scarcity wording (it cannot stay true on a printed flyer)"),
    (r"open bar|free (drinks?|shots?)|unlimited (drinks?|alcohol)|bottomless|drink all night|shots? gratis|alcol gratis",
     "wording that encourages drinking"),
]


def _event(slug):
    events = knowledge.events()
    event = events.get(slug) or die(f"event '{slug}' is not in knowledge/events/")
    club = knowledge.clubs()[event["club"]]
    if club.get("reseller_agreement") is not True:
        die(f"event '{slug}': venue '{event['club']}' has no reseller agreement, so it is not promoted (CLAUDE.md rule 4)")
    last_day = event.get("end_date") or event["date"]
    if last_day < datetime.date.today():
        die(f"event '{slug}' is over ({last_day})")
    return event, club


def _paths(campaign, html_path):
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", campaign):
        die("campaign id: lower-case letters, digits and dashes only")
    folder = os.path.join(ROOT, "campaigns", campaign, "flyers")
    source = os.path.abspath(html_path)
    if os.path.dirname(source) != folder:
        die(f"the design must be in campaigns/{campaign}/flyers/ (got {html_path})")
    if not os.path.isfile(source):
        die(f"{html_path} does not exist")
    return folder, source


def _visible_text(markup):
    markup = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", markup)
    return htmlmod.unescape(re.sub(r"(?s)<[^>]+>", " ", markup))


def _money_values(text):
    found = re.findall(r"€\s?(\d+(?:[.,]\d{1,2})?)|(\d+(?:[.,]\d{1,2})?)\s?(?:€|eur\b|euro\b)", text, re.I)
    return [float((a or b).replace(",", ".")) for a, b in found]


def _check(markup, event, club, formats):
    problems = []
    text = _visible_text(markup)
    flat = re.sub(r"\s+", " ", text).lower()
    if event["title"].lower() not in flat:
        problems.append(f"the event title '{event['title']}' does not appear as written in the event file")
    if f"{event['min_age']}+" not in flat:
        problems.append(f"the minimum age must be printed as '{event['min_age']}+'")
    if club["name"].lower() not in flat and club["city"].lower() not in flat:
        problems.append(f"neither the venue '{club['name']}' nor the city '{club['city']}' appears")
    prices = {float(t["price"]) for t in event["ticket_types"]}
    for amount in _money_values(text):
        if amount not in prices:
            problems.append(f"price {amount:g} is not one of the event's ticket prices {sorted(prices)}")
    for pattern, why in REFUSED:
        hit = re.search(pattern, flat)
        if hit:
            problems.append(f"'{hit.group(0)}': {why}")
    if re.search(r"""(?i)(src|href)\s*=\s*["']?\s*(https?:)?//|url\(\s*["']?\s*(https?:)?//|@import""", markup):
        problems.append("remote files (images, fonts, styles) are not allowed: use local files")
    if any(f in PRINT for f in formats) and "{{qr}}" not in markup:
        problems.append("print formats need {{qr}} in the design (the link to the event page)")
    return problems


def _qr_svg(url):
    if not os.path.isdir(QR_LIB):
        die("the QR library is missing: run `npm install` in website/")
    script = ("require(process.argv[1]).toString(process.argv[2], {type: 'svg', margin: 0, errorCorrectionLevel: 'M',"
              " color: {dark: '#000000', light: '#ffffff'}}, (e, s) => { if (e) throw e; process.stdout.write(s); })")
    result = subprocess.run(["node", "-e", script, QR_LIB, url], capture_output=True, text=True, timeout=30)
    if result.returncode != 0 or "<svg" not in result.stdout:
        die(f"the QR code could not be made: {result.stderr.strip()[:200]}")
    return result.stdout


def _page_css(fmt):
    if fmt in PRINT:
        w, h = (v + 2 * BLEED_MM for v in PRINT[fmt])
        return (f"@page{{size:{w}mm {h}mm;margin:0}}html,body{{margin:0;padding:0;width:{w}mm;height:{h}mm;overflow:hidden}}"
                f":root{{--bleed:{BLEED_MM}mm;--safe:{BLEED_MM + SAFE_MM}mm;--page-w:{w}mm;--page-h:{h}mm}}"
                "*{-webkit-print-color-adjust:exact;print-color-adjust:exact}")
    w, h = SOCIAL[fmt]
    return (f"html,body{{margin:0;padding:0;width:{w}px;height:{h}px;overflow:hidden}}"
            f":root{{--bleed:0px;--safe:64px;--page-w:{w}px;--page-h:{h}px}}")


def _chrome(args, profile):
    if not os.path.exists(CHROME):
        die("Google Chrome is needed to render flyers and was not found in /Applications")
    base = [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
            "--allow-file-access-from-files", f"--user-data-dir={profile}", "--virtual-time-budget=4000"]
    result = subprocess.run(base + args, capture_output=True, text=True, timeout=120)
    if result.returncode != 0:
        die(f"Chrome could not render the flyer: {result.stderr.strip()[-300:]}")


def cmd_formats(_args):
    out({"print_mm_with_bleed": {k: [w + 2 * BLEED_MM, h + 2 * BLEED_MM] for k, (w, h) in PRINT.items()},
         "trim_mm": PRINT, "social_px": SOCIAL, "bleed_mm": BLEED_MM, "safe_margin_mm_inside_trim": SAFE_MM,
         "css_variables": ["--bleed", "--safe", "--page-w", "--page-h"]})


def cmd_check(args):
    event, club = _event(args.event)
    _, source = _paths(args.campaign, args.html)
    with open(source) as fh:
        problems = _check(fh.read(), event, club, args.format or list(PRINT))
    if problems:
        die("flyer refused:\n- " + "\n- ".join(problems))
    out({"ok": True, "event": args.event, "link": f"{PUBLIC_SITE}/events/{args.event}?campaign={args.campaign}"})


def cmd_render(args):
    event, club = _event(args.event)
    folder, source = _paths(args.campaign, args.html)
    with open(source) as fh:
        markup = fh.read()
    problems = _check(markup, event, club, args.format)
    if problems:
        die("flyer refused:\n- " + "\n- ".join(problems))
    url = f"{PUBLIC_SITE}/events/{args.event}?campaign={args.campaign}"
    shown = f"{PUBLIC_SITE.split('://', 1)[1]}/events/{args.event}"
    markup = markup.replace("{{qr}}", _qr_svg(url)).replace("{{link}}", htmlmod.escape(shown))
    name = os.path.splitext(os.path.basename(source))[0]
    made = []
    profile = tempfile.mkdtemp(prefix="flyer-chrome-")
    try:
        for fmt in args.format:
            page = os.path.join(folder, f".{name}-{fmt}.render.html")
            style = f"<style>{_page_css(fmt)}</style>"
            head = re.search(r"(?i)<head[^>]*>", markup)
            final = markup[:head.end()] + style + markup[head.end():] if head else style + markup
            with open(page, "w") as fh:
                fh.write(final)
            target = "file://" + page
            png = os.path.join(folder, f"{name}-{fmt}.png")
            if fmt in PRINT:
                pdf = os.path.join(folder, f"{name}-{fmt}.pdf")
                _chrome(["--no-pdf-header-footer", f"--print-to-pdf={pdf}", target], profile)
                w, h = (round((v + 2 * BLEED_MM) / 25.4 * 96) for v in PRINT[fmt])
                _chrome([f"--window-size={w},{h}", "--force-device-scale-factor=2", f"--screenshot={png}", target], profile)
                made += [os.path.relpath(pdf, ROOT), os.path.relpath(png, ROOT)]
            else:
                w, h = SOCIAL[fmt]
                _chrome([f"--window-size={w},{h}", "--force-device-scale-factor=1", f"--screenshot={png}", target], profile)
                made.append(os.path.relpath(png, ROOT))
            os.remove(page)
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    out({"event": args.event, "campaign": args.campaign, "link_in_qr": url, "files": made,
         "next": "open every file and look at it before it is printed or posted"})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("formats", help="sizes, bleed and the CSS variables the design can use").set_defaults(fn=cmd_formats)
    for name, fn in (("check", cmd_check), ("render", cmd_render)):
        p = sub.add_parser(name, help="check the facts only" if name == "check" else "check, then make the files")
        p.add_argument("--campaign", required=True)
        p.add_argument("--event", required=True, help="event slug from knowledge/events/")
        p.add_argument("--html", required=True, help="the design, in campaigns/<campaign>/flyers/")
        p.add_argument("--format", nargs="+", choices=list(PRINT) + list(SOCIAL), required=name == "render")
        p.set_defaults(fn=fn)
    args = parser.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
