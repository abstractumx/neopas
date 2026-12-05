// The optional taste profile of an account (genres, age group, kind of night, cities) and
// what is suggested from it. Information and suggestions only: nothing here is ever a
// condition for buying. The answers live on the users row, so deleting the account deletes them.
import type { Db } from "../db";
import { badRequest } from "../errors";
import { toUser } from "./auth";
import { catalogueChoices, listAllEvents } from "./events";
import type { AgeGroup, EventDTO, ProfileDTO, RecommendationReason, RecommendationsDTO, UserDTO, VenueType } from "@shared/types";
import {
  AGE_GROUPS, isPlainObject, MAX_PROFILE_CITIES, MAX_PROFILE_GENRES, MAX_PROFILE_VALUE, NIGHT_TYPES, parseAgeRange, splitGenres,
} from "@shared/validation";

export const MAX_RECOMMENDATIONS = 30;
const REASON_ORDER: RecommendationReason[] = ["genre", "city", "night_type", "age"];

/** A list of short strings: trimmed, de-duplicated (ignoring case), at most `max` of them. */
function shortList(v: unknown, name: string, max: number): string[] {
  if (!Array.isArray(v)) throw badRequest(`'${name}' must be a list.`);
  const seen = new Map<string, string>();
  for (const item of v) {
    if (typeof item !== "string") throw badRequest(`'${name}' must be a list of strings.`);
    const value = item.trim();
    if (!value) continue;
    if (value.length > MAX_PROFILE_VALUE) throw badRequest(`Each of '${name}' can have at most ${MAX_PROFILE_VALUE} characters.`);
    if (!seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
  }
  if (seen.size > max) throw badRequest(`Choose at most ${max} ${name}.`);
  return [...seen.keys()];
}

/**
 * Saves the taste profile. Every field is optional: one left out keeps what is stored, `[]`
 * or `null` clears it, and an empty profile is a valid one. Genres and cities must be among
 * those of the catalogue (cities are matched ignoring case and stored as the catalogue
 * spells them). The first save, even an empty one, marks the profile as completed.
 */
export async function updateTasteProfile(db: Db, user: UserDTO, body: unknown, deps: { now?: Date } = {}): Promise<UserDTO> {
  if (!isPlainObject(body)) throw badRequest("Body must be a JSON object.");
  const now = (deps.now ?? new Date()).toISOString();
  const current = user.profile;
  const choices = await catalogueChoices(db);

  let genres = current.genres;
  if (body.genres !== undefined) {
    genres = shortList(body.genres, "genres", MAX_PROFILE_GENRES);
    const unknown = genres.find((g) => !choices.genres.includes(g));
    if (unknown !== undefined) throw badRequest(`'${unknown}' is not one of the genres on offer.`);
  }
  let cities = current.cities;
  if (body.cities !== undefined) {
    const spelled = new Map(choices.cities.map((c) => [c.toLowerCase(), c]));
    cities = shortList(body.cities, "cities", MAX_PROFILE_CITIES).map((c) => {
      const city = spelled.get(c);
      if (city === undefined) throw badRequest(`'${c}' is not one of the cities on offer.`);
      return city;
    });
  }
  let ageGroup = current.age_group;
  if (body.age_group !== undefined) {
    if (body.age_group !== null && !(AGE_GROUPS as readonly unknown[]).includes(body.age_group)) {
      throw badRequest(`'age_group' must be one of ${AGE_GROUPS.join(", ")}, or null.`);
    }
    ageGroup = body.age_group as AgeGroup | null;
  }
  let nightTypes = current.night_types;
  if (body.night_types !== undefined) {
    const given = Array.isArray(body.night_types) ? body.night_types : null;
    if (!given || given.some((t) => !(NIGHT_TYPES as readonly unknown[]).includes(t))) throw badRequest("'night_types' must be a list of \"club\" and / or \"festival\".");
    nightTypes = NIGHT_TYPES.filter((t) => given.includes(t));
  }

  const rows = await db.query(
    `UPDATE users SET genres = $2::text[], age_group = $3, night_types = $4::text[], cities = $5::text[],
            profile_completed_at = COALESCE(profile_completed_at, $6::timestamptz), updated_at = $6::timestamptz
      WHERE id = $1 RETURNING *`,
    [user.id, genres, ageGroup, nightTypes, cities, now],
  );
  return toUser(rows[0]);
}

export function profileIsEmpty(p: ProfileDTO): boolean {
  return !p.genres.length && !p.cities.length && !p.night_types.length && !p.age_group;
}

/** Why an event fits a profile, in a fixed order; empty when it does not. */
export function matchReasons(profile: ProfileDTO, event: EventDTO): RecommendationReason[] {
  const reasons = new Set<RecommendationReason>();
  const venueGenres = splitGenres(event.venue.genres);
  if (profile.genres.some((g) => venueGenres.includes(g))) reasons.add("genre");
  const city = event.venue.city.trim().toLowerCase();
  if (city && profile.cities.some((c) => c.toLowerCase() === city)) reasons.add("city");
  if (profile.night_types.includes(event.venue.type as VenueType)) reasons.add("night_type");
  // The crowd's age as the event page shows it (the organiser's range or the buyers' most
  // common group) against the person's own group: any overlap counts.
  const mine = parseAgeRange(profile.age_group);
  const theirs = parseAgeRange(event.audience?.age);
  if (mine && theirs && Math.max(mine[0], theirs[0]) <= Math.min(mine[1], theirs[1])) reasons.add("age");
  return REASON_ORDER.filter((r) => reasons.has(r));
}

/**
 * Upcoming events that match the caller's profile on at least one count: more reasons
 * first, then the sooner date. Nothing for an empty profile.
 */
export async function listRecommendations(db: Db, user: UserDTO, opts: { now?: Date } = {}): Promise<RecommendationsDTO> {
  if (profileIsEmpty(user.profile)) return { events: [] };
  const events = await listAllEvents(db, { now: opts.now ?? new Date() });
  const matches = events
    .map((e) => ({ slug: e.slug, date: e.date, reasons: matchReasons(user.profile, e) }))
    .filter((m) => m.reasons.length > 0)
    .sort((a, b) => b.reasons.length - a.reasons.length || a.date.localeCompare(b.date) || a.slug.localeCompare(b.slug));
  return { events: matches.slice(0, MAX_RECOMMENDATIONS).map(({ slug, reasons }) => ({ slug, reasons })) };
}
