// Read side: upcoming events with venue and ticket availability. Used by the pages and by
// every public API route, so web and (future) native clients see exactly the same data.
import type { Queryable, Row } from "../db";
import { badRequest } from "../errors";
import { audiences } from "./audience";
import { mediaUrl } from "./media";
import { salePhase, typeOnSale } from "@shared/sale";
import { nightDay, zonedIso } from "@shared/time";
import type { AudienceDTO, EventDTO, EventFilters, EventListDTO, FacetsDTO, GeoPoint, TicketTypeDTO, VenueType } from "@shared/types";
import { MAX_PROFILE_VALUE, splitGenres } from "@shared/validation";

export const DEFAULT_PAGE_SIZE = 30;
export const MAX_PAGE_SIZE = 100;

export interface ListOptions extends EventFilters {
  limit?: number;
  cursor?: string | null;
  now?: Date;
}

/**
 * Whether venue `c` shows as pass-accepting: it opted in, passes are on sale (enabled and at
 * least one priced plan), and the pass is priced in the venue's own currency.
 */
export const PASS_VENUE_SQL = `(c.pass_accepted AND EXISTS (
  SELECT 1 FROM pass_config pc WHERE pc.id AND pc.enabled AND pc.currency = c.currency
     AND EXISTS (SELECT 1 FROM pass_plans pp WHERE pp.listed AND pp.price_cents IS NOT NULL)))`;
const PASS_EVENT_SQL = `(${PASS_VENUE_SQL} AND e.pass_seats > 0 AND e.pass_ticket_type IS NOT NULL)`;

const EVENT_COLUMNS = `
  e.slug, e.title, e.description, e.lineup, e.date, e.end_date, e.last_date, e.doors, e.min_age,
  c.slug AS club_slug, c.name AS club_name, c.type AS club_type, c.city, c.country, c.address, c.genres,
  c.timezone, c.currency, c.latitude, c.longitude, (c.stripe_account IS NOT NULL) AS payable,
  ${PASS_VENUE_SQL} AS pass_accepted, e.pass_seats, e.pass_ticket_type, e.pass_reserved,
  e.early_opens_at, e.public_sale_at, e.audience_age, e.audience_style,
  e.image AS event_image, c.image AS club_image, e.soundcloud_url`;

/** How many festivals the early-birds list shows. */
export const MAX_EARLY_BIRDS = 50;

function encodeCursor(date: string, slug: string): string {
  return Buffer.from(JSON.stringify([date, slug])).toString("base64url");
}

function decodeCursor(cursor: string): [string, string] {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string") return [v[0], v[1]];
  } catch {
    /* fall through */
  }
  throw badRequest("'cursor' is not a cursor returned by this API.", "invalid_cursor");
}

/** "Today" (nightlife day) for every venue timezone in use, as two parallel arrays for unnest(). */
export async function todayByZone(q: Queryable, now: Date): Promise<{ zones: string[]; days: string[] }> {
  const rows = await q.query<{ timezone: string }>("SELECT DISTINCT timezone FROM clubs");
  const zones = rows.map((r) => r.timezone);
  return { zones, days: zones.map((z) => nightDay(now, z)) };
}

async function ticketTypes(q: Queryable, slugs: string[], now: Date): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>();
  if (!slugs.length) return out;
  const rows = await q.query(
    `SELECT t.event_slug, t.id, t.name, t.price_cents, t.capacity, t.sold, t.early_bird,
            COALESCE((SELECT SUM(h.quantity) FROM checkout_holds h
                       WHERE h.event_slug = t.event_slug AND h.ticket_type_id = t.id
                         AND h.expires_at > $2::timestamptz), 0)::int AS held
       FROM ticket_types t WHERE t.event_slug = ANY($1) ORDER BY t.event_slug, t.position, t.id`,
    [slugs, now.toISOString()],
  );
  for (const r of rows) {
    if (!out.has(r.event_slug)) out.set(r.event_slug, []);
    out.get(r.event_slug)!.push(r);
  }
  return out;
}

export function toLocation(latitude: unknown, longitude: unknown): GeoPoint | null {
  return typeof latitude === "number" && typeof longitude === "number" ? { latitude, longitude } : null;
}

