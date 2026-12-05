// POST /api/admin/sync: upsert venues ("clubs"), events and ticket types.
// Never deletes anything and never touches `sold`.
// Fields added after the first version (coordinates, pass terms, early birds, audience, poster
// pictures, SoundCloud track) are optional: a payload without them keeps working and leaves
// what is stored untouched.
import type { Db } from "../db";
import { AppError } from "../errors";
import { isMediaId, missingMedia } from "./media";
import { isCurrencyCode, toMinorUnits } from "@shared/money";
import { isClockTime, isIsoDate, isValidTimeZone } from "@shared/time";
import { isPlainObject, isSlug, parseAgeRange, soundcloudTrackUrl } from "@shared/validation";
import { LIFETIME_MONTHS } from "./passes";

export interface SyncDefaults {
  currency: string;
  timezone: string;
}

interface ClubIn {
  slug: string; name: string; city: string; address: string; genres: string;
  commission_percent: number; stripe_account: string | null;
  type: "club" | "festival"; country: string; timezone: string; currency: string;
  /** undefined = not in the payload (keep what is stored); null = clear. */
  location: { latitude: number; longitude: number } | null | undefined;
  /** undefined = not in the payload (keep what is stored). */
  pass_accepted: boolean | undefined;
  pass_fee_percent: number | undefined;
  /** The venue's photo (a media id from POST /api/admin/media). undefined = keep; null = clear. */
  image: string | null | undefined;
}
interface PassPlanIn { id: string; name: string; months: number; lifetime: boolean; price: number | null; events_per_month: number }
interface PassesIn { enabled: boolean; currency: string; plans: PassPlanIn[] }
interface TicketTypeIn {
  id: string; name: string; price: number; capacity: number;
  /** undefined = not in the payload (keep what is stored; false for a new ticket type). */
  early_bird: boolean | undefined;
  /** Our share on this ticket type. undefined = not in the payload (keep what is stored); null = use the venue's. */
  commission_percent: number | null | undefined;
}
interface EventIn {
  slug: string; club: string; title: string; date: string; end_date: string | null; doors: string;
  min_age: number; lineup: string; description: string; ticket_types: TicketTypeIn[];
  /** undefined = not in the payload (keep what is stored). */
  pass_seats: number | undefined;
  pass_ticket_type: string | null | undefined;
  /** Early birds. undefined = not in the payload (keep what is stored); null = no early access. */
  early_access: { opens_at: string; public_sale_at: string } | null | undefined;
  /** What the organiser says about the crowd. undefined = not in the payload (keep what is stored); null = nothing. */
  audience_age: string | null | undefined;
  audience_style: string | null | undefined;
  /** A picture of the event's own for its poster (media id); null = use the venue's photo. undefined = keep. */
  image: string | null | undefined;
  /** A track by the main artist (normalised soundcloud.com URL). undefined = keep; null = none. */
  soundcloud_url: string | null | undefined;
}

interface DiscoverIn {
  slug: string; name: string; type: "club" | "festival"; city: string; country: string;
  latitude: number | null; longitude: number | null; genres: string; date: string; end_date: string | null;
  official_url: string; verified_on: string;
}

export interface SyncResult {
  ok: true;
  clubs: number;
  events: number;
  ticket_types: number;
  /** Present only when the payload had a `passes` key. */
  pass_plans?: number;
  /** Present only when the payload had a `discover` key: listings now stored. */
  discover?: number;
}

const MAX_ITEMS = 5000;

/** Accepts "a, b" or ["a","b"] (YAML front matter gives either). */
function text(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number")) v = v.join(", ");
  if (typeof v === "number") v = String(v);
  if (typeof v !== "string" || v.length > max) return null;
  return v.trim();
}

/** An ISO-8601 instant with a time and an explicit zone ("2027-01-02T09:00:00Z", "...+01:00"), as UTC; null if it is not one. */
function instant(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) || !isIsoDate(v.slice(0, 10))) return null;
  const at = new Date(v);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

