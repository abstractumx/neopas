"""Read clubs and events from knowledge/ (markdown files with YAML front matter)."""
import datetime
import glob
import os
import re
from zoneinfo import ZoneInfo

import yaml

from _common import ROOT, die, guardrails


def _front_matter(path):
    with open(path) as fh:
        text = fh.read()
    if not text.startswith("---"):
        die(f"{path}: missing YAML front matter (file must start with ---)")
    _, header, body = text.split("---", 2)
    data = yaml.safe_load(header) or {}
    data["description"] = body.strip()
    data.setdefault("slug", os.path.splitext(os.path.basename(path))[0])
    return data


def _load(kind):
    paths = sorted(glob.glob(os.path.join(ROOT, "knowledge", kind, "*.md")))
    return [_front_matter(p) for p in paths if not os.path.basename(p).startswith("_")]


MAX_IMAGE_BYTES = 2 * 1024 * 1024  # the site refuses larger pictures (POST /api/admin/media)
IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")


def _image(item, kind, where):
    """`image: name.jpg` -> absolute path of knowledge/<kind>/images/name.jpg, checked; None if absent.

    The picture must be one the venue supplied or we may use (rule 4: never a photo of a venue
    without an agreement); the tools upload it to the site, which serves it itself."""
    name = item.get("image")
    if name in (None, ""):
        return None
    name = str(name).strip()
    if os.path.isabs(name) or ".." in name.replace("\\", "/").split("/"):
        die(f"{where}: 'image' must be a file name inside knowledge/{kind}/images/, not a path")
    path = os.path.join(ROOT, "knowledge", kind, "images", name)
    if not os.path.isfile(path):
        die(f"{where}: image file knowledge/{kind}/images/{name} not found")
    if os.path.splitext(name)[1].lower() not in IMAGE_EXTENSIONS:
        die(f"{where}: image must be a .jpg, .png or .webp file")
    if os.path.getsize(path) > MAX_IMAGE_BYTES:
        die(f"{where}: image is larger than 2 MB; export it smaller (about 1600 px wide is plenty)")
    return path


_SOUNDCLOUD = re.compile(r"^https://(?:www\.|m\.)?soundcloud\.com/([A-Za-z0-9_-]{1,100})/([A-Za-z0-9_-]{1,100})(/s-[A-Za-z0-9]+)?/?(?:[?#].*)?$")


def _soundcloud(event, where):
    """`soundcloud:` a link to one track by the night's main artist -> normalised URL, or None."""
    url = event.get("soundcloud")
    if url in (None, ""):
        return None
    match = _SOUNDCLOUD.match(str(url).strip())
    if not match or match.group(2).lower() in ("sets", "likes", "tracks", "albums", "reposts", "followers", "following", "popular-tracks"):
        die(f"{where}: 'soundcloud' must be the link of one track, like https://soundcloud.com/<artist>/<track>")
    return "https://soundcloud.com/" + "/".join(g.strip("/") for g in match.groups() if g)