function toDTO(e: Row, types: Row[], today: string, now: Date, audience: AudienceDTO | null): EventDTO {
  // Early birds: the phase is a function of the clock only, so this answer is the same for everyone.
  const phase = salePhase(e.early_opens_at, e.public_sale_at, now);
  const ticket_types: TicketTypeDTO[] = types.map((t) => ({
    id: t.id,
    name: t.name,
    price: { amount: t.price_cents, currency: e.currency },
    capacity: t.capacity,
    remaining: Math.max(0, t.capacity - t.sold - t.held),
    early_bird: Boolean(t.early_bird),
    on_sale: typeOnSale(phase, Boolean(t.early_bird)),
  }));
  // A pass reservation takes one pass seat and one seat of the pass ticket type.
  const passType = ticket_types.find((t) => t.id === e.pass_ticket_type);
  const passAccepted = Boolean(e.pass_accepted) && e.pass_seats > 0 && Boolean(passType);
  return {
    pass: {
      accepted: passAccepted,
      seats_remaining: passAccepted ? Math.max(0, Math.min(e.pass_seats - e.pass_reserved, passType!.remaining)) : 0,
    },
    slug: e.slug,
    title: e.title,
    description: e.description,
    lineup: e.lineup,
    date: e.date,
    end_date: e.end_date ?? null,
    doors: e.doors || null,
    starts_at: e.doors ? zonedIso(e.date, e.doors, e.timezone) : null,
    min_age: e.min_age,
    tonight: e.date <= today && today <= e.last_date,
    past: e.last_date < today,
    on_sale: Boolean(e.payable),
    currency: e.currency,
    url: `/events/${encodeURIComponent(e.slug)}`,
    venue: {
      slug: e.club_slug,
      name: e.club_name,
      type: e.club_type as VenueType,
      city: e.city,
      country: e.country,
      address: e.address,
      genres: e.genres,
      timezone: e.timezone,
      location: toLocation(e.latitude, e.longitude),
      pass_accepted: Boolean(e.pass_accepted),
      image_url: mediaUrl(e.club_image),
    },
    image_url: mediaUrl(e.event_image) ?? mediaUrl(e.club_image),
    soundcloud_url: e.soundcloud_url || null,
    ticket_types,
    early_access: phase
      ? { opens_at: new Date(e.early_opens_at).toISOString(), public_sale_at: new Date(e.public_sale_at).toISOString(), phase }
      : null,
    audience,
  };
}

/** Event rows -> DTOs, with their ticket types and crowd information loaded in two queries for the whole page. */
async function toDTOs(q: Queryable, rows: Row[], now: Date, todayOf: (row: Row) => string): Promise<EventDTO[]> {
  const [types, crowd] = await Promise.all([ticketTypes(q, rows.map((r) => r.slug), now), audiences(q, rows)]);
  return rows.map((r) => toDTO(r, types.get(r.slug) ?? [], todayOf(r), now, crowd.get(r.slug) ?? null));
}

/** Upcoming (not yet over in the venue's timezone) events, oldest first, keyset-paginated. */
export async function listEvents(q: Queryable, opts: ListOptions = {}): Promise<EventListDTO> {
  const now = opts.now ?? new Date();
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? DEFAULT_PAGE_SIZE)), MAX_PAGE_SIZE);
  const { zones, days } = await todayByZone(q, now);
  if (!zones.length) return { events: [], next_cursor: null };

  // $3 is a timezone-independent lower bound (two days back) that lets the last_date index
  // prune history before the exact per-venue comparison runs.
  const floor = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const params: unknown[] = [zones, days, floor];
  const where = ["e.last_date >= $3", "e.last_date >= tz.today"];
  if (opts.type) where.push(`c.type = $${params.push(opts.type)}`);
  if (opts.country) where.push(`c.country = $${params.push(opts.country.toUpperCase())}`);
  if (opts.city) where.push(`lower(c.city) = lower($${params.push(opts.city)})`);
  if (opts.tonight) where.push("e.date <= tz.today");
  if (opts.pass) where.push(PASS_EVENT_SQL);
  if (opts.cursor) {
    const [date, slug] = decodeCursor(opts.cursor);
    where.push(`(e.date, e.slug) > ($${params.push(date)}, $${params.push(slug)})`);
  }
  const rows = await q.query(
    `SELECT ${EVENT_COLUMNS}, tz.today
       FROM events e
       JOIN clubs c ON c.slug = e.club_slug
       JOIN unnest($1::text[], $2::text[]) AS tz(name, today) ON tz.name = c.timezone
      WHERE ${where.join(" AND ")}
      ORDER BY e.date, e.slug
      LIMIT $${params.push(limit + 1)}`,
    params,
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    events: await toDTOs(q, page, now, (r) => r.today),
    next_cursor: rows.length > limit && last ? encodeCursor(last.date, last.slug) : null,
  };
}

/**
 * Early birds: upcoming festivals whose early access is announced ("upcoming") or open
 * ("early"), soonest opening first. Once the public sale starts an event leaves this list.
 */