function parseClub(raw: unknown, at: string, defaults: SyncDefaults, errors: string[]): ClubIn | null {
  if (!isPlainObject(raw)) {
    errors.push(`${at}: must be an object`);
    return null;
  }
  const before = errors.length;
  const err = (m: string) => errors.push(`${at}: ${m}`);
  if (!isSlug(raw.slug)) err("'slug' is missing or not a valid slug");
  const name = text(raw.name, 200);
  if (!name) err("'name' is required (max 200 chars)");
  const city = text(raw.city, 120);
  if (city === null) err("'city' must be a string");
  const address = text(raw.address, 300);
  if (address === null) err("'address' must be a string");
  const genres = text(raw.genres, 300);
  if (genres === null) err("'genres' must be a string or list of strings");
  const pct = raw.commission_percent;
  if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100) {
    err("'commission_percent' must be a number from 0 to 100");
  }
  let account: string | null = null;
  if (raw.stripe_account !== undefined && raw.stripe_account !== null && raw.stripe_account !== "") {
    if (typeof raw.stripe_account === "string" && /^acct_[A-Za-z0-9]{1,64}$/.test(raw.stripe_account)) account = raw.stripe_account;
    else err("'stripe_account' must look like acct_... or be null");
  }
  const type = raw.type ?? "club";
  if (type !== "club" && type !== "festival") err("'type' must be \"club\" or \"festival\"");
  let country = "";
  if (raw.country !== undefined && raw.country !== null && raw.country !== "") {
    if (typeof raw.country === "string" && /^[A-Za-z]{2}$/.test(raw.country)) country = raw.country.toUpperCase();
    else err("'country' must be an ISO-3166 alpha-2 code");
  }
  const timezone = raw.timezone ?? defaults.timezone;
  if (!isValidTimeZone(timezone)) err("'timezone' must be an IANA timezone name");
  const currency = typeof raw.currency === "string" ? raw.currency.toLowerCase() : (raw.currency ?? defaults.currency);
  if (!isCurrencyCode(currency)) err("'currency' must be a 3-letter ISO-4217 code");
  // Coordinates: both or neither. Omitted keeps the stored value, null clears it.
  let location: ClubIn["location"];
  const hasLat = raw.latitude !== undefined;
  const hasLng = raw.longitude !== undefined;
  if (hasLat !== hasLng || (raw.latitude === null) !== (raw.longitude === null)) {
    err("'latitude' and 'longitude' must be given together");
  } else if (hasLat) {
    const { latitude: lat, longitude: lng } = raw;
    if (lat === null) location = null;
    else if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) err("'latitude' must be a number from -90 to 90");
    else if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) err("'longitude' must be a number from -180 to 180");
    else location = { latitude: lat, longitude: lng };
  }
  let passAccepted: boolean | undefined;
  if (raw.pass_accepted !== undefined && raw.pass_accepted !== null) {
    if (typeof raw.pass_accepted === "boolean") passAccepted = raw.pass_accepted;
    else err("'pass_accepted' must be true or false");
  }
  let passFee: number | undefined;
  if (raw.pass_fee_percent !== undefined && raw.pass_fee_percent !== null) {
    const fee = raw.pass_fee_percent;
    if (typeof fee === "number" && Number.isFinite(fee) && fee >= 0 && fee <= 100) passFee = fee;
    else err("'pass_fee_percent' must be a number from 0 to 100");
  }
  const image = parseImage(raw.image, err);
  if (errors.length > before) return null;
  return {
    location, pass_accepted: passAccepted, pass_fee_percent: passFee, image,
    slug: raw.slug as string, name: name!, city: city!, address: address!, genres: genres!,
    commission_percent: pct as number, stripe_account: account,
    type: type as "club" | "festival", country, timezone: timezone as string, currency: currency as string,
  };
}

