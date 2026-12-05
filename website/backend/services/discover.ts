// "Discover" listings: events this site does not sell, shown for information only with a
// link to the official site. Every field arrived from web research through admin sync, so it
// is untrusted text: nothing here is fetched, followed or used as a redirect target.
import type { Queryable, Row } from "../db";
import { badRequest } from "../errors";
import { toLocation } from "./events";
import { REGION_BOXES, type Region } from "@shared/regions";
import type { DiscoverDTO, MapVenueDTO, VenueType } from "@shared/types";

export interface DiscoverOptions {
  type?: VenueType;
  country?: string;
  region?: Region;
  limit?: number;
  cursor?: string | null;
  now?: Date;
}

/** The region rules of shared/regions.ts as SQL: first matching box wins, the rest is Europe. Numbers and fixed names only. */
export const REGION_SQL = `(CASE ${REGION_BOXES.map(
  (b) => `WHEN longitude >= ${b.west} AND longitude < ${b.east} AND latitude >= ${b.south} AND latitude < ${b.north} THEN '${b.region}'`,
).join(" ")} ELSE 'europe' END)`;

/** Listings carry no timezone, so "is it over?" uses the UTC calendar day. */
const utcDay = (now: Date) => now.toISOString().slice(0, 10);

/** Belt and braces at the point of use: only an absolute https URL is ever handed to a page. */
export function safeOfficialUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.hostname.includes(".") ? url.href : null;
  } catch {
    return null;
  }
}

function toDTO(r: Row): DiscoverDTO {
  return {
    slug: r.slug,
    name: r.name,
    type: r.type as VenueType,
    city: r.city,
    country: r.country,
    location: toLocation(r.latitude, r.longitude),
    genres: r.genres,
    date: r.date,
    end_date: r.end_date ?? null,
    official_url: safeOfficialUrl(r.official_url) ?? "",
    verified_on: r.verified_on || null,
    url: `/discover/${encodeURIComponent(r.slug)}`,
  };
}

/** Listings that are not over yet, soonest first, keyset-paginated on (date, slug). */
export async function listDiscover(q: Queryable, opts: DiscoverOptions = {}): Promise<{ listings: DiscoverDTO[]; next_cursor: string | null }> {
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? 30)), 200);
  const params: unknown[] = [utcDay(opts.now ?? new Date())];
  const where = ["last_date >= $1"];
  if (opts.type) where.push(`type = $${params.push(opts.type)}`);
  if (opts.country) where.push(`country = $${params.push(opts.country.toUpperCase())}`);
  if (opts.region) {
    where.push(`latitude IS NOT NULL AND longitude IS NOT NULL AND ${REGION_SQL} = $${params.push(opts.region)}`);
  }
  if (opts.cursor) {
    let key: unknown;
    try {
      key = JSON.parse(Buffer.from(opts.cursor, "base64url").toString("utf8"));
    } catch {
      key = null;
    }
    if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== "string" || typeof key[1] !== "string") {
      throw badRequest("'cursor' is not a cursor returned by this API.", "invalid_cursor");
    }
    where.push(`(date, slug) > ($${params.push(key[0])}, $${params.push(key[1])})`);
  }
  const rows = await q.query(`SELECT * FROM discover_listings WHERE ${where.join(" AND ")} ORDER BY date, slug LIMIT $${params.push(limit + 1)}`, params);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    listings: page.map(toDTO),
    next_cursor: rows.length > limit && last ? Buffer.from(JSON.stringify([last.date, last.slug])).toString("base64url") : null,
  };
}

/** One listing; null if unknown or already over. */
export async function getDiscover(q: Queryable, slug: string, now: Date = new Date()): Promise<DiscoverDTO | null> {
  const row = (await q.query("SELECT * FROM discover_listings WHERE slug = $1 AND last_date >= $2", [slug, utcDay(now)]))[0];
  return row ? toDTO(row) : null;
}

/** Countries that currently have listings, for the filter row. */
export async function discoverCountries(q: Queryable, now: Date = new Date()): Promise<string[]> {
  const rows = await q.query<{ country: string }>("SELECT DISTINCT country FROM discover_listings WHERE last_date >= $1 AND country <> '' ORDER BY country", [utcDay(now)]);
  return rows.map((r) => r.country);
}

/** Listings as map points: `kind: "discover"`, linking to the listing's own page, never off-site. */
export async function getDiscoverMarkers(q: Queryable, now: Date = new Date()): Promise<MapVenueDTO[]> {
  const { listings } = await listDiscover(q, { limit: 200, now });
  return listings.map((d) => ({
    kind: "discover" as const,
    slug: `discover:${d.slug}`,
    name: d.name,
    type: d.type,
    city: d.city,
    country: d.country,
    location: d.location,
    pass_accepted: false,
    upcoming: 1,
    tonight: false,
    href: d.url,
  }));
}
