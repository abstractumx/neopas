// The owner's Development page (/development): the snapshot the agency tools publish, and the
// owner's own gate in front of it. The gate is modelled on the door scanner's staff PIN session
// (services/scan.ts) but shares nothing with it: OWNER_PASSPHRASE is the only thing that opens the
// page (never the staff PIN, never the admin token), with its own cookie, token and rate-limit
// key. The site's server key (authSecret() in backend/access.ts) only signs the cookie. Nothing
// here is reachable from /api/v1 or the iPhone app.
import type { Queryable } from "../db";
import { AppError, badRequest } from "../errors";
import { hmacHex, safeEqual } from "../security";
import { rateLimit } from "./ratelimit";
import type {
  DevAgent, DevBoardDTO, DevBoardSnapshot, DevComponent, DevDecision, DevFlow, DevHorizon, DevIssue, DevMilestone, DevNextItem,
  DevProgressItem, DevRelease, DevRoadmapItem, DevRoadmapStatus, DevSeverity, DevSize, DevSprint, DevWaitingItem,
} from "@shared/types";
import { isPlainObject } from "@shared/validation";

// ---------- the owner's gate ----------

export const OWNER_SESSION_SECONDS = 12 * 3600;
export const OWNER_PASSPHRASE_MIN = 12;
/** The shortest server key that may sign the cookie: the same floor authSecret() puts on AUTH_SECRET. */
export const OWNER_KEY_MIN = 32;
/** Sign-in attempts per address and window, right or wrong: the same as the staff PIN. */
export const OWNER_LOGIN_TRIES = 10;
export const OWNER_LOGIN_WINDOW_SECONDS = 900;

/** `__Host-` pins the cookie to this exact host over HTTPS; plain name on http://localhost. */
export const ownerCookieName = (production: boolean) => (production ? "__Host-owner_session" : "owner_session");

export type OwnerGate =
  /** A passphrase of at least 12 characters and the server key are there: the passphrase, and only it, opens the page. */
  | { state: "locked"; passphrase: string; secret: string }
  /** Something is missing: the page says it is not set up and shows nothing of the snapshot. */
  | { state: "not_configured"; missing: "passphrase" | "server_key" };

/**
 * How /development is protected. `passphrase` is OWNER_PASSPHRASE; `secret` is the site's server
 * key (authSecret(): AUTH_SECRET, or a per-process key on a development server), which signs the
 * session cookie. There is no open state: without a passphrase of at least 12 characters the page
 * is "not set up" everywhere, a development server included (it listens on the local network).
 * Without a server key of at least 32 characters it is "not set up" too: the passphrase never
 * stands in as the key.
 */
export function ownerGate(passphrase: string | undefined, secret: string | undefined): OwnerGate {
  if (!passphrase || passphrase.length < OWNER_PASSPHRASE_MIN) return { state: "not_configured", missing: "passphrase" };
  if (!secret || secret.length < OWNER_KEY_MIN) return { state: "not_configured", missing: "server_key" };
  return { state: "locked", passphrase, secret };
}

/**
 * What to do about a gate that is not set up, for the server log (never for the visitor, who is
 * only told the page is not set up), or null when the gate is locked. Names variables, never values.
 */
export function notSetUpHelp(gate: OwnerGate): string | null {
  if (gate.state === "locked") return null;
  return gate.missing === "passphrase"
    ? `[config] /development is not set up: OWNER_PASSPHRASE is unset or shorter than ${OWNER_PASSPHRASE_MIN} characters. Generate one (for example \`openssl rand -base64 18\`), put it in the site's environment (website/.env.local on a development machine) and restart.`
    : `[config] /development is not set up: AUTH_SECRET is unset or shorter than ${OWNER_KEY_MIN} characters, and it signs the owner's session. Set it (for example \`openssl rand -base64 48\`) in the site's environment and redeploy.`;
}

/** Writes that line to the server log; true when the gate is not set up. */
export function logNotSetUp(gate: OwnerGate): boolean {
  const help = notSetUpHelp(gate);
  if (help) console.error(help);
  return help !== null;
}

type LockedGate = Extract<OwnerGate, { state: "locked" }>;

/** The passphrase typed on /development against the configured one, compared in constant time. */
export function checkPassphrase(given: unknown, gate: OwnerGate): LockedGate {
  if (gate.state !== "locked") {
    logNotSetUp(gate);
    throw new AppError(503, "not_configured", "The Development page is not set up.");
  }
  // The configured value is read trimmed (backend/env.ts), so the typed one is trimmed too.
  const typed = typeof given === "string" ? given.trim() : "";
  if (!typed || typed.length > 1000 || !safeEqual(typed, gate.passphrase)) throw new AppError(401, "wrong_passphrase", "Wrong passphrase.");
  return gate;
}

