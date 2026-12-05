// Input validation shared by API routes (authoritative) and UI (early feedback).
import type { AgeGroup, CheckoutRequest, SignupRequest, VenueType, VoiceOrderRequest, VoiceTurn } from "./types";
import { isValidTimeZone } from "./time";

export const MAX_QUANTITY = 10;
export const MAX_TRANSCRIPT = 500;
export const MAX_HISTORY_TURNS = 8;
export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;
export const MAX_NAME = 120;
/** Taste profile: the answers on offer and how many can be picked. */
export const AGE_GROUPS: readonly AgeGroup[] = ["18-24", "25-34", "35-44", "45+"];
export const NIGHT_TYPES: readonly VenueType[] = ["club", "festival"];
export const MAX_PROFILE_GENRES = 10;
export const MAX_PROFILE_CITIES = 5;
/** Longest genre or city a profile can hold. */
export const MAX_PROFILE_VALUE = 40;

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const isSlug = (v: unknown): v is string => typeof v === "string" && SLUG.test(v);

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function isEmail(v: unknown): v is string {
  return typeof v === "string" && v.length <= 254 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(v);
}

/** Campaign tags end up in Stripe metadata and reports: keep them short and boring. */
export function cleanCampaign(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 100);
}

export function parseCheckoutRequest(body: unknown): Parsed<CheckoutRequest> {
  if (!isPlainObject(body)) return { ok: false, message: "Body must be a JSON object." };
  if (!isSlug(body.event)) return { ok: false, message: "'event' must be an event slug." };
  if (!isSlug(body.ticket_type)) return { ok: false, message: "'ticket_type' must be a ticket type id." };
  const q = body.quantity;
  if (typeof q !== "number" || !Number.isInteger(q) || q < 1 || q > MAX_QUANTITY) {
    return { ok: false, message: `'quantity' must be an integer from 1 to ${MAX_QUANTITY}.` };
  }
  if (body.campaign !== undefined && body.campaign !== null && typeof body.campaign !== "string") {
    return { ok: false, message: "'campaign' must be a string." };
  }
  return {
    ok: true,
    value: {
      event: body.event,
      ticket_type: body.ticket_type,
      quantity: q,
      campaign: cleanCampaign(body.campaign),
      // Anything but a literal `true` counts as not confirmed.
      age_confirmed: body.age_confirmed === true,
    },
  };
}

export function parseVoiceOrderRequest(body: unknown): Parsed<VoiceOrderRequest> {
  if (!isPlainObject(body)) return { ok: false, message: "Body must be a JSON object." };
  const transcript = typeof body.transcript === "string" ? body.transcript.trim() : "";
  if (!transcript) return { ok: false, message: "'transcript' must be a non-empty string." };
  if (transcript.length > MAX_TRANSCRIPT) {
    return { ok: false, message: `'transcript' must be at most ${MAX_TRANSCRIPT} characters.` };
  }
  let history: VoiceTurn[] = [];
  if (body.history !== undefined && body.history !== null) {
    if (!Array.isArray(body.history) || body.history.length > MAX_HISTORY_TURNS) {
      return { ok: false, message: `'history' must be an array of at most ${MAX_HISTORY_TURNS} turns.` };
    }
    for (const turn of body.history) {
      if (
        !isPlainObject(turn) ||
        (turn.role !== "user" && turn.role !== "assistant") ||
        typeof turn.content !== "string" ||
        !turn.content.trim() ||
        turn.content.length > MAX_TRANSCRIPT
      ) {
        return { ok: false, message: "'history' turns must be {role: 'user'|'assistant', content: string}." };
      }
    }
    history = body.history.map((t) => ({ role: t.role, content: t.content.trim() }));
  }
  if (body.timezone !== undefined && body.timezone !== null && !isValidTimeZone(body.timezone)) {
    return { ok: false, message: "'timezone' must be an IANA timezone name." };
  }
  return { ok: true, value: { transcript, history, timezone: (body.timezone as string | undefined) ?? undefined } };
}