export async function listEarlyBirdEvents(q: Queryable, opts: { now?: Date; limit?: number } = {}): Promise<EventDTO[]> {
  const now = opts.now ?? new Date();
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? MAX_EARLY_BIRDS)), MAX_EARLY_BIRDS);
  const { zones, days } = await todayByZone(q, now);
  if (!zones.length) return [];
  const rows = await q.query(
    `SELECT ${EVENT_COLUMNS}, tz.today
       FROM events e
       JOIN clubs c ON c.slug = e.club_slug
       JOIN unnest($1::text[], $2::text[]) AS tz(name, today) ON tz.name = c.timezone
      WHERE c.type = 'festival' AND e.last_date >= tz.today
        AND e.early_opens_at IS NOT NULL AND e.public_sale_at > $3::timestamptz
      ORDER BY e.early_opens_at, e.slug
      LIMIT $4`,
    [zones, days, now.toISOString(), limit],
  );
  return toDTOs(q, rows, now, (r) => r.today);
}

/** Every upcoming event (bounded), for callers that need the full set: legacy list, voice. */
export async function listAllEvents(q: Queryable, opts: ListOptions & { max?: number } = {}): Promise<EventDTO[]> {
  const max = opts.max ?? 500;
  const all: EventDTO[] = [];
  let cursor: string | null = null;
  do {
    const page: EventListDTO = await listEvents(q, { ...opts, limit: MAX_PAGE_SIZE, cursor });
    all.push(...page.events);
    cursor = page.next_cursor;
  } while (cursor && all.length < max);
  return all.slice(0, max);
}

/** One event by slug, including past ones (`past: true`); null if it does not exist. */
export async function getEvent(q: Queryable, slug: string, now: Date = new Date()): Promise<EventDTO | null> {
  const rows = await q.query(
    `SELECT ${EVENT_COLUMNS} FROM events e JOIN clubs c ON c.slug = e.club_slug WHERE e.slug = $1`,
    [slug],
  );
  if (!rows.length) return null;
  return (await toDTOs(q, rows, now, (r) => nightDay(now, r.timezone)))[0];
}

/**
 * Every genre and city in the catalogue (all venues, with or without an upcoming event): the
 * choices a taste profile is validated against. Genres lowercase; cities as the catalogue
 * spells them, one spelling per city.
 */
export async function catalogueChoices(q: Queryable): Promise<{ genres: string[]; cities: string[] }> {
  const rows = await q.query<{ genres: string; city: string }>("SELECT genres, city FROM clubs ORDER BY slug");
  const genres = new Set<string>();
  const cities = new Map<string, string>();
  for (const r of rows) {
    for (const g of splitGenres(r.genres)) if (g.length <= MAX_PROFILE_VALUE) genres.add(g);
    const city = (r.city ?? "").trim();
    if (city && city.length <= MAX_PROFILE_VALUE && !cities.has(city.toLowerCase())) cities.set(city.toLowerCase(), city);
  }
  return { genres: [...genres].sort((a, b) => a.localeCompare(b)), cities: [...cities.values()].sort((a, b) => a.localeCompare(b)) };
}

/**
 * Filter values that currently have at least one upcoming event (`types`, `countries`, `pass`),
 * plus the taste-profile choices (`genres`, `cities`), which cover the whole catalogue.
 */
export async function getFacets(q: Queryable, now: Date = new Date()): Promise<FacetsDTO> {
  const { zones, days } = await todayByZone(q, now);
  const choices = await catalogueChoices(q);
  if (!zones.length) return { types: [], countries: [], pass: false, ...choices };
  const rows = await q.query<{ type: VenueType; country: string; city: string; pass: boolean }>(
    `SELECT DISTINCT c.type, c.country, c.city, ${PASS_EVENT_SQL} AS pass
       FROM events e
       JOIN clubs c ON c.slug = e.club_slug
       JOIN unnest($1::text[], $2::text[]) AS tz(name, today) ON tz.name = c.timezone
      WHERE e.last_date >= tz.today`,
    [zones, days],
  );
  const types = [...new Set(rows.map((r) => r.type))].sort();
  const byCountry = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.country) continue;
    if (!byCountry.has(r.country)) byCountry.set(r.country, new Set());
    if (r.city) byCountry.get(r.country)!.add(r.city);
  }
  const countries = [...byCountry.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([country, cities]) => ({ country, cities: [...cities].sort((a, b) => a.localeCompare(b)) }));
  return { types, countries, pass: rows.some((r) => r.pass), ...choices };
}