/** What the server key signs: the expiry and the passphrase, so a new passphrase signs the owner out everywhere. */
const ownerSignature = (passphrase: string, secret: string, exp: string) => hmacHex(secret, `owner-session:${exp}:${passphrase}`);

/**
 * Session token: "<expiry>.<hmac>", keyed with the server key. The passphrase is part of what is
 * signed, not the key: a cookie that leaks cannot be used to guess the passphrase offline without
 * the server key as well.
 */
export function makeOwnerToken(passphrase: string, secret: string, now: Date = new Date()): string {
  const exp = String(Math.floor(now.getTime() / 1000) + OWNER_SESSION_SECONDS);
  return `${exp}.${ownerSignature(passphrase, secret, exp)}`;
}

export function isOwnerToken(token: string | undefined, passphrase: string | undefined, secret: string | undefined, now: Date = new Date()): boolean {
  if (!token || !passphrase || !secret) return false;
  const parts = token.split(".");
  if (parts.length !== 2 || !/^\d{1,12}$/.test(parts[0]) || !parts[1]) return false;
  return safeEqual(parts[1], ownerSignature(passphrase, secret, parts[0])) && Number(parts[0]) > now.getTime() / 1000;
}

/**
 * One sign-in attempt from `ip`. The attempt is counted before the passphrase is looked at
 * (10 per 15 minutes per address), which is what slows guessing. Returns the token for the cookie.
 */
export async function ownerLogin(q: Queryable, input: { passphrase: unknown; ip: string }, gate: OwnerGate, now: Date = new Date()): Promise<string> {
  await rateLimit(q, `owner:${input.ip}`, OWNER_LOGIN_TRIES, OWNER_LOGIN_WINDOW_SECONDS, now);
  const locked = checkPassphrase(input.passphrase, gate);
  return makeOwnerToken(locked.passphrase, locked.secret, now);
}

export type OwnerAccess = "not_configured" | "signed_out" | "signed_in";

/** What a request for /development may see. Only "signed_in" is shown the snapshot. */
export function ownerAccess(gate: OwnerGate, token: string | undefined, now: Date = new Date()): OwnerAccess {
  if (gate.state !== "locked") return "not_configured";
  return isOwnerToken(token, gate.passphrase, gate.secret, now) ? "signed_in" : "signed_out";
}

/** The Set-Cookie value that signs the owner's browser in for 12 hours or, with no token, out. */
export function ownerCookie(token: string | null, production: boolean): string {
  return [
    `${ownerCookieName(production)}=${token ?? ""}`,
    "Path=/",
    `Max-Age=${token ? OWNER_SESSION_SECONDS : 0}`,
    "HttpOnly",
    "SameSite=Strict",
    production ? "Secure" : "",
  ].filter(Boolean).join("; ");
}

// ---------- the snapshot ----------

export const MAX_SNAPSHOT_BYTES = 1024 * 1024;
/** The agreed shape is five levels deep at most; anything far beyond that is not a snapshot. */
const MAX_DEPTH = 12;

/**
 * Why a value cannot go into the jsonb column, or null: jsonb has no NUL character, and takes
 * only well-formed Unicode (a surrogate half without its other half is refused by the database).
 */
function unstorable(value: unknown, depth = 0): string | null {
  if (typeof value === "string") {
    if (value.includes("\u0000")) return "contains a NUL character (\\u0000), which cannot be stored";
    if (!value.isWellFormed()) return "contains text that is not well-formed Unicode (half of a surrogate pair), which cannot be stored";
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  if (depth >= MAX_DEPTH) return `is nested more than ${MAX_DEPTH} levels deep`;
  for (const [key, inner] of Object.entries(value)) {
    const problem = unstorable(key) ?? unstorable(inner, depth + 1);
    if (problem) return problem;
  }
  return null;
}

const iso = (v: unknown) => new Date(v as string | Date).toISOString();

/**
 * Stores the published snapshot whole (unknown fields included), replacing the previous one.
 * Refuses only what is not a snapshot at all; `skipped` says how many entries the page will
 * leave out because they do not have the agreed shape (see cleanSnapshot).
 */
export async function storeSnapshot(q: Queryable, body: unknown, now: Date = new Date()): Promise<{ ok: true; published_at: string; skipped: number }> {
  if (!isPlainObject(body) || typeof body.generated_at !== "string" || !body.generated_at.trim()) {
    throw badRequest("The body must be the development snapshot: a JSON object with a string 'generated_at'.");
  }
  const problem = unstorable(body);
  if (problem) throw badRequest(`The snapshot ${problem}.`);
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text) > MAX_SNAPSHOT_BYTES) throw new AppError(413, "payload_too_large", "The snapshot is larger than 1 MB.");
  const rows = await q.query<{ published_at: Date | string }>(
    `INSERT INTO dev_board (id, snapshot, published_at) VALUES (1, $1::jsonb, $2::timestamptz)
     ON CONFLICT (id) DO UPDATE SET snapshot = EXCLUDED.snapshot, published_at = EXCLUDED.published_at
     RETURNING published_at`,
    [text, now.toISOString()],
  );
  return { ok: true, published_at: iso(rows[0].published_at), skipped: cleanSnapshot(body).skipped };
}

