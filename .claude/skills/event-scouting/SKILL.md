---
name: event-scouting
description: How to find and record new festivals, club nights and venues as leads for the ticket platform. Use when asked to find new events, fill the catalogue, scout a city, genre or season, or check what is missing from the site.
---
# Event scouting

Goal: a steady list of real, verifiable events we could sell, recorded as leads in `knowledge/leads/`. A lead is a candidate. It is not on the site and not promoted until the owner has a signed reseller agreement and the venue file says `reseller_agreement: yes`.

## Where to look, in this order
1. `python3 tools/scout.py demand`: the cities, countries and genres our buyers already come from. Scout there first.
2. Gaps in the catalogue: read `knowledge/clubs/` and `knowledge/events/`. Which strong cities have no venue? Which months are empty? Which genres sell but have one venue only?
3. The web, for those gaps: official festival and club sites, city event calendars, promoter and label pages, artist tour pages. Prefer the organiser's own site for every fact.

## What makes a usable lead
- The event is real and dated: name, city, country, date, and the official URL, each confirmed on the organiser's own site. Record every page used in `source_urls`.
- Facts only where found. Capacity and `price_from` come from the official site or the venue's own page; if not published, leave empty. Never estimate and write it as a fact.
- `contact_email` only from a public business, booking or partnerships address on the official site. No personal addresses, no guessed addresses, no contact forms scraped for staff names.
- `exclusive_ticketing: true` when the site names one ticketing company as its official or exclusive seller.
- Coordinates of the venue for the map, when the address is published.
- The note at the bottom says why it fits us, in our own words. Do not copy descriptions, line-up graphics or photos: they belong to the organiser.

## Rules
- Do not create files in `knowledge/clubs/` or `knowledge/events/` for a lead. That step happens after an agreement, through `/onboard-club`.
- A lead with complete, verified facts is shown on the site as a Discover listing (name, dates, city, official link only), so a wrong date or dead link is public: verify before writing, and keep `verified_on` current. Never use a lead's name in social posts, flyers or any other campaign material.
- Set `discover: no` when the organiser asks to be removed, the event is cancelled, or the facts cannot be confirmed.
- One event per file, slug = `<name>-<year>`. Before writing, check it is not already a lead or a venue: `python3 tools/scout.py check`.
- If a site forbids automated access or needs a login, skip it and use another source.
- After each scouting session run `python3 tools/scout.py check` and fix what it reports.

## Output of a session
A short report: how many leads added, where, which searches found nothing, and the top five from `python3 tools/scout.py score --top 5`.