/** Length is the only password rule: at least MIN_PASSWORD characters, no composition rules. */
export function passwordProblem(v: unknown): string | null {
  if (typeof v !== "string" || v.length < MIN_PASSWORD) return `Use a password of at least ${MIN_PASSWORD} characters.`;
  if (v.length > MAX_PASSWORD) return `Use a password of at most ${MAX_PASSWORD} characters.`;
  return null;
}

export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const email = v.trim().toLowerCase();
  return isEmail(email) ? email : null;
}

export function cleanName(v: unknown): string {
  return typeof v === "string" ? v.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, MAX_NAME) : "";
}

export function parseSignupRequest(body: unknown): Parsed<SignupRequest> {
  if (!isPlainObject(body)) return { ok: false, message: "Body must be a JSON object." };
  const email = normalizeEmail(body.email);
  if (!email) return { ok: false, message: "Enter a valid e-mail address." };
  const problem = passwordProblem(body.password);
  if (problem) return { ok: false, message: problem };
  const name = cleanName(body.name);
  if (!name) return { ok: false, message: "Enter your name." };
  if (body.age_confirmed !== true) return { ok: false, message: "You must confirm that you are of legal age (18+)." };
  return {
    ok: true,
    value: { email, password: body.password as string, name, age_confirmed: true, marketing_opt_in: body.marketing_opt_in === true },
  };
}

/** Ticket codes are upper-case base32; tolerate spaces, dashes and lower case from manual entry. */
export function normalizeTicketCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const code = v.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{8,64}$/.test(code) ? code : null;
}

/** "25-35" -> [25, 35]; "45+" -> [45, 200]. null for anything else (or a range that runs backwards). */
export function parseAgeRange(v: unknown): [number, number] | null {
  if (typeof v !== "string") return null;
  const open = /^(\d{2})\+$/.exec(v);
  if (open) return [Number(open[1]), 200];
  const range = /^(\d{2})-(\d{2})$/.exec(v);
  if (!range) return null;
  const [min, max] = [Number(range[1]), Number(range[2])];
  return min <= max ? [min, max] : null;
}

/** The catalogue's genre lists are free text ("Techno, House"): one lowercase entry per comma-separated item. */
export function splitGenres(v: unknown): string[] {
  if (typeof v !== "string") return [];
  return [...new Set(v.split(",").map((g) => g.trim().toLowerCase()).filter(Boolean))];
}

// SoundCloud pages that are not a single track (profile tabs, playlists, site sections).
const SOUNDCLOUD_NOT_TRACK = new Set(["sets", "likes", "tracks", "albums", "reposts", "followers", "following", "popular-tracks", "comments", "spotlight"]);
const SOUNDCLOUD_RESERVED = new Set(["discover", "search", "stream", "you", "upload", "charts", "pages", "terms-of-use", "imprint", "jobs", "settings", "messages", "notifications"]);
const SOUNDCLOUD_PART = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * A link to one SoundCloud track, normalised to https://soundcloud.com/<artist>/<track> (a
 * private share link keeps its /s-<token> part); null for anything else. Query and fragment are
 * dropped, so nothing but the track itself reaches the player.
 */
export function soundcloudTrackUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300) return null;
  let url: URL;
  try {
    url = new URL(v.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!["soundcloud.com", "www.soundcloud.com", "m.soundcloud.com"].includes(url.hostname)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2 || parts.length > 3 || !parts.every((p) => SOUNDCLOUD_PART.test(p))) return null;
  if (SOUNDCLOUD_RESERVED.has(parts[0].toLowerCase()) || SOUNDCLOUD_NOT_TRACK.has(parts[1].toLowerCase())) return null;
  if (parts.length === 3 && !/^s-[A-Za-z0-9]+$/.test(parts[2])) return null;
  return `https://soundcloud.com/${parts.join("/")}`;
}