def _venue_time(value, timezone, where):
    """'2027-02-01T10:00' on the venue's clock -> the same instant in UTC, ISO-8601."""
    if isinstance(value, datetime.datetime):
        local = value
    else:
        try:
            local = datetime.datetime.fromisoformat(str(value).strip())
        except ValueError:
            die(f"{where}: '{value}' is not a date and time like 2027-02-01T10:00")
    if local.tzinfo is None:
        local = local.replace(tzinfo=ZoneInfo(timezone))
    return local.astimezone(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _early_access(event, slug, club):
    """Early birds: a window in which only people on the event's list may buy the early-bird tickets.

    Sets event['early_opens_at'] / event['public_sale_at'] (UTC) and normalises the ticket fields.
    """
    for ticket in event["ticket_types"]:
        ticket["early_bird"] = ticket.get("early_bird") is True
        pct = ticket.get("commission_percent")
        if pct is not None and not 0 <= float(pct) <= 100:
            die(f"event '{slug}': ticket '{ticket['id']}' commission_percent must be between 0 and 100")
        ticket["commission_percent"] = None if pct is None else float(pct)
    window = event.get("early_access")
    early = [t["id"] for t in event["ticket_types"] if t["early_bird"]]
    if not window:
        if early:
            die(f"event '{slug}': ticket type(s) {', '.join(early)} say early_bird but the event has no early_access dates")
        event["early_opens_at"] = event["public_sale_at"] = None
        return
    if not isinstance(window, dict) or not window.get("opens") or not window.get("public_sale"):
        die(f"event '{slug}': early_access needs both 'opens' and 'public_sale'")
    if not early:
        die(f"event '{slug}': early_access is set but no ticket type says early_bird: yes")
    opens = _venue_time(window["opens"], club["timezone"], f"event '{slug}' early_access.opens")
    public = _venue_time(window["public_sale"], club["timezone"], f"event '{slug}' early_access.public_sale")
    if not opens < public:
        die(f"event '{slug}': early_access.opens must be before public_sale")
    last_day = event.get("end_date") or event["date"]
    if public[:10] > last_day.isoformat():
        die(f"event '{slug}': early_access.public_sale is after the event")
    event["early_opens_at"], event["public_sale_at"] = opens, public


def _audience(event, slug):
    """What the organiser says about the crowd. Only what the file states is ever shown."""
    age = event.get("audience_age")
    if age in (None, ""):
        event["audience_age"] = None
    else:
        match = re.fullmatch(r"(\d{2})\s*-\s*(\d{2})", str(age).strip())
        if not match or int(match[1]) > int(match[2]):
            die(f"event '{slug}': audience_age must look like 25-35")
        if int(match[1]) < int(event["min_age"]):
            die(f"event '{slug}': audience_age starts below the event's minimum age ({event['min_age']})")
        event["audience_age"] = f"{match[1]}-{match[2]}"
    style = str(event.get("audience_style") or "").strip()
    if len(style) > 120:
        die(f"event '{slug}': audience_style is longer than 120 characters")
    event["audience_style"] = style or None


def passes():
    with open(os.path.join(ROOT, "config", "passes.yml")) as fh:
        cfg = yaml.safe_load(fh)
    ids = set()
    for plan in cfg["plans"]:
        if plan["id"] in ids:
            die(f"config/passes.yml: duplicate plan id '{plan['id']}'")
        ids.add(plan["id"])
        plan["lifetime"] = plan.get("lifetime") is True
        if plan["lifetime"] and plan.get("months") is not None:
            die(f"config/passes.yml: plan '{plan['id']}' is lifetime, so it must not set months")
        if (not plan["lifetime"] and int(plan.get("months") or 0) <= 0) or int(plan["events_per_month"]) <= 0:
            die(f"config/passes.yml: plan '{plan['id']}' needs positive months (or lifetime: true) and events_per_month")
        if plan.get("price") is not None and float(plan["price"]) <= 0:
            die(f"config/passes.yml: plan '{plan['id']}' has a non-positive price")
    if cfg.get("enabled") and any(plan.get("price") is None for plan in cfg["plans"]):
        die("config/passes.yml: enabled is true but a plan has no price")
    return cfg


def clubs():
    default = guardrails()["pricing"]["default_commission_percent"]
    result = {}
    for club in _load("clubs"):
        club.setdefault("commission_percent", default)
        club.setdefault("type", "club")
        club.setdefault("timezone", "Europe/Rome")
        club.setdefault("currency", guardrails()["pricing"]["currency"])
        if club["type"] not in ("club", "festival"):
            die(f"club '{club['slug']}': type must be 'club' or 'festival'")
        club.setdefault("currency", guardrails()["pricing"]["currency"])
        club["pass_accepted"] = club.get("pass_accepted") is True and club["currency"] == passes()["currency"]
        club.setdefault("pass_fee_percent", passes()["default_venue_fee_percent"])
        # The share of a coupon the venue agreed in writing to cover, in percentage points of the
        # ticket price, on top of what comes out of our commission. Absent = 0 (we pay it all).
        cofund = club.get("promo_cofunding_percent") or 0
        if not 0 <= float(cofund) <= guardrails()["pricing"]["max_discount_percent"]:
            die(f"club '{club['slug']}': promo_cofunding_percent must be between 0 and "
                f"{guardrails()['pricing']['max_discount_percent']} (config/guardrails.yml)")
        club["promo_cofunding_percent"] = float(cofund)
        if not 0 < float(club["pass_fee_percent"]) <= 100:
            die(f"club '{club['slug']}': pass_fee_percent must be between 0 and 100")
        lat, lng = club.get("latitude"), club.get("longitude")
        if (lat is None) != (lng is None):
            die(f"club '{club['slug']}': give both latitude and longitude, or neither")
        if lat is not None and not (-90 <= float(lat) <= 90 and -180 <= float(lng) <= 180):
            die(f"club '{club['slug']}': latitude/longitude out of range")
        for field in ("name", "city"):
            if not club.get(field):
                die(f"club '{club['slug']}': missing '{field}'")
        club["image_path"] = _image(club, "clubs", f"club '{club['slug']}'")
        result[club["slug"]] = club
    return result


def minimum_age():
    """The default minimum age for events. Read from a top-level `minimum_age` in
    config/guardrails.yml, or from the older `email.minimum_age` while that section still exists
    (we send no e-mail any more, but the age limit still applies to every event)."""
    rules = guardrails()
    age = rules.get("minimum_age", (rules.get("email") or {}).get("minimum_age"))
    if age in (None, ""):
        die("minimum_age is missing in config/guardrails.yml. Ask the owner to set it (e.g. minimum_age: 18).")
    return int(age)


def events():
    known = clubs()
    default_age = minimum_age()
    result = {}
    for event in _load("events"):
        slug = event["slug"]
        for field in ("club", "title", "date", "ticket_types"):
            if not event.get(field):
                die(f"event '{slug}': missing '{field}'")
        if event["club"] not in known:
            die(f"event '{slug}': unknown club '{event['club']}'")
        if isinstance(event["date"], str):
            event["date"] = datetime.date.fromisoformat(event["date"])
        if isinstance(event.get("end_date"), str):
            event["end_date"] = datetime.date.fromisoformat(event["end_date"])
        if event.get("end_date") and event["end_date"] < event["date"]:
            die(f"event '{slug}': end_date is before date")
        event.setdefault("min_age", default_age)
        seen = set()
        for ticket in event["ticket_types"]:
            for field in ("id", "name", "price", "capacity"):
                if ticket.get(field) in (None, ""):
                    die(f"event '{slug}': ticket type missing '{field}'")
            if ticket["id"] in seen:
                die(f"event '{slug}': duplicate ticket type id '{ticket['id']}'")
            seen.add(ticket["id"])
            if float(ticket["price"]) <= 0 or int(ticket["capacity"]) <= 0:
                die(f"event '{slug}': ticket '{ticket['id']}' needs a positive price and capacity")
        _early_access(event, slug, known[event["club"]])
        _audience(event, slug)
        event["image_path"] = _image(event, "events", f"event '{slug}'")
        event["soundcloud_url"] = _soundcloud(event, f"event '{slug}'")
        capacity = sum(int(t["capacity"]) for t in event["ticket_types"])
        if not known[event["club"]]["pass_accepted"]:
            event["pass_seats"] = 0
        elif event.get("pass_seats") is None:
            event["pass_seats"] = capacity * passes()["default_pass_seat_percent"] // 100
            event["pass_seats_defaulted"] = True
        by_id = {t["id"]: t for t in event["ticket_types"]}
        event.setdefault("pass_ticket_type", min(event["ticket_types"], key=lambda t: float(t["price"]))["id"])
        if event["pass_ticket_type"] not in by_id:
            die(f"event '{slug}': pass_ticket_type '{event['pass_ticket_type']}' is not one of its ticket types")
        type_capacity = int(by_id[event["pass_ticket_type"]]["capacity"])
        if event.get("pass_seats_defaulted"):
            event["pass_seats"] = min(int(event["pass_seats"]), type_capacity)
        if not 0 <= int(event["pass_seats"]) <= type_capacity:
            die(f"event '{slug}': pass_seats must be between 0 and {type_capacity}, "
                f"the capacity of its pass ticket type '{event['pass_ticket_type']}'")
        result[slug] = event
    return result


def discover_listings(venue_names=()):
    """Real events we do not sell, shown on the site as information only: name, dates, place and
    the organiser's official link. Never the internal note, contact or prices. A lead is listed when
    its facts are complete, its date is not past, it is not already one of our venues, and its file
    does not say `discover: no`."""
    today = datetime.date.today()
    listings = []
    for lead in _load("leads"):
        if lead.get("discover") is False or lead.get("status") == "signed":
            continue
        if any(not lead.get(f) for f in ("name", "type", "city", "country", "date", "official_url", "source_urls")):
            continue
        if str(lead["name"]).strip().lower() in venue_names or not str(lead["official_url"]).startswith("https://"):
            continue
        start = datetime.date.fromisoformat(lead["date"]) if isinstance(lead["date"], str) else lead["date"]
        end = lead.get("end_date") or start
        end = datetime.date.fromisoformat(end) if isinstance(end, str) else end
        if end < today:
            continue
        genres = lead.get("genres") or ""
        listings.append({
            "slug": lead["slug"], "name": lead["name"], "type": lead["type"], "city": lead["city"],
            "country": str(lead["country"]).upper(), "latitude": lead.get("latitude"), "longitude": lead.get("longitude"),
            "genres": ", ".join(genres) if isinstance(genres, list) else str(genres),
            "date": start.isoformat(), "end_date": end.isoformat() if lead.get("end_date") else None,
            "official_url": lead["official_url"], "verified_on": str(lead.get("verified_on") or lead.get("found_on") or ""),
        })
    return listings
