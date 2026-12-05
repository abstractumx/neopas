// "Crowd": who goes to an event, as public information. Either what the organiser states, or,
// once enough buyers have answered in their taste profile, the most common answers among them.
// Only ever an aggregate: no counts, no shares, nothing about one person. It never decides
// who may buy.
import type { Queryable, Row } from "../db";
import type { AudienceDTO } from "@shared/types";
import { AGE_GROUPS } from "@shared/validation";

/**
 * How many of an event's buyers must have answered a question before the answer is shown.
 * Each figure has its own count: the age group needs this many buyers who gave an age group,
 * the genres this many who chose at least one genre. A figure below it is left out.
 */
export const CROWD_MIN_BUYERS = 20;
const CROWD_GENRES = 2;

interface Tally { ages: Map<string, number>; genres: Map<string, number> }

/** Highest count first; ties go to `order` (a fixed, public order: nothing leaks through tie-breaking). */
function top(counts: Map<string, number>, n: number, order: (a: string, b: string) => number): string[] {
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || order(a[0], b[0])).slice(0, n).map(([value]) => value);
}

/**
 * The buyers' side, for the given events. A buyer is an account that paid for a ticket to the
 * event (a pass reservation is not a purchase), counted once however many orders it has.
 * Rows come back only for a figure that reached its own minimum, and they are aggregated in
 * SQL: nothing about one person leaves the database. Events with no figure are absent.
 */
async function buyersAudience(q: Queryable, slugs: string[]): Promise<Map<string, AudienceDTO>> {
  const out = new Map<string, AudienceDTO>();
  if (!slugs.length) return out;
  const rows = await q.query<{ event_slug: string; kind: "age" | "genre"; value: string; n: number }>(
    `WITH buyers AS (
       SELECT o.event_slug, u.age_group, u.genres
         FROM (SELECT DISTINCT event_slug, user_id FROM orders
                WHERE event_slug = ANY($1) AND kind = 'ticket' AND user_id IS NOT NULL) o
         JOIN users u ON u.id = o.user_id
     ), age_known AS (
       SELECT event_slug FROM buyers WHERE age_group IS NOT NULL GROUP BY event_slug HAVING COUNT(*) >= $2
     ), genres_known AS (
       SELECT event_slug FROM buyers WHERE cardinality(genres) > 0 GROUP BY event_slug HAVING COUNT(*) >= $2
     )
     SELECT b.event_slug, 'age' AS kind, b.age_group AS value, COUNT(*)::int AS n
       FROM buyers b JOIN age_known USING (event_slug) WHERE b.age_group IS NOT NULL GROUP BY b.event_slug, b.age_group
     UNION ALL
     SELECT b.event_slug, 'genre', g.genre, COUNT(*)::int
       FROM buyers b JOIN genres_known USING (event_slug) CROSS JOIN LATERAL unnest(b.genres) AS g(genre) GROUP BY b.event_slug, g.genre`,
    [slugs, CROWD_MIN_BUYERS],
  );
  const tallies = new Map<string, Tally>();
  for (const r of rows) {
    if (!tallies.has(r.event_slug)) tallies.set(r.event_slug, { ages: new Map(), genres: new Map() });
    const tally = tallies.get(r.event_slug)!;
    if (r.kind === "age") tally.ages.set(r.value, r.n);
    else tally.genres.set(r.value, r.n);
  }
  const groups: readonly string[] = AGE_GROUPS;
  const ageOrder = (a: string, b: string) => groups.indexOf(a) - groups.indexOf(b);
  for (const [slug, tally] of tallies) {
    out.set(slug, {
      source: "buyers",
      age: top(tally.ages, 1, ageOrder)[0] ?? null,
      genres: top(tally.genres, CROWD_GENRES, (a, b) => a.localeCompare(b)),
      style: null,
    });
  }
  return out;
}

/** What the organiser states (events.audience_age / audience_style), or null when they said nothing. */
function organiserAudience(event: Row): AudienceDTO | null {
  const age = typeof event.audience_age === "string" && event.audience_age ? event.audience_age : null;
  const style = typeof event.audience_style === "string" && event.audience_style ? event.audience_style : null;
  return age || style ? { source: "organiser", age, genres: [], style } : null;
}

/**
 * `audience` for each of the given event rows (they carry slug, audience_age, audience_style):
 * the buyers' figures when at least one reached its minimum, otherwise what the organiser
 * states, otherwise null.
 */
export async function audiences(q: Queryable, events: Row[]): Promise<Map<string, AudienceDTO | null>> {
  const fromBuyers = await buyersAudience(q, events.map((e) => e.slug));
  return new Map(events.map((e) => [e.slug, fromBuyers.get(e.slug) ?? organiserAudience(e)]));
}
