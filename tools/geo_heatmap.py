#!/usr/bin/env python3
"""Where buyers and contacts are: a country heat map plus a city ranking, as one HTML file.

  python3 tools/geo_heatmap.py                         # ticket buyers, last 90 days (from Stripe)
  python3 tools/geo_heatmap.py --club club-slug --days 30
  python3 tools/geo_heatmap.py --event event-slug
  python3 tools/geo_heatmap.py --source hubspot        # all HubSpot contacts

The map is by country. Cities are listed in a table (pin-level maps would need a geocoding service).
"""
import argparse
import collections
import datetime
import html
import json
import os
import time

import hs
import pay
from _common import ROOT, ApiError, die, out

PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>{title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<script src="https://www.gstatic.com/charts/loader.js"></script>
<style>
body{{font-family:-apple-system,system-ui,sans-serif;margin:24px;background:#111;color:#eee}}
h1{{font-size:20px}} .meta{{color:#999;font-size:13px}} #map{{width:100%;height:520px}}
table{{border-collapse:collapse;margin-top:24px;min-width:320px}} td,th{{padding:6px 12px;border-bottom:1px solid #333;text-align:left}}
td.n,th.n{{text-align:right}}
</style></head><body>
<h1>{title}</h1><p class="meta">{meta}</p><div id="map"></div>
<table><tr><th>City</th><th>Country</th><th class="n">{unit}</th></tr>{rows}</table>
<script>
google.charts.load('current', {{packages: ['geochart']}});
google.charts.setOnLoadCallback(function () {{
  var data = google.visualization.arrayToDataTable({data});
  new google.visualization.GeoChart(document.getElementById('map')).draw(data, {{
    backgroundColor: '#111', datalessRegionColor: '#222', colorAxis: {{colors: ['#3b1d5e', '#ff2d95']}},
    legend: {{textStyle: {{color: '#eee'}}}}
  }});
}});
</script></body></html>
"""


def from_stripe(days, club, event):
    points = []
    for session in pay.paid_sessions(time.time() - days * 86400):
        meta = session.get("metadata") or {}
        if (club and meta.get("club") != club) or (event and meta.get("event") != event):
            continue
        address = (session.get("customer_details") or {}).get("address") or {}
        points.append((address.get("city"), address.get("country"), int(meta.get("quantity") or 1)))
    return points, "Tickets"


def from_hubspot():
    contacts = hs.search_contacts({}, "city,country,ip_city,ip_country_code,ip_country")
    points = []
    for contact in contacts:
        p = contact["properties"]
        points.append((p.get("city") or p.get("ip_city"), p.get("country") or p.get("ip_country_code") or p.get("ip_country"), 1))
    return points, "Contacts"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", choices=["stripe", "hubspot"], default="stripe")
    parser.add_argument("--days", type=int, default=90)
    parser.add_argument("--club"); parser.add_argument("--event")
    args = parser.parse_args()
    try:
        points, unit = from_stripe(args.days, args.club, args.event) if args.source == "stripe" else from_hubspot()
    except ApiError as err:
        die(f"API {err.status}: {err.body[:300]}")

    countries, cities, unknown = collections.Counter(), collections.Counter(), 0
    for city, country, weight in points:
        if not country:
            unknown += weight
            continue
        country = country.strip().upper() if len(country.strip()) == 2 else country.strip()
        countries[country] += weight
        if city:
            cities[(city.strip().title(), country)] += weight

    scope = args.event or args.club or "all venues"
    title = f"{unit} by location - {scope}"
    meta = (f"Source: {args.source}" + (f", last {args.days} days" if args.source == "stripe" else "")
            + f". Total {sum(countries.values())}; location unknown for {unknown}. Generated {datetime.date.today()}.")
    rows = "".join(f"<tr><td>{html.escape(c)}</td><td>{html.escape(k)}</td><td class='n'>{n}</td></tr>"
                   for (c, k), n in cities.most_common(50))
    data = [["Country", unit]] + [[k, n] for k, n in countries.most_common()]
    name = f"geo-{args.source}-{scope.replace(' ', '-')}-{datetime.date.today()}.html"
    path = os.path.join(ROOT, "reports", name)
    with open(path, "w") as fh:
        fh.write(PAGE.format(title=html.escape(title), meta=html.escape(meta), unit=unit, rows=rows, data=json.dumps(data)))
    out({"file": path, "total": sum(countries.values()), "location_unknown": unknown,
         "top_countries": countries.most_common(5), "top_cities": [[c, k, n] for (c, k), n in cities.most_common(5)]})


if __name__ == "__main__":
    main()