/** The latest snapshot as the page shows it, or null when none has been published yet. */
export async function readBoard(q: Queryable): Promise<DevBoardDTO | null> {
  const row = (await q.query<{ snapshot: unknown; published_at: Date | string }>("SELECT snapshot, published_at FROM dev_board WHERE id = 1"))[0];
  if (!row) return null;
  return { ...cleanSnapshot(row.snapshot), published_at: iso(row.published_at) };
}

// ---------- reading a stored snapshot ----------
// The snapshot is written by agents, so the page never trusts its shape. One rule: an entry is
// shown when it has every required field of the agreed shape (shared/types.ts) with the right
// kind of value; otherwise it is left out and counted in `skipped`. Unknown fields are ignored.

type Raw = Record<string, unknown>;
type Tally = { skipped: number };

const HORIZONS: readonly DevHorizon[] = ["now", "next", "later"];
const ROADMAP_STATUSES: readonly DevRoadmapStatus[] = ["not_started", "in_progress", "blocked", "done"];
const SIZES: readonly DevSize[] = ["S", "M", "L"];
const SEVERITIES: readonly DevSeverity[] = ["high", "medium", "low"];
const ISSUE_STATUSES = ["open", "closed"] as const;

/** Text as the board shows it: a non-empty string, or a number written out. */
function text(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function texts(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.map(text).filter((t): t is string => t !== undefined);
  return out.length ? out : undefined;
}

const count = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  if (typeof v !== "string") return undefined;
  const given = v.trim().toLowerCase();
  return allowed.find((a) => a.toLowerCase() === given);
}

/** Drops the optional fields that were not given, so an entry carries only what it has. */
function compact<T extends object>(entry: T): T {
  for (const key of Object.keys(entry) as (keyof T)[]) if (entry[key] === undefined) delete entry[key];
  return entry;
}

function list<T>(raw: unknown, read: (o: Raw) => T | null, tally: Tally): T[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    tally.skipped++;
    return undefined;
  }
  const out: T[] = [];
  for (const item of raw) {
    const entry = isPlainObject(item) ? read(item) : null;
    if (entry) out.push(entry);
    else tally.skipped++;
  }
  return out.length ? out : undefined;
}

function waiting(o: Raw): DevWaitingItem | null {
  const id = text(o.id), title = text(o.title);
  return id && title ? compact({ id, title, how: text(o.how), links: texts(o.links), blocks: texts(o.blocks), since: text(o.since) }) : null;
}

function nextUp(o: Raw): DevNextItem | null {
  const id = text(o.id), title = text(o.title);
  return id && title ? compact({ id, title, why: text(o.why), area: text(o.area), who: text(o.who) }) : null;
}

function inProgress(o: Raw): DevProgressItem | null {
  const id = text(o.id), title = text(o.title);
  return id && title ? compact({ id, title, area: text(o.area), who: text(o.who), since: text(o.since) }) : null;
}

function roadmapItem(o: Raw): DevRoadmapItem | null {
  const id = text(o.id), title = text(o.title), area = text(o.area);
  const horizon = oneOf(o.horizon, HORIZONS), status = oneOf(o.status, ROADMAP_STATUSES);
  if (!id || !title || !area || !horizon || !status) return null;
  return compact({ id, title, area, horizon, status, size: oneOf(o.size, SIZES), depends_on: texts(o.depends_on), note: text(o.note) });
}

function release(o: Raw): DevRelease | null {
  const product = text(o.product), version = text(o.version), status = text(o.status);
  return product && version && status ? compact({ product, version, status, date: text(o.date), notes: texts(o.notes) }) : null;
}

function milestone(o: Raw): DevMilestone | null {
  const id = text(o.id), title = text(o.title), status = text(o.status);
  return id && title && status ? compact({ id, title, status, exit: text(o.exit), done: count(o.done), total: count(o.total) }) : null;
}