function parseEvent(raw: unknown, at: string, errors: string[]): EventIn | null {
  if (!isPlainObject(raw)) {
    errors.push(`${at}: must be an object`);
    return null;
  }
  const before = errors.length;
  const err = (m: string) => errors.push(`${at}: ${m}`);
  if (!isSlug(raw.slug)) err("'slug' is missing or not a valid slug");
  if (!isSlug(raw.club)) err("'club' must be a club slug");
  const title = text(raw.title, 200);
  if (!title) err("'title' is required (max 200 chars)");
  if (!isIsoDate(raw.date)) err("'date' must be YYYY-MM-DD");
  let endDate: string | null = null;
  if (raw.end_date !== undefined && raw.end_date !== null && raw.end_date !== "") {
    if (!isIsoDate(raw.end_date)) err("'end_date' must be YYYY-MM-DD or null");
    else if (isIsoDate(raw.date) && raw.end_date < raw.date) err("'end_date' must not be before 'date'");
    else if (raw.end_date !== raw.date) endDate = raw.end_date;
  }
  let doors = "";
  if (raw.doors !== undefined && raw.doors !== null && raw.doors !== "") {
    // Tolerate "23:00:00" (str() of a YAML time).
    const d = typeof raw.doors === "string" ? raw.doors.trim().slice(0, 5) : raw.doors;
    if (isClockTime(d)) doors = d;
    else err("'doors' must be HH:MM");
  }
  const minAge = raw.min_age ?? 18;
  if (typeof minAge !== "number" || !Number.isInteger(minAge) || minAge < 0 || minAge > 99) err("'min_age' must be an integer from 0 to 99");
  const lineup = text(raw.lineup, 2000);
  if (lineup === null) err("'lineup' must be a string or list of strings");
  const description = text(raw.description, 10_000);
  if (description === null) err("'description' must be a string");
  const types: TicketTypeIn[] = [];
  if (!Array.isArray(raw.ticket_types) || raw.ticket_types.length === 0 || raw.ticket_types.length > 50) {
    err("'ticket_types' must be a non-empty array (max 50)");
  } else {
    const seen = new Set<string>();
    raw.ticket_types.forEach((t, i) => {
      const tat = `ticket_types[${i}]`;
      if (!isPlainObject(t)) return err(`${tat} must be an object`);
      if (!isSlug(t.id)) return err(`${tat}.id is missing or invalid`);
      if (seen.has(t.id)) return err(`${tat}.id '${t.id}' is duplicated`);
      seen.add(t.id);
      const name = text(t.name, 120);
      if (!name) return err(`${tat}.name is required`);
      if (typeof t.price !== "number" || !Number.isFinite(t.price) || t.price <= 0) return err(`${tat}.price must be a positive number`);
      if (typeof t.capacity !== "number" || !Number.isInteger(t.capacity) || t.capacity < 0 || t.capacity > 10_000_000) {
        return err(`${tat}.capacity must be a non-negative integer`);
      }
      // Early birds: the flag, and a commission of its own for this ticket type.
      let earlyBird: boolean | undefined;
      if (t.early_bird !== undefined && t.early_bird !== null) {
        if (typeof t.early_bird !== "boolean") return err(`${tat}.early_bird must be true or false`);
        earlyBird = t.early_bird;
      }
      const pct = t.commission_percent;
      if (pct !== undefined && pct !== null && (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100)) {
        return err(`${tat}.commission_percent must be a number from 0 to 100, or null`);
      }
      types.push({ id: t.id, name, price: t.price, capacity: t.capacity, early_bird: earlyBird, commission_percent: pct as number | null | undefined });
    });
  }
  // Early access: two instants given together (or both null to switch it off). Left out
  // altogether, the stored window stays.
  let earlyAccess: EventIn["early_access"];
  const blank = (v: unknown) => v === null || v === "";
  const [opens, publicSale] = [raw.early_opens_at, raw.public_sale_at];
  if ((opens === undefined) !== (publicSale === undefined) || (opens !== undefined && blank(opens) !== blank(publicSale))) {
    err("'early_opens_at' and 'public_sale_at' must be given together (both an ISO-8601 time, or both null)");
  } else if (opens !== undefined) {
    if (blank(opens)) earlyAccess = null;
    else {
      const [from, until] = [instant(opens), instant(publicSale)];
      if (!from) err("'early_opens_at' must be an ISO-8601 UTC time such as 2027-01-02T09:00:00Z, or null");
      if (!until) err("'public_sale_at' must be an ISO-8601 UTC time such as 2027-01-09T09:00:00Z, or null");
      if (from && until) {
        if (from >= until) err("'early_opens_at' must be before 'public_sale_at'");
        else earlyAccess = { opens_at: from, public_sale_at: until };
      }
    }
  }
  if (earlyAccess && types.length && types.every((t) => t.early_bird === false)) {
    err("early access needs at least one ticket type with 'early_bird': true");
  }
  // The crowd as the organiser describes it: an age range and a few plain words.
  let audienceAge: EventIn["audience_age"];
  if (raw.audience_age !== undefined) {
    if (blank(raw.audience_age)) audienceAge = null;
    else if (typeof raw.audience_age === "string" && /^\d{2}-\d{2}$/.test(raw.audience_age) && parseAgeRange(raw.audience_age)) audienceAge = raw.audience_age;
    else err("'audience_age' must look like \"25-35\" (two two-digit ages, the lower one first), or be null");
  }
  let audienceStyle: EventIn["audience_style"];
  if (raw.audience_style !== undefined) {
    const style = typeof raw.audience_style === "string" ? raw.audience_style.trim() : raw.audience_style;
    if (blank(style)) audienceStyle = null;
    else if (typeof style === "string" && style.length <= 120 && !/[\u0000-\u001f\u007f]/.test(style)) audienceStyle = style;
    else err("'audience_style' must be one line of text of at most 120 characters, or null");
  }
  // Pass seats: how many pass holders may reserve, and which ticket type they take a seat of
  // (its price is the basis of the venue's fee).
  let passSeats: number | undefined;
  if (raw.pass_seats !== undefined && raw.pass_seats !== null) {
    if (typeof raw.pass_seats !== "number" || !Number.isInteger(raw.pass_seats) || raw.pass_seats < 0) err("'pass_seats' must be a non-negative integer");
    else passSeats = raw.pass_seats;
  }
  let passType: string | null | undefined;
  if (raw.pass_ticket_type !== undefined) {
    if (raw.pass_ticket_type === null || raw.pass_ticket_type === "") passType = null;
    else if (typeof raw.pass_ticket_type !== "string" || !types.some((t) => t.id === raw.pass_ticket_type)) {
      err("'pass_ticket_type' must be the id of one of this event's ticket types");
    } else passType = raw.pass_ticket_type;
  }
  if (passSeats && !passType) err("'pass_ticket_type' is required when 'pass_seats' is above 0");
  // Every pass place is also a seat of the pass ticket type, so it cannot offer more than that type holds.
  const passCapacity = types.find((t) => t.id === passType)?.capacity;
  if (passSeats && passCapacity !== undefined && passSeats > passCapacity) {
    err(`'pass_seats' (${passSeats}) must not exceed the capacity of ticket type '${passType}' (${passCapacity})`);
  }
  const image = parseImage(raw.image, err);
  let soundcloud: string | null | undefined;
  if (raw.soundcloud_url !== undefined) {
    if (blank(raw.soundcloud_url)) soundcloud = null;
    else if ((soundcloud = soundcloudTrackUrl(raw.soundcloud_url)) === null) {
      err("'soundcloud_url' must be the https://soundcloud.com/<artist>/<track> link of one track, or null");
    }
  }
  if (errors.length > before) return null;
  return {
    slug: raw.slug as string, club: raw.club as string, title: title!, date: raw.date as string, end_date: endDate,
    doors, min_age: minAge as number, lineup: lineup!, description: description!, ticket_types: types,
    pass_seats: passSeats, pass_ticket_type: passType,
    early_access: earlyAccess, audience_age: audienceAge, audience_style: audienceStyle,
    image, soundcloud_url: soundcloud,
  };
}

