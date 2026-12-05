// Map of venues with upcoming events. Everything geometric happens here, on the server:
// the land outline and every marker position are computed once and handed to the page as
// plain numbers, so no map library or dataset reaches the browser.
import { geoEqualEarth, geoPath, type GeoProjection } from "d3-geo";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import land110m from "world-atlas/land-110m.json";
import type { Queryable } from "../db";
import { PASS_VENUE_SQL, todayByZone, toLocation } from "./events";
import { browsePath } from "@shared/browse";
import type { MapMarker, MapModel, MapRegion, MapVenueDTO, VenueType } from "@shared/types";

/** Width of the projected world in viewBox units; all other sizes derive from it. */
const WORLD_WIDTH = 1000;

/**
 * What each map shows, as [west, east, south, north] in degrees. These are picture frames and
 * may overlap; which region a place *belongs* to is decided in shared/regions.ts.
 */
const REGIONS: Record<MapRegion, [number, number, number, number]> = {
  world: [-180, 180, -57, 84],
  europe: [-12, 42, 34, 63],
  americas: [-128, -32, -56, 62],
  "africa-middle-east": [-20, 62, -36, 43],
  "asia-pacific": [58, 180, -48, 56],
};

export const MAP_REGIONS = Object.keys(REGIONS) as MapRegion[];

export function isMapRegion(v: unknown): v is MapRegion {
  return typeof v === "string" && Object.hasOwn(REGIONS, v);
}

let cached: { projection: GeoProjection; coarse: string; fine: string } | undefined;

/**
 * Equal Earth projection plus the land outline as one SVG path; built once per process
 * (it never changes). Two precisions: whole units for the world view, where one unit is
 * about a pixel and the shorter path keeps the home page light, tenths for zoomed regions.
 */
function world() {
  if (!cached) {
    const projection = geoEqualEarth().fitWidth(WORLD_WIDTH, { type: "Sphere" });
    const topology = land110m as unknown as Topology<{ land: GeometryCollection }>;
    const land = feature(topology, topology.objects.land);
    const path = geoPath(projection);
    cached = { projection, coarse: path.digits(0)(land) ?? "", fine: path.digits(1)(land) ?? "" };
  }
  return cached;
}

function regionViewBox(projection: GeoProjection, region: MapRegion): MapModel["viewBox"] {
  const [west, east, south, north] = REGIONS[region];
  const xs: number[] = [];
  const ys: number[] = [];
  // Sample the box edges: parallels are straight in Equal Earth but meridians curve.
  for (let i = 0; i <= 8; i++) {
    const lat = south + ((north - south) * i) / 8;
    for (const lon of [west, east]) {
      const p = projection([lon, lat]);
      if (p) xs.push(p[0]), ys.push(p[1]);
    }
  }
  const round = (n: number) => Math.round(n * 10) / 10;
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x: round(x), y: round(y), width: round(Math.max(...xs) - x), height: round(Math.max(...ys) - y) };
}

/** Venues that have at least one event that is not over yet, largest first. */
export async function getMapVenues(q: Queryable, now: Date = new Date()): Promise<MapVenueDTO[]> {
  const { zones, days } = await todayByZone(q, now);
  if (!zones.length) return [];
  const rows = await q.query(
    `SELECT c.slug, c.name, c.type, c.city, c.country, c.latitude, c.longitude, ${PASS_VENUE_SQL} AS pass_accepted,
            COUNT(*)::int AS upcoming, BOOL_OR(e.date <= tz.today) AS tonight, MIN(e.slug) AS first_event
       FROM events e
       JOIN clubs c ON c.slug = e.club_slug
       JOIN unnest($1::text[], $2::text[]) AS tz(name, today) ON tz.name = c.timezone
      WHERE e.last_date >= tz.today
      GROUP BY c.slug
      ORDER BY upcoming DESC, c.name`,
    [zones, days],
  );
  return rows.map((r) => ({
    kind: "sale" as const,
    slug: r.slug,
    name: r.name,
    type: r.type as VenueType,
    city: r.city,
    country: r.country,
    location: toLocation(r.latitude, r.longitude),
    pass_accepted: Boolean(r.pass_accepted),
    upcoming: r.upcoming,
    tonight: Boolean(r.tonight),
    href:
      r.upcoming === 1
        ? `/events/${encodeURIComponent(r.first_event)}`
        : browsePath({ type: r.type as VenueType, country: r.country || undefined, city: r.city || undefined }),
  }));
}

/**
 * Projects the venues for one region. Venues without coordinates or outside the region are
 * left out (the page lists them as text). Markers that would sit on top of each other are
 * fanned out around their shared centre so each stays clickable.
 */
export function buildMap(venues: MapVenueDTO[], region: MapRegion = "world"): MapModel {
  const { projection, coarse, fine } = world();
  const landPath = region === "world" ? coarse : fine;
  const viewBox = regionViewBox(projection, region);
  // Markers keep the same on-screen size whatever the zoom: 1 unit = 1 px at a 1000 px wide map.
  const unit = viewBox.width / WORLD_WIDTH;
  const round = (n: number) => Math.round(n * 100) / 100;

  const placed: MapMarker[] = [];
  for (const venue of venues) {
    if (!venue.location) continue;
    const p = projection([venue.location.longitude, venue.location.latitude]);
    if (!p) continue;
    const [x, y] = p;
    if (x < viewBox.x || x > viewBox.x + viewBox.width || y < viewBox.y || y > viewBox.y + viewBox.height) continue;
    // Gentle growth with the number of upcoming events: 4 px for one, capped at 7 px.
    const r = (4 + Math.min(3, Math.log2(venue.upcoming))) * unit;
    placed.push({ venue, x, y, r, labelAnchor: x > viewBox.x + viewBox.width * 0.62 ? "end" : "start" });
  }

  const reach = 12 * unit; // closer than this and two markers overlap
  const clusters: MapMarker[][] = [];
  for (const marker of placed) {
    const home = clusters.find((c) => Math.hypot(c[0].x - marker.x, c[0].y - marker.y) < reach);
    if (home) home.push(marker);
    else clusters.push([marker]);
  }
  for (const cluster of clusters) {
    if (cluster.length === 1) continue;
    const cx = cluster.reduce((s, m) => s + m.x, 0) / cluster.length;
    const cy = cluster.reduce((s, m) => s + m.y, 0) / cluster.length;
    const spread = (7 + 2.5 * cluster.length) * unit;
    cluster.forEach((m, i) => {
      const angle = (2 * Math.PI * i) / cluster.length - Math.PI / 2;
      m.x = cx + spread * Math.cos(angle);
      m.y = cy + spread * Math.sin(angle);
    });
  }
  // Tonight's venues are drawn last so they sit on top.
  const markers = placed
    .map((m) => ({ ...m, x: round(m.x), y: round(m.y), r: round(m.r) }))
    .sort((a, b) => Number(a.venue.tonight) - Number(b.venue.tonight));
  return { region, viewBox, unit: round(unit), landPath, markers };
}