function sprint(o: Raw): DevSprint | null {
  const id = text(o.id), title = text(o.title), date = text(o.date), commits = count(o.commits);
  if (!id || !title || !date || commits === undefined) return null;
  return compact({ id, title, date, commits, added: count(o.added), removed: count(o.removed), areas: texts(o.areas) });
}

function issue(o: Raw): DevIssue | null {
  const id = text(o.id), title = text(o.title);
  const severity = oneOf(o.severity, SEVERITIES), status = oneOf(o.status, ISSUE_STATUSES);
  return id && title && severity && status ? compact({ id, title, severity, area: text(o.area), status, note: text(o.note) }) : null;
}

function decision(o: Raw): DevDecision | null {
  const date = text(o.date), what = text(o.decision);
  return date && what ? { date, decision: what } : null;
}

function component(o: Raw): DevComponent | null {
  const id = text(o.id), name = text(o.name), what = text(o.what);
  return id && name && what ? compact({ id, name, what, tech: text(o.tech), where: text(o.where), talks_to: texts(o.talks_to) }) : null;
}

function flow(o: Raw): DevFlow | null {
  const title = text(o.title), steps = texts(o.steps);
  return title && steps ? { title, steps } : null;
}

function agent(o: Raw): DevAgent | null {
  const name = text(o.name), group = text(o.group), does = text(o.does);
  return name && group && does ? { name, group, does } : null;
}

function status(raw: unknown, tally: Tally): DevBoardSnapshot["status"] {
  if (raw === undefined || raw === null) return undefined;
  const o = isPlainObject(raw) ? raw : {};
  const stage = text(o.stage), summary = text(o.summary), updated = text(o.updated);
  if (stage && summary && updated) return { stage, summary, updated };
  tally.skipped++;
  return undefined;
}

/** The header's small figures, by label in alphabetical order (jsonb does not keep the order they were written in). */
function totals(raw: unknown, tally: Tally): DevBoardSnapshot["totals"] {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    tally.skipped++;
    return undefined;
  }
  const out: [string, number | string][] = [];
  for (const [label, value] of Object.entries(raw)) {
    const shown = typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" ? text(value) : undefined;
    if (label.trim() && shown !== undefined) out.push([label.trim(), shown]);
    else tally.skipped++;
  }
  out.sort((a, b) => a[0].localeCompare(b[0], "en", { sensitivity: "base" }));
  return out.length ? Object.fromEntries(out) : undefined;
}

function system(raw: unknown, tally: Tally): DevBoardSnapshot["system"] {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    tally.skipped++;
    return undefined;
  }
  const parts = compact({ components: list(raw.components, component, tally), flows: list(raw.flows, flow, tally) });
  return parts.components || parts.flows ? parts : undefined;
}

/** Newest first; a date that cannot be read goes last. The order written is kept among equals. */
const when = (d: DevDecision) => {
  const t = Date.parse(d.date);
  return Number.isNaN(t) ? -Infinity : t;
};

/**
 * A stored snapshot as the page shows it: checked entry by entry and put in display order.
 * Next up keeps its first three; the roadmap goes Now, Next, Later with done items last in each;
 * issues go open first by severity, then closed; decisions newest first. Everything else keeps
 * the order it was written in.
 */
export function cleanSnapshot(raw: unknown): { snapshot: DevBoardSnapshot; skipped: number } {
  const o: Raw = isPlainObject(raw) ? raw : {};
  const tally: Tally = { skipped: 0 };
  const roadmap = list(o.roadmap, roadmapItem, tally);
  const issues = list(o.issues, issue, tally);
  const decisions = list(o.decisions, decision, tally);
  const snapshot: DevBoardSnapshot = compact({
    generated_at: text(o.generated_at) ?? "",
    commit: text(o.commit),
    branch: text(o.branch),
    totals: totals(o.totals, tally),
    status: status(o.status, tally),
    waiting_on_owner: list(o.waiting_on_owner, waiting, tally),
    next_up: list(o.next_up, nextUp, tally)?.slice(0, 3),
    in_progress: list(o.in_progress, inProgress, tally),
    roadmap: roadmap?.sort((a, b) => HORIZONS.indexOf(a.horizon) - HORIZONS.indexOf(b.horizon) || Number(a.status === "done") - Number(b.status === "done")),
    releases: list(o.releases, release, tally),
    milestones: list(o.milestones, milestone, tally),
    sprints: list(o.sprints, sprint, tally),
    issues: issues?.sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)),
    decisions: decisions?.sort((a, b) => when(b) - when(a)),
    system: system(o.system, tally),
    agents: list(o.agents, agent, tally),
  });
  return { snapshot, skipped: tally.skipped };
}