/** A picture reference: a media id returned by POST /api/admin/media, or null/"" to clear. Left out = keep. */
function parseImage(v: unknown, err: (m: string) => void): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (isMediaId(v)) return v;
  err("'image' must be an id returned by POST /api/admin/media (<sha256>.jpg|png|webp), or null");
  return undefined;
}

/**
 * A "discover" listing. Everything in it was collected from the web, so it is validated
 * strictly: plain bounded text, real dates, coordinates in range, and an absolute https URL
 * without credentials. The URL is only ever stored and shown as a link.
 */
function parseDiscover(raw: unknown, at: string, errors: string[]): DiscoverIn | null {
  if (!isPlainObject(raw)) {
    errors.push(`${at}: must be an object`);
    return null;
  }
  const before = errors.length;
  const err = (m: string) => errors.push(`${at}: ${m}`);
  const plain = (v: unknown, max: number) => (v === undefined || v === null ? "" : typeof v === "string" && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null);
  if (!isSlug(raw.slug)) err("'slug' is missing or not a valid slug");
  const name = plain(raw.name, 200);
  if (!name) err("'name' is required (plain text, max 200 chars)");
  if (raw.type !== "club" && raw.type !== "festival") err("'type' must be \"club\" or \"festival\"");
  const city = plain(raw.city, 120);
  if (city === null) err("'city' must be plain text (max 120 chars)");
  let country = "";
  if (raw.country !== undefined && raw.country !== null && raw.country !== "") {
    if (typeof raw.country === "string" && /^[A-Za-z]{2}$/.test(raw.country)) country = raw.country.toUpperCase();
    else err("'country' must be an ISO-3166 alpha-2 code");
  }
  const genres = plain(raw.genres, 300);
  if (genres === null) err("'genres' must be plain text (max 300 chars)");
  const lat = raw.latitude ?? null;
  const lng = raw.longitude ?? null;
  if ((lat === null) !== (lng === null)) err("'latitude' and 'longitude' must be given together");
  else if (lat !== null) {
    if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) err("'latitude' must be a number from -90 to 90");
    if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) err("'longitude' must be a number from -180 to 180");
  }
  if (!isIsoDate(raw.date)) err("'date' must be YYYY-MM-DD");
  let endDate: string | null = null;
  if (raw.end_date !== undefined && raw.end_date !== null && raw.end_date !== "") {
    if (!isIsoDate(raw.end_date)) err("'end_date' must be YYYY-MM-DD or null");
    else if (isIsoDate(raw.date) && raw.end_date < raw.date) err("'end_date' must not be before 'date'");
    else if (raw.end_date !== raw.date) endDate = raw.end_date;
  }
  let url = "";
  try {
    const u = typeof raw.official_url === "string" && raw.official_url.length <= 500 && !/[\s\u0000-\u001f"'<>\\]/.test(raw.official_url) ? new URL(raw.official_url) : null;
    if (u && u.protocol === "https:" && !u.username && !u.password && u.hostname.includes(".")) url = u.href;
  } catch {
    /* reported below */
  }
  if (!url) err("'official_url' must be an absolute https:// URL (max 500 chars, no credentials)");
  let verified = "";
  if (raw.verified_on !== undefined && raw.verified_on !== null && raw.verified_on !== "") {
    if (isIsoDate(raw.verified_on)) verified = raw.verified_on;
    else err("'verified_on' must be YYYY-MM-DD or empty");
  }
  if (errors.length > before) return null;
  return {
    slug: raw.slug as string, name: name!, type: raw.type as "club" | "festival", city: city!, country,
    latitude: lat as number | null, longitude: lng as number | null, genres: genres!, date: raw.date as string, end_date: endDate,
    official_url: url, verified_on: verified,
  };
}

function parsePasses(raw: unknown, errors: string[]): (PassesIn & { prices: (number | null)[] }) | null {
  const err = (m: string) => errors.push(`passes: ${m}`);
  if (!isPlainObject(raw)) {
    err("must be an object with 'enabled', 'currency' and 'plans'");
    return null;
  }
  const before = errors.length;
  if (typeof raw.enabled !== "boolean") err("'enabled' must be true or false");
  const currency = typeof raw.currency === "string" ? raw.currency.toLowerCase() : raw.currency;
  if (!isCurrencyCode(currency)) err("'currency' must be a 3-letter ISO-4217 code");
  const plans: PassPlanIn[] = [];
  const prices: (number | null)[] = [];
  if (!Array.isArray(raw.plans) || raw.plans.length > 20) err("'plans' must be an array (max 20)");
  else {
    const seen = new Set<string>();
    raw.plans.forEach((p, i) => {
      const at = `plans[${i}]`;
      if (!isPlainObject(p)) return err(`${at} must be an object`);
      if (!isSlug(p.id)) return err(`${at}.id is missing or invalid`);
      if (seen.has(p.id)) return err(`${at}.id '${p.id}' is duplicated`);
      seen.add(p.id);
      const name = text(p.name, 120);
      if (!name) return err(`${at}.name is required`);
      if (p.lifetime !== undefined && p.lifetime !== null && typeof p.lifetime !== "boolean") return err(`${at}.lifetime must be true or false`);
      const lifetime = p.lifetime === true;
      // A lifetime plan has no length: it is stored as LIFETIME_MONTHS so validity checks stay the same.
      if (lifetime && p.months !== undefined && p.months !== null) return err(`${at}.months must be left out for a lifetime plan`);
      if (!lifetime && (typeof p.months !== "number" || !Number.isInteger(p.months) || p.months < 1 || p.months > 36)) return err(`${at}.months must be an integer from 1 to 36`);
      const months = lifetime ? LIFETIME_MONTHS : (p.months as number);
      if (typeof p.events_per_month !== "number" || !Number.isInteger(p.events_per_month) || p.events_per_month < 1 || p.events_per_month > 100) {
        return err(`${at}.events_per_month must be an integer from 1 to 100`);
      }
      let minor: number | null = null;
      if (p.price !== null && p.price !== undefined) {
        if (typeof p.price !== "number" || !Number.isFinite(p.price) || p.price <= 0) return err(`${at}.price must be a positive number or null`);
        minor = isCurrencyCode(currency) ? toMinorUnits(p.price, currency) : null;
        if (minor === null && isCurrencyCode(currency)) return err(`${at}.price ${p.price} is not a valid ${currency.toUpperCase()} amount`);
      }
      plans.push({ id: p.id, name, months, lifetime, price: (p.price as number | null | undefined) ?? null, events_per_month: p.events_per_month });
      prices.push(minor);
    });
  }
  if (errors.length > before) return null;
  return { enabled: raw.enabled as boolean, currency: currency as string, plans, prices };
}

/** Validates the whole payload first, then applies it in one transaction (all or nothing). */
export async function applySync(db: Db, body: unknown, defaults: SyncDefaults): Promise<SyncResult> {
  if (!isPlainObject(body)) throw new AppError(400, "invalid_request", "Body must be a JSON object with 'clubs' and/or 'events'.");
  const rawClubs = body.clubs ?? [];
  const rawEvents = body.events ?? [];
  if (!Array.isArray(rawClubs) || !Array.isArray(rawEvents)) {
    throw new AppError(400, "invalid_request", "'clubs' and 'events' must be arrays.");
  }
  if (rawClubs.length > MAX_ITEMS || rawEvents.length > MAX_ITEMS) {
    throw new AppError(400, "invalid_request", `At most ${MAX_ITEMS} clubs and ${MAX_ITEMS} events per call.`);
  }
  const errors: string[] = [];
  const clubs = rawClubs.map((c, i) => parseClub(c, `clubs[${i}]`, defaults, errors));
  const events = rawEvents.map((e, i) => parseEvent(e, `events[${i}]`, errors));
  // `discover` is the complete current list (stored listings missing from it are removed);
  // no key at all leaves the stored listings alone.
  let discover: (DiscoverIn | null)[] | undefined;
  if (body.discover !== undefined) {
    if (!Array.isArray(body.discover) || body.discover.length > MAX_ITEMS) errors.push(`discover: must be an array (max ${MAX_ITEMS})`);
    else {
      discover = body.discover.map((d, i) => parseDiscover(d, `discover[${i}]`, errors));
      const seen = new Set<string>();
      discover.forEach((d, i) => {
        if (!d) return;
        if (seen.has(d.slug)) errors.push(`discover[${i}]: slug '${d.slug}' is duplicated`);
        seen.add(d.slug);
      });
    }
  }
  // No `passes` key: the stored pass configuration is left exactly as it is.
  const passes = body.passes === undefined ? undefined : parsePasses(body.passes, errors);

  // Every event must point at a club in this payload or already stored; prices are converted
  // to minor units of that club's currency.
  const currencyByClub = new Map<string, string>();
  for (const c of clubs) if (c) currencyByClub.set(c.slug, c.currency);
  const missing = [...new Set(events.filter((e) => e && !currencyByClub.has(e.club)).map((e) => e!.club))];
  if (missing.length) {
    const rows = await db.query<{ slug: string; currency: string }>("SELECT slug, currency FROM clubs WHERE slug = ANY($1)", [missing]);
    for (const r of rows) currencyByClub.set(r.slug, r.currency);
  }
  const prices = new Map<string, number>();
  events.forEach((e, i) => {
    if (!e) return;
    const currency = currencyByClub.get(e.club);
    if (!currency) return void errors.push(`events[${i}]: unknown club '${e.club}'`);
    for (const t of e.ticket_types) {
      const minor = toMinorUnits(t.price, currency);
      if (minor === null) errors.push(`events[${i}]: ticket type '${t.id}' price ${t.price} is not a valid ${currency.toUpperCase()} amount`);
      else prices.set(`${e.slug}\n${t.id}`, minor);
    }
  });
  // Pictures are uploaded first (POST /api/admin/media); a sync may only name stored ones.
  const pictures = [...clubs, ...events].map((x) => x?.image).filter((id): id is string => typeof id === "string");
  for (const id of await missingMedia(db, pictures)) errors.push(`image '${id}' has not been uploaded (POST /api/admin/media first)`);
  if (errors.length) {
    const shown = errors.slice(0, 20).join("; ");
    throw new AppError(400, "invalid_request", `Nothing was changed. ${errors.length} problem(s): ${shown}`);
  }

  let typeCount = 0;
  await db.tx(async (q) => {
    for (const c of clubs as ClubIn[]) {
      await q.query(
        `INSERT INTO clubs (slug, name, city, address, genres, commission_percent, stripe_account, type, country, timezone, currency,
                            latitude, longitude, pass_accepted, pass_fee_percent, image)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, COALESCE($15::boolean, FALSE), COALESCE($16::float8, 0), $17)
         ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, city=EXCLUDED.city, address=EXCLUDED.address,
           genres=EXCLUDED.genres, commission_percent=EXCLUDED.commission_percent, stripe_account=EXCLUDED.stripe_account,
           type=EXCLUDED.type, country=EXCLUDED.country, timezone=EXCLUDED.timezone, currency=EXCLUDED.currency,
           latitude = CASE WHEN $14::boolean THEN EXCLUDED.latitude ELSE clubs.latitude END,
           longitude = CASE WHEN $14::boolean THEN EXCLUDED.longitude ELSE clubs.longitude END,
           pass_accepted = COALESCE($15::boolean, clubs.pass_accepted),
           pass_fee_percent = COALESCE($16::float8, clubs.pass_fee_percent),
           image = CASE WHEN $18::boolean THEN EXCLUDED.image ELSE clubs.image END`,
        [
          c.slug, c.name, c.city, c.address, c.genres, c.commission_percent, c.stripe_account, c.type, c.country, c.timezone, c.currency,
          c.location?.latitude ?? null, c.location?.longitude ?? null, c.location !== undefined,
          c.pass_accepted ?? null, c.pass_fee_percent ?? null, c.image ?? null, c.image !== undefined,
        ],
      );
    }
    for (const e of events as EventIn[]) {
      await q.query(
        // `pass_reserved` is deliberately absent, like `sold` below. The early-access window and
        // the audience fields, the poster picture and the track are written only when the payload
        // carries them ($16, $18, $20, $22, $24).
        `INSERT INTO events (slug, club_slug, title, date, end_date, last_date, doors, min_age, lineup, description, pass_seats, pass_ticket_type,
                             early_opens_at, public_sale_at, audience_age, audience_style, image, soundcloud_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, COALESCE($11::int, 0), $12, $14::timestamptz, $15::timestamptz, $17, $19, $21, $23)
         ON CONFLICT (slug) DO UPDATE SET club_slug=EXCLUDED.club_slug, title=EXCLUDED.title, date=EXCLUDED.date,
           end_date=EXCLUDED.end_date, last_date=EXCLUDED.last_date, doors=EXCLUDED.doors, min_age=EXCLUDED.min_age,
           lineup=EXCLUDED.lineup, description=EXCLUDED.description,
           pass_seats = COALESCE($11::int, events.pass_seats),
           pass_ticket_type = CASE WHEN $13::boolean THEN EXCLUDED.pass_ticket_type ELSE events.pass_ticket_type END,
           early_opens_at = CASE WHEN $16::boolean THEN EXCLUDED.early_opens_at ELSE events.early_opens_at END,
           public_sale_at = CASE WHEN $16::boolean THEN EXCLUDED.public_sale_at ELSE events.public_sale_at END,
           audience_age = CASE WHEN $18::boolean THEN EXCLUDED.audience_age ELSE events.audience_age END,
           audience_style = CASE WHEN $20::boolean THEN EXCLUDED.audience_style ELSE events.audience_style END,
           image = CASE WHEN $22::boolean THEN EXCLUDED.image ELSE events.image END,
           soundcloud_url = CASE WHEN $24::boolean THEN EXCLUDED.soundcloud_url ELSE events.soundcloud_url END`,
        [
          e.slug, e.club, e.title, e.date, e.end_date, e.end_date ?? e.date, e.doors, e.min_age, e.lineup, e.description,
          e.pass_seats ?? null, e.pass_ticket_type ?? null, e.pass_ticket_type !== undefined,
          e.early_access?.opens_at ?? null, e.early_access?.public_sale_at ?? null, e.early_access !== undefined,
          e.audience_age ?? null, e.audience_age !== undefined, e.audience_style ?? null, e.audience_style !== undefined,
          e.image ?? null, e.image !== undefined, e.soundcloud_url ?? null, e.soundcloud_url !== undefined,
        ],
      );
      for (const [position, t] of e.ticket_types.entries()) {
        // `sold` is deliberately absent from the UPDATE list. `early_bird` and the ticket
        // type's own commission change only when the payload carries them.
        await q.query(
          `INSERT INTO ticket_types (event_slug, id, name, price_cents, capacity, sold, position, early_bird, commission_percent)
           VALUES ($1,$2,$3,$4,$5,0,$6, COALESCE($7::boolean, FALSE), $8::float8)
           ON CONFLICT (event_slug, id) DO UPDATE SET name=EXCLUDED.name, price_cents=EXCLUDED.price_cents,
             capacity=EXCLUDED.capacity, position=EXCLUDED.position,
             early_bird = COALESCE($7::boolean, ticket_types.early_bird),
             commission_percent = CASE WHEN $9::boolean THEN EXCLUDED.commission_percent ELSE ticket_types.commission_percent END`,
          [
            e.slug, t.id, t.name, prices.get(`${e.slug}\n${t.id}`), t.capacity, position,
            t.early_bird ?? null, t.commission_percent ?? null, t.commission_percent !== undefined,
          ],
        );
        typeCount++;
      }
    }
    // An early-access window with nothing to sell in it would leave the event unbuyable until
    // the public sale. Checked on what is now stored (a payload may leave either side out);
    // throwing here rolls the whole sync back.
    const withoutEarlyBird = await q.query<{ slug: string }>(
      `SELECT e.slug FROM events e
        WHERE e.slug = ANY($1) AND e.early_opens_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM ticket_types t WHERE t.event_slug = e.slug AND t.early_bird)
        ORDER BY e.slug`,
      [(events as EventIn[]).map((e) => e.slug)],
    );
    if (withoutEarlyBird.length) {
      const shown = withoutEarlyBird.slice(0, 20).map((r) => `event '${r.slug}': early access needs at least one ticket type with 'early_bird': true`).join("; ");
      throw new AppError(400, "invalid_request", `Nothing was changed. ${withoutEarlyBird.length} problem(s): ${shown}`);
    }
    if (discover) {
      const list = discover as DiscoverIn[];
      await q.query("DELETE FROM discover_listings WHERE NOT (slug = ANY($1))", [list.map((d) => d.slug)]);
      for (const d of list) {
        await q.query(
          `INSERT INTO discover_listings (slug, name, type, city, country, latitude, longitude, genres, date, end_date, last_date, official_url, verified_on)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, type=EXCLUDED.type, city=EXCLUDED.city, country=EXCLUDED.country,
             latitude=EXCLUDED.latitude, longitude=EXCLUDED.longitude, genres=EXCLUDED.genres, date=EXCLUDED.date, end_date=EXCLUDED.end_date,
             last_date=EXCLUDED.last_date, official_url=EXCLUDED.official_url, verified_on=EXCLUDED.verified_on`,
          [d.slug, d.name, d.type, d.city, d.country, d.latitude, d.longitude, d.genres, d.date, d.end_date, d.end_date ?? d.date, d.official_url, d.verified_on],
        );
      }
    }
    if (passes) {
      await q.query(
        "INSERT INTO pass_config (id, enabled, currency) VALUES (TRUE, $1, $2) ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, currency = EXCLUDED.currency",
        [passes.enabled, passes.currency],
      );
      // The payload is the full list: plans it no longer names stay stored (sold passes refer
      // to them) but are taken off sale.
      await q.query("UPDATE pass_plans SET listed = FALSE WHERE NOT (id = ANY($1))", [passes.plans.map((p) => p.id)]);
      for (const [position, p] of passes.plans.entries()) {
        await q.query(
          `INSERT INTO pass_plans (id, name, months, price_cents, events_per_month, position, listed, lifetime) VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7)
           ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, months=EXCLUDED.months, price_cents=EXCLUDED.price_cents,
             events_per_month=EXCLUDED.events_per_month, position=EXCLUDED.position, listed=TRUE, lifetime=EXCLUDED.lifetime`,
          [p.id, p.name, p.months, passes.prices[position], p.events_per_month, position, p.lifetime],
        );
      }
    }
  });
  return {
    ok: true, clubs: clubs.length, events: events.length, ticket_types: typeCount,
    ...(passes ? { pass_plans: passes.plans.length } : {}),
    ...(discover ? { discover: discover.length } : {}),
  };
}
