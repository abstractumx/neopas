// The owner's Development page: the snapshot the agency tools publish (stored whole, read back
// checked and ordered), the owner's passphrase gate, and what keeps the page away from customers
// and from the app. In-memory PGlite; nothing leaves the process. The passphrase and the server
// key below are made up for these tests.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { authSecret, gateDecision } from "../backend/access";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { hmacHex } from "../backend/security";
import { requireAdmin } from "../backend/services/admin";
import {
  checkPassphrase, cleanSnapshot, isOwnerToken, makeOwnerToken, MAX_SNAPSHOT_BYTES, notSetUpHelp, OWNER_SESSION_SECONDS, ownerAccess, ownerCookie,
  ownerCookieName, ownerGate, ownerLogin, readBoard, storeSnapshot,
} from "../backend/services/devboard";
import { makeStaffToken } from "../backend/services/scan";
import { DevBoard } from "../frontend/components/development/DevBoard";
import { OwnerLogin, OwnerNotSetUp } from "../frontend/components/development/OwnerGate";
import { m } from "../frontend/messages";
import { dev } from "../frontend/messages.development";
import { API_ROUTES, FORM_ROUTES, OTHER_ROUTES } from "../shared/contract";
import type { DevBoardSnapshot } from "../shared/types";
import { isHttpsLink } from "../shared/validation";

const ROOT = process.cwd();
const NOW = new Date("2026-12-05T21:30:00Z");
const PASSPHRASE = "correct horse battery staple";
/** The site's server key (AUTH_SECRET): it signs the owner's cookie and opens nothing. */
const SECRET = "made-up-server-key-0123456789abcdef-0123456789";
const OTHER_SECRET = "another-made-up-key-fedcba9876543210-fedcba98";
const LOCKED = ownerGate(PASSPHRASE, SECRET);
/** The cookie as it was signed before the server key did it: keyed with the passphrase alone. */
const oldFormatToken = (passphrase: string, now: Date) => {
  const exp = Math.floor(now.getTime() / 1000) + 12 * 3600;
  return `${exp}.${hmacHex(`owner-session:${passphrase}`, String(exp))}`;
};

async function rejects(p: Promise<unknown>, code: string, status: number) {
  await assert.rejects(p, (err: unknown) => err instanceof AppError && err.code === code && err.status === status);
}
const throwsCode = (fn: () => unknown, code: string, status: number) =>
  assert.throws(fn, (err: unknown) => err instanceof AppError && err.code === code && err.status === status);

/** A snapshot with every section, in the shape the tools send. */
function sample(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    generated_at: "2026-12-05T21:03:52+00:00",
    commit: "8726805",
    branch: "master",
    totals: { "Signed venues": 0, "Leads on file": 154, "App version": "1.0.0 (1)" },
    status: { stage: "Discovery-only launch", summary: "Nothing is sold yet.", updated: "2026-12-05" },
    waiting_on_owner: [
      { id: "DEP-1", title: "Enable Connect", how: "Stripe, Connect, Get started.", links: ["https://dashboard.stripe.com/test/connect"], blocks: ["D-01"], since: "2026-12-05" },
    ],
    next_up: [{ id: "DEP-1", title: "Enable Connect", why: "Nothing can be paid until then.", who: "the owner" }],
    in_progress: [{ id: "D-02", title: "Put the site online", area: "site", since: "2026-12-05" }],
    roadmap: [
      { id: "D-01", title: "Take a test payment", area: "payments", horizon: "now", status: "blocked", size: "S", depends_on: ["DEP-1"], note: "After Connect." },
      { id: "D-02", title: "Put the site online", area: "site", horizon: "now", status: "in_progress", size: "M" },
    ],
    releases: [{ product: "iPhone app", version: "1.0.0 (1)", status: "Prepared for TestFlight", date: "2026-12-05", notes: ["Sign in with Apple only"] }],
    milestones: [{ id: "M1", title: "Discovery launch", status: "In progress", exit: "neopas.com online.", done: 0, total: 2 }],
    sprints: [
      { id: "Sprint-12", title: "scout New York clubs", date: "2026-12-05", commits: 2, added: 300, removed: 4, areas: ["agency"] },
      { id: "Sprint-12", title: "scout New York clubs, part two", date: "2026-12-05", commits: 1 },
    ],
    issues: [{ id: "A-01", title: "Allowed commands are out of date", severity: "medium", area: "system", status: "open", note: "Owner-only file." }],
    decisions: [{ date: "2026-12-05", decision: "The Development page is on the website only." }],
    system: {
      components: [{ id: "tools", name: "Agency tools", what: "The only way agents touch outside systems.", tech: "Python", where: "tools/", talks_to: ["site"] }],
      flows: [{ title: "Publishing the catalogue", steps: ["The owner edits a file.", "The tools publish it."] }],
    },
    agents: [{ name: "analyst", group: "Agency", does: "Reports." }, { name: "web-dev", group: "Development", does: "Builds the site." }],
    ...over,
  };
}

describe("development board: the snapshot", () => {
  let db: Db;
  before(async () => { db = await createMemoryDb(); });

  it("has nothing to show before the first publish", async () => {
    assert.equal(await readBoard(db), null);
  });

  it("stores the snapshot whole, unknown fields included, and reads it back", async () => {
    const answer = await storeSnapshot(db, sample({ something_new: { kept: true } }), NOW);
    assert.deepEqual(answer, { ok: true, published_at: NOW.toISOString(), skipped: 0 });
    const row = (await db.query("SELECT id, snapshot -> 'something_new' AS extra, snapshot ->> 'commit' AS commit FROM dev_board"))[0];
    assert.deepEqual([row.id, row.extra, row.commit], [1, { kept: true }, "8726805"]);

    const board = await readBoard(db);
    assert.equal(board?.published_at, NOW.toISOString());
    assert.equal(board?.skipped, 0);
    // What the page gets is the agreed shape only: the unknown field is ignored, not shown.
    const { something_new: _ignored, ...agreed } = sample({ something_new: 1 });
    assert.deepEqual(board?.snapshot, { ...agreed, totals: { "App version": "1.0.0 (1)", "Leads on file": 154, "Signed venues": 0 } });
  });

  it("replaces the previous snapshot: there is only ever one row", async () => {
    const later = new Date(NOW.getTime() + 3600_000);
    await storeSnapshot(db, { generated_at: "2026-12-05T22:29:00Z", commit: "abc1234" }, later);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM dev_board"))[0].n, 1);
    const board = await readBoard(db);
    assert.deepEqual(board, { snapshot: { generated_at: "2026-12-05T22:29:00Z", commit: "abc1234" }, published_at: later.toISOString(), skipped: 0 });
  });

  it("refuses a body that is not a snapshot, and keeps the one it has", async () => {
    for (const bad of [null, undefined, "a snapshot", 42, [], [sample()], {}, { generated_at: 20261205 }, { generated_at: "   " }, { commit: "abc" }]) {
      await rejects(storeSnapshot(db, bad, NOW), "invalid_request", 400);
    }
    // jsonb cannot hold a NUL character: a clear refusal instead of a database error.
    await rejects(storeSnapshot(db, sample({ commit: "abc\u0000def" }), NOW), "invalid_request", 400);
    // Nor half of a surrogate pair, as a value or as a key, wherever it is in the snapshot.
    for (const broken of ["\ud800", "abc\ud83ddef", "\udc00 low half first", "\ude80\ud83d"]) {
      await rejects(storeSnapshot(db, sample({ commit: broken }), NOW), "invalid_request", 400);
      await rejects(storeSnapshot(db, sample({ totals: { [broken]: 1 } }), NOW), "invalid_request", 400);
      await rejects(storeSnapshot(db, sample({ decisions: [{ date: "2026-12-05", decision: broken }] }), NOW), "invalid_request", 400);
    }
    let deep: unknown = "x";
    for (let i = 0; i < 40; i++) deep = [deep];
    await rejects(storeSnapshot(db, sample({ roadmap: deep }), NOW), "invalid_request", 400);
    const huge = sample({ decisions: [{ date: "2026-12-05", decision: "x".repeat(MAX_SNAPSHOT_BYTES) }] });
    await rejects(storeSnapshot(db, huge, NOW), "payload_too_large", 413);
    assert.equal((await readBoard(db))?.snapshot.commit, "abc1234");
    // A whole pair is one ordinary character outside the basic plane: stored and read back.
    await storeSnapshot(db, { generated_at: "2026-12-05T22:29:00Z", commit: "abc1234 \ud83d\ude80" }, NOW);
    assert.equal((await readBoard(db))?.snapshot.commit, "abc1234 \ud83d\ude80");
  });

  it("shows a snapshot that has only generated_at", () => {
    assert.deepEqual(cleanSnapshot({ generated_at: "2026-12-05T21:00:00Z" }), { snapshot: { generated_at: "2026-12-05T21:00:00Z" }, skipped: 0 });
    // Empty sections are left out rather than shown empty.
    const empty = cleanSnapshot({ generated_at: "x", roadmap: [], agents: [], totals: {}, system: {}, waiting_on_owner: null });
    assert.deepEqual(empty, { snapshot: { generated_at: "x" }, skipped: 0 });
  });

  it("leaves out entries that do not have the agreed shape, and counts them", async () => {
    const { snapshot, skipped } = cleanSnapshot(sample({
      status: { stage: "Launch" },                                             // 1: summary and updated missing
      totals: { Leads: 154, Broken: { n: 1 }, Version: "1.0.0" },              // 2: a figure that is neither number nor text
      roadmap: [
        { id: "D-01", title: "Fits", area: "site", horizon: "NOW", status: "Done", size: "xl", depends_on: "DEP-1", extra: true },
        { id: "D-02", title: "Unknown horizon", area: "site", horizon: "someday", status: "done" }, // 3
        { id: "D-03", title: "No status", area: "site", horizon: "next" },                          // 4
        "not an entry",                                                                              // 5
      ],
      issues: "none",                                                          // 6: not a list
      sprints: [{ id: "Sprint-01", title: "first", date: "2026-12-01", commits: "3" }], // 7: commits is not a number
      agents: [{ name: "analyst", group: "Agency" }, { name: "web-dev", group: "Development", does: "Builds the site." }], // 8
      system: { components: [{ id: "site", name: "Site" }], flows: [{ title: "Publishing", steps: [] }, { title: "Buying", steps: ["Pay.", 2, null] }] }, // 9, 10
    }));
    assert.equal(skipped, 10);
    assert.equal(snapshot.status, undefined);
    assert.deepEqual(snapshot.totals, { Leads: 154, Version: "1.0.0" });
    // Enumerations are read without regard to case; an optional field of the wrong kind is dropped, the entry kept.
    assert.deepEqual(snapshot.roadmap, [{ id: "D-01", title: "Fits", area: "site", horizon: "now", status: "done" }]);
    assert.equal(snapshot.issues, undefined);
    assert.equal(snapshot.sprints, undefined);
    assert.deepEqual(snapshot.agents, [{ name: "web-dev", group: "Development", does: "Builds the site." }]);
    assert.deepEqual(snapshot.system, { flows: [{ title: "Buying", steps: ["Pay.", "2"] }] });
    // Publishing reports the same count to the tool.
    assert.equal((await storeSnapshot(db, sample({ issues: "none" }), NOW)).skipped, 1);
  });

  it("puts the board in display order", () => {
    const road = (id: string, horizon: string, status: string) => ({ id, title: id, area: "site", horizon, status });
    const { snapshot, skipped } = cleanSnapshot(sample({
      totals: { Sprints: 20, "App version": "1.0.0 (1)", agents: 18 },
      next_up: [1, 2, 3, 4, 5].map((n) => ({ id: `N-${n}`, title: `Next ${n}` })),
      roadmap: [road("a", "later", "not_started"), road("b", "now", "done"), road("c", "next", "blocked"), road("d", "now", "blocked"), road("e", "now", "done"), road("f", "now", "not_started")],
      issues: [
        { id: "I-1", title: "low", severity: "low", status: "open" }, { id: "I-2", title: "closed high", severity: "high", status: "closed" },
        { id: "I-3", title: "high", severity: "high", status: "open" }, { id: "I-4", title: "medium", severity: "medium", status: "open" },
      ],
      decisions: [{ date: "2026-11-30", decision: "older" }, { date: "sometime", decision: "undated" }, { date: "2026-12-05", decision: "newest" }, { date: "2026-12-05", decision: "newest too" }],
    }));
    assert.equal(skipped, 0);
    assert.deepEqual(Object.keys(snapshot.totals ?? {}), ["agents", "App version", "Sprints"]);
    assert.deepEqual(snapshot.next_up?.map((n) => n.id), ["N-1", "N-2", "N-3"], "at most three");
    assert.deepEqual(snapshot.roadmap?.map((r) => r.id), ["d", "f", "b", "e", "c", "a"], "Now, Next, Later; done last in each");
    assert.deepEqual(snapshot.issues?.map((i) => i.id), ["I-3", "I-4", "I-1", "I-2"], "open by severity, then closed");
    assert.deepEqual(snapshot.decisions?.map((d) => d.decision), ["newest", "newest too", "older", "undated"]);
    // Everything else keeps the order it was written in, repeated ids included.
    assert.deepEqual(snapshot.sprints?.map((s) => s.title), ["scout New York clubs", "scout New York clubs, part two"]);
  });
});

describe("development board: the owner's gate", () => {
  let db: Db;
  before(async () => { db = await createMemoryDb(); });

  it("is locked by a passphrase of at least 12 characters and the server key, and is never open without them", () => {
    assert.deepEqual(ownerGate(PASSPHRASE, SECRET), { state: "locked", passphrase: PASSPHRASE, secret: SECRET });
    assert.deepEqual(ownerGate("twelve chars", SECRET), { state: "locked", passphrase: "twelve chars", secret: SECRET });
    // No usable passphrase is "not set up" wherever the site runs: the gate is not told whether
    // this is production, so a development server cannot be an exception.
    for (const unusable of [undefined, "", "too short", "eleven char"]) {
      assert.deepEqual(ownerGate(unusable, SECRET), { state: "not_configured", missing: "passphrase" }, String(unusable));
    }
    // No server key (production without AUTH_SECRET): not set up. The passphrase never signs in its place.
    for (const noKey of [undefined, "", "a-key-of-thirty-one-characters-", PASSPHRASE]) {
      assert.deepEqual(ownerGate(PASSPHRASE, noKey), { state: "not_configured", missing: "server_key" }, String(noKey));
    }
    assert.equal(ownerGate(PASSPHRASE, "a-key-of-thirty-two-characters--").state, "locked");
    assert.deepEqual(ownerGate(undefined, undefined), { state: "not_configured", missing: "passphrase" });
  });

  it("checks the passphrase", () => {
    const logged = mock.method(console, "error", () => {});
    try {
      assert.equal(checkPassphrase(PASSPHRASE, LOCKED), LOCKED);
      assert.equal(checkPassphrase(`  ${PASSPHRASE}\n`, LOCKED), LOCKED);
      for (const wrong of ["correct horse battery stapl", `${PASSPHRASE}x`, PASSPHRASE.toUpperCase(), "", "   ", undefined, null, 12345, [PASSPHRASE], "x".repeat(5000)]) {
        throwsCode(() => checkPassphrase(wrong, LOCKED), "wrong_passphrase", 401);
      }
      assert.equal(logged.mock.callCount(), 0, "a wrong passphrase is not a configuration problem");
      // Not set up: nobody gets in, whatever they type, the right passphrase included.
      throwsCode(() => checkPassphrase("", ownerGate(undefined, SECRET)), "not_configured", 503);
      throwsCode(() => checkPassphrase("too short", ownerGate("too short", SECRET)), "not_configured", 503);
      throwsCode(() => checkPassphrase("anything at all", ownerGate(undefined, undefined)), "not_configured", 503);
      throwsCode(() => checkPassphrase(PASSPHRASE, ownerGate(PASSPHRASE, undefined)), "not_configured", 503);
      assert.equal(logged.mock.callCount(), 4, "each of those leaves a line in the server log");
    } finally {
      logged.mock.restore();
    }
  });

  it("tells the server log what is missing, by name and never by value", () => {
    assert.equal(notSetUpHelp(LOCKED), null);
    const noPassphrase = notSetUpHelp(ownerGate("too short", SECRET)) ?? "";
    assert.ok(noPassphrase.startsWith("[config] /development is not set up: OWNER_PASSPHRASE is unset or shorter than 12 characters."));
    assert.ok(noPassphrase.includes("openssl rand -base64 18") && noPassphrase.includes("website/.env.local"));
    const noKey = notSetUpHelp(ownerGate(PASSPHRASE, undefined)) ?? "";
    assert.ok(noKey.startsWith("[config] /development is not set up: AUTH_SECRET is unset or shorter than 32 characters"));
    for (const line of [noPassphrase, noKey]) assert.ok(!line.includes(PASSPHRASE) && !line.includes("too short") && !line.includes(SECRET));
  });

  it("signs a 12-hour token with the server key, over the expiry and the passphrase", () => {
    const token = makeOwnerToken(PASSPHRASE, SECRET, NOW);
    const exp = Math.floor(NOW.getTime() / 1000) + 12 * 3600;
    assert.equal(OWNER_SESSION_SECONDS, 12 * 3600);
    assert.equal(token, `${exp}.${hmacHex(SECRET, `owner-session:${exp}:${PASSPHRASE}`)}`);
    assert.equal(isOwnerToken(token, PASSPHRASE, SECRET, NOW), true);
    assert.equal(isOwnerToken(token, PASSPHRASE, SECRET, new Date(NOW.getTime() + 12 * 3600_000 - 1000)), true);
    assert.equal(isOwnerToken(token, PASSPHRASE, SECRET, new Date(NOW.getTime() + 12 * 3600_000 + 1000)), false, "expires");
    assert.equal(isOwnerToken(token, "another passphrase", SECRET, NOW), false, "changing the passphrase signs everyone out");
    assert.equal(isOwnerToken(token, PASSPHRASE, OTHER_SECRET, NOW), false, "and so does changing the server key");
    assert.equal(isOwnerToken(`9999999999.${token.split(".")[1]}`, PASSPHRASE, SECRET, NOW), false, "a later expiry needs a new signature");
    assert.equal(isOwnerToken(`9999999999.${"0".repeat(64)}`, PASSPHRASE, SECRET, NOW), false, "forged");
    assert.equal(isOwnerToken(`${token}.more`, PASSPHRASE, SECRET, NOW), false);
    assert.equal(isOwnerToken("", PASSPHRASE, SECRET, NOW), false);
    assert.equal(isOwnerToken(undefined, PASSPHRASE, SECRET, NOW), false);
    assert.equal(isOwnerToken(token, undefined, SECRET, NOW), false);
    assert.equal(isOwnerToken(token, PASSPHRASE, undefined, NOW), false, "no server key, no session");
    // Its own token: a door-staff session is not an owner session, even when the staff PIN is
    // the same text as the passphrase and the same server key signed both.
    assert.equal(isOwnerToken(makeStaffToken(PASSPHRASE, SECRET, NOW), PASSPHRASE, SECRET, NOW), false);
    assert.equal(isOwnerToken(makeStaffToken(SECRET, SECRET, NOW), PASSPHRASE, SECRET, NOW), false);
  });

  it("a cookie alone does not let the passphrase be guessed: nothing in it can be recomputed without the server key", () => {
    const [exp, signature] = makeOwnerToken(PASSPHRASE, SECRET, NOW).split(".");
    // What someone holding the cookie and trying the right passphrase could compute without the key.
    const keyless = [
      hmacHex(`owner-session:${PASSPHRASE}`, exp),                 // the format this replaced
      hmacHex(PASSPHRASE, exp),
      hmacHex(PASSPHRASE, `owner-session:${exp}:${PASSPHRASE}`),
      hmacHex("", `owner-session:${exp}:${PASSPHRASE}`),
    ];
    assert.ok(!keyless.includes(signature));
    assert.notEqual(makeOwnerToken(PASSPHRASE, OTHER_SECRET, NOW).split(".")[1], signature, "the same passphrase signs differently under another key");
    // And a cookie signed the old way (passphrase as the key) is no longer a session.
    assert.equal(isOwnerToken(oldFormatToken(PASSPHRASE, NOW), PASSPHRASE, SECRET, NOW), false);
    assert.equal(isOwnerToken(oldFormatToken(PASSPHRASE, NOW), PASSPHRASE, PASSPHRASE, NOW), false);
    assert.equal(ownerAccess(LOCKED, oldFormatToken(PASSPHRASE, NOW), NOW), "signed_out");
  });

  it("shows the snapshot only to a signed-in owner", () => {
    const token = makeOwnerToken(PASSPHRASE, SECRET, NOW);
    assert.equal(ownerAccess(LOCKED, token, NOW), "signed_in");
    assert.equal(ownerAccess(LOCKED, undefined, NOW), "signed_out");
    assert.equal(ownerAccess(LOCKED, "nonsense", NOW), "signed_out");
    assert.equal(ownerAccess(LOCKED, token, new Date(NOW.getTime() + 13 * 3600_000)), "signed_out");
    // Not set up shows nothing, cookie or not; there is no state in which the page opens by itself.
    assert.equal(ownerAccess(ownerGate(undefined, SECRET), undefined, NOW), "not_configured");
    assert.equal(ownerAccess(ownerGate(undefined, SECRET), token, NOW), "not_configured");
    assert.equal(ownerAccess(ownerGate("too short", SECRET), makeOwnerToken("too short", SECRET, NOW), NOW), "not_configured");
    assert.equal(ownerAccess(ownerGate(PASSPHRASE, undefined), token, NOW), "not_configured", "no server key");
    assert.equal(ownerAccess(ownerGate(PASSPHRASE, undefined), makeOwnerToken(PASSPHRASE, PASSPHRASE, NOW), NOW), "not_configured", "the passphrase is never the key");
  });

  it("allows ten sign-in attempts per address in fifteen minutes", async () => {
    const from = (ip: string, passphrase: unknown, at = NOW) => ownerLogin(db, { passphrase, ip }, LOCKED, at);
    for (let i = 0; i < 9; i++) await rejects(from("203.0.113.7", `guess number ${i}`), "wrong_passphrase", 401);
    assert.equal(isOwnerToken(await from("203.0.113.7", PASSPHRASE), PASSPHRASE, SECRET, NOW), true, "the tenth attempt, with the right passphrase");
    await rejects(from("203.0.113.7", PASSPHRASE), "rate_limited", 429);
    await rejects(from("203.0.113.7", "another guess"), "rate_limited", 429);
    // Another address is not held back, and the first one may try again once the window has passed.
    assert.equal(isOwnerToken(await from("198.51.100.20", PASSPHRASE), PASSPHRASE, SECRET, NOW), true);
    const later = new Date(NOW.getTime() + 15 * 60_000 + 1000);
    assert.equal(isOwnerToken(await from("203.0.113.7", PASSPHRASE, later), PASSPHRASE, SECRET, later), true);
    // Attempts are counted under the owner's own key, not the door staff's.
    assert.deepEqual((await db.query<{ key: string }>("SELECT key FROM rate_limits ORDER BY key")).map((r) => r.key), ["owner:198.51.100.20", "owner:203.0.113.7"]);
  });

  it("counts attempts while the page is not set up, and lets nobody in", async () => {
    const logged = mock.method(console, "error", () => {});
    try {
      await rejects(ownerLogin(db, { passphrase: "anything at all", ip: "192.0.2.1" }, ownerGate(undefined, SECRET), NOW), "not_configured", 503);
      await rejects(ownerLogin(db, { passphrase: PASSPHRASE, ip: "192.0.2.1" }, ownerGate(PASSPHRASE, undefined), NOW), "not_configured", 503);
    } finally {
      logged.mock.restore();
    }
    assert.equal((await db.query<{ count: number }>("SELECT count FROM rate_limits WHERE key = 'owner:192.0.2.1'"))[0]?.count, 2);
  });

  it("keeps the session in an httpOnly, SameSite=Strict cookie, Secure in production", () => {
    const token = makeOwnerToken(PASSPHRASE, SECRET, NOW);
    assert.equal(ownerCookie(token, true), `__Host-owner_session=${token}; Path=/; Max-Age=43200; HttpOnly; SameSite=Strict; Secure`);
    assert.equal(ownerCookie(token, false), `owner_session=${token}; Path=/; Max-Age=43200; HttpOnly; SameSite=Strict`);
    assert.equal(ownerCookie(null, true), "__Host-owner_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict; Secure", "signing out");
    assert.equal(ownerCookieName(true), "__Host-owner_session");
    assert.notEqual(ownerCookieName(false), "staff_session");
  });
});

describe("development board: the page", () => {
  const html = (snapshot: Record<string, unknown>) => {
    const cleaned = cleanSnapshot(snapshot);
    return renderToStaticMarkup(createElement(DevBoard, { board: { ...cleaned, published_at: NOW.toISOString() }, timezone: "Europe/Rome" }));
  };

  it("shows the sections that have something in them, in order, with an index", () => {
    const page = html(sample());
    const order = ["waiting", "next", "progress", "roadmap", "releases", "milestones", "sprints", "issues", "decisions", "system", "team"];
    const at = order.map((id) => page.indexOf(`<section id="${id}"`));
    assert.ok(at.every((i) => i > 0), "every section is there");
    assert.deepEqual([...at].sort((a, b) => a - b), at, "in the agreed order");
    for (const id of order) assert.ok(page.includes(`href="#${id}"`), `index entry for ${id}`);
    assert.ok(page.includes("Published Sat 5 Dec 2026, 22:30 (CET) · commit 8726805 on master"));
    assert.ok(page.includes("Discovery-only launch") && page.includes("Leads on file"));

    const few = html({ generated_at: "x", decisions: [{ date: "2026-12-05", decision: "Only this." }] });
    assert.ok(few.includes('<section id="decisions"') && !few.includes('<section id="roadmap"') && !few.includes('<section id="waiting"'));
  });

  it("says so when nothing was published, and names the command", () => {
    const page = renderToStaticMarkup(createElement(DevBoard, { board: null, timezone: "Europe/Rome" }));
    assert.ok(page.includes("No snapshot has been published yet."));
    assert.ok(page.includes("python3 tools/devboard.py publish"));
    assert.ok(page.includes('action="/api/development/logout"'), "the board is only ever shown to a signed-in owner, who can sign out");
    assert.ok(!page.includes("<section"));
  });

  it("tells a visitor only that the page is not set up", () => {
    const page = renderToStaticMarkup(createElement(OwnerNotSetUp));
    assert.ok(page.includes('<p class="notice">This page is not set up.</p>'));
    // Which variable, how long, where to put it: the server log and the README say that, not the page.
    assert.ok(!/OWNER_PASSPHRASE|AUTH_SECRET|\b(12|32)\b|character|environment|\.env|<form|<input|<a\s/.test(page), page);
    const form = renderToStaticMarkup(createElement(OwnerLogin, {}));
    for (const part of ['action="/api/development/login"', 'method="post"', 'type="password"', 'name="passphrase"']) assert.ok(form.includes(part), part);
    assert.ok(!/OWNER_PASSPHRASE|AUTH_SECRET|role="alert"/.test(form));
  });

  it("shows one of its own messages for an error code in the address, whatever the code", () => {
    const shown = (error: string) => renderToStaticMarkup(createElement(OwnerLogin, { error }));
    const alert = (text: string) => `<p class="notice notice--error" role="alert">${text}</p>`;
    assert.ok(shown("wrong_passphrase").includes(alert("Wrong passphrase.")));
    assert.ok(shown("rate_limited").includes(alert(dev.errors.rate_limited)));
    // Names every object inherits are not messages: /development?error=__proto__ gets the generic line.
    for (const code of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "no_such_code", "<script>alert(1)</script>"]) {
      assert.ok(shown(code).includes(alert(dev.errors.generic)), code);
    }
  });

  it("prints what agents wrote as text, and links only https entries of a links list", () => {
    const attack = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const page = html(sample({
      status: { stage: attack, summary: attack, updated: attack },
      totals: { [attack]: attack },
      waiting_on_owner: [{
        id: attack, title: attack, how: `${attack} see https://not-a-link.example/in-text`,
        links: ["https://dashboard.stripe.com/test/connect?a=1&b=2", "http://plain.example/", "javascript:alert(1)", "//evil.example", "https://user:pw@evil.example/", 'https://evil.example/"onmouseover="alert(1)', "https://evil.example/a b"],
        blocks: [attack],
      }],
      roadmap: [{ id: "D-01", title: attack, area: attack, horizon: "now", status: "blocked", depends_on: [attack, "https://evil.example/dep"], note: attack }],
      agents: [{ name: attack, group: attack, does: "https://evil.example/agent" }],
    }));
    assert.ok(!page.includes("<script") && !page.includes("<img"), "no markup from the snapshot");
    assert.ok(page.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    const anchors = [...page.matchAll(/<a\s[^>]*>/g)].map((a) => a[0]).filter((a) => !a.includes('href="#'));
    assert.deepEqual(anchors, ['<a href="https://dashboard.stripe.com/test/connect?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">']);
    // The refused addresses are still shown, as text.
    assert.ok(page.includes("<span>javascript:alert(1)</span>") && page.includes("<span>http://plain.example/</span>"));
    assert.ok(!/class="[^"]*(script|onerror)/.test(page), "snapshot text never becomes a class name");
  });

  it("accepts only plain https addresses as links", () => {
    for (const ok of ["https://dashboard.stripe.com/test/connect", "https://example.com/a?b=c#d", "https://example.com/it's", "https://example.com/caf%C3%A9?q=a%20b", "https://xn--mnchen-3ya.example/"]) {
      assert.equal(isHttpsLink(ok), true, ok);
    }
    for (const bad of ["http://example.com", "HTTPS://example.com", "javascript:alert(1)", "//example.com", "/development", "https://", "https://u:p@example.com", "https://example.com/a b",
      'https://example.com/"x', "https://example.com/<b>", "https://example.com\\@evil.example", " https://example.com", `https://example.com/${"a".repeat(2000)}`, 42, null, undefined]) {
      assert.equal(isHttpsLink(bad), false, String(bad));
    }
  });

  it("refuses an address with anything but printable ASCII: what is read is what is opened", () => {
    const lookAlike = "https://dаshboard.stripe.com/test/connect";       // Cyrillic "а" (U+0430) for the Latin "a"
    const reversed = "https://example.com/‮txt.exe";                     // right-to-left override: shown as "exe.txt"
    const invisible = "https://dashboard.stripe.com​.evil.example/";     // zero-width space
    assert.notEqual(lookAlike, "https://dashboard.stripe.com/test/connect");
    for (const bad of [lookAlike, reversed, invisible, "https://example.com/café", "https://example.com/ ", "https://example.com/﻿", "https://example.com/⁦a⁩",
      "https://example.com/\t", "https://example.com/\n", "https://example.com/\u007F", "https://münchen.example/"]) {
      assert.equal(isHttpsLink(bad), false, JSON.stringify(bad));
    }
    // On the page such an address stays text, like every other refused one.
    const page = html(sample({ waiting_on_owner: [{ id: "DEP-1", title: "Enable Connect", how: "Open the dashboard.", links: [lookAlike, reversed, invisible] }] }));
    assert.deepEqual([...page.matchAll(/<a\s[^>]*>/g)].map((a) => a[0]).filter((a) => !a.includes('href="#')), []);
    assert.ok(page.includes(`<span>${lookAlike}</span>`));
  });
});

describe("development board: signing in through the route", () => {
  // The route reads OWNER_PASSPHRASE and the server key (authSecret(): AUTH_SECRET, or a
  // per-process key outside production) itself; these tests set them, call it, and put them back.
  const environment = process.env as Record<string, string | undefined>;
  const saved = { NODE_ENV: environment.NODE_ENV, OWNER_PASSPHRASE: environment.OWNER_PASSPHRASE, AUTH_SECRET: environment.AUTH_SECRET };
  const setEnv = (values: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete environment[name];
      else environment[name] = value;
    }
  };
  let address = 0;
  /** Posts the passphrase form as a browser on this site would, each time from another address. */
  const signIn = async (passphrase: string, headers: Record<string, string> = { origin: "https://site.test" }) => {
    const { POST } = await import("../app/api/development/login/route");
    const res = await POST(new Request("https://site.test/api/development/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": `198.51.100.${++address}`, ...headers },
      body: new URLSearchParams({ passphrase }).toString(),
    }));
    const cookie = res.headers.get("set-cookie");
    return { status: res.status, location: res.headers.get("location"), cookie, token: cookie?.split(";")[0].split("=")[1] };
  };
  let logged: ReturnType<typeof mock.method>;

  before(async () => {
    // Route handlers reach the database through getDb(): hand them a test database.
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(await createMemoryDb());
    logged = mock.method(console, "error", () => {});
  });
  after(() => {
    logged.mock.restore();
    setEnv(saved);
  });

  it("in production: the right passphrase gets a cookie signed with AUTH_SECRET", async () => {
    setEnv({ NODE_ENV: "production", OWNER_PASSPHRASE: PASSPHRASE, AUTH_SECRET: SECRET });
    const ok = await signIn(PASSPHRASE);
    assert.deepEqual([ok.status, ok.location], [303, "/development"]);
    assert.match(ok.cookie ?? "", /^__Host-owner_session=\d+\.[0-9a-f]{64}; Path=\/; Max-Age=43200; HttpOnly; SameSite=Strict; Secure$/);
    assert.equal(isOwnerToken(ok.token, PASSPHRASE, SECRET), true);
    assert.equal(isOwnerToken(ok.token, PASSPHRASE, OTHER_SECRET), false);
    assert.equal(ok.token === oldFormatToken(PASSPHRASE, new Date()), false);

    const wrong = await signIn("not the right passphrase");
    assert.deepEqual([wrong.status, wrong.location, wrong.cookie], [303, "/development?error=wrong_passphrase", null]);
    const keyAsPassphrase = await signIn(SECRET);
    assert.deepEqual([keyAsPassphrase.location, keyAsPassphrase.cookie], ["/development?error=wrong_passphrase", null], "the server key opens nothing");
    const crossSite = await signIn(PASSPHRASE, { origin: "https://evil.test" });
    assert.deepEqual([crossSite.location, crossSite.cookie], ["/development?error=cross_site_request", null]);
  });

  it("in production without a usable AUTH_SECRET: not set up, and no cookie even for the right passphrase", async () => {
    for (const key of [undefined, "", "only-thirty-one-characters-long"]) {
      setEnv({ NODE_ENV: "production", OWNER_PASSPHRASE: PASSPHRASE, AUTH_SECRET: key });
      assert.equal(authSecret(), undefined);
      const before = logged.mock.callCount();
      const res = await signIn(PASSPHRASE);
      assert.deepEqual([res.status, res.location, res.cookie], [303, "/development?error=not_configured", null], String(key));
      const line = String(logged.mock.calls.at(-1)?.arguments[0]);
      assert.ok(logged.mock.callCount() === before + 1 && line.includes("AUTH_SECRET") && !line.includes(PASSPHRASE), "the server log says what is missing");
    }
  });

  it("without a usable passphrase: not set up, in production and on a development server alike", async () => {
    for (const mode of ["production", "development"]) {
      for (const passphrase of [undefined, "", "too short"]) {
        setEnv({ NODE_ENV: mode, OWNER_PASSPHRASE: passphrase, AUTH_SECRET: SECRET });
        for (const typed of ["", "too short", "anything at all"]) {
          const res = await signIn(typed);
          assert.deepEqual([res.status, res.location, res.cookie], [303, "/development?error=not_configured", null], `${mode}, ${passphrase}, typed "${typed}"`);
        }
        assert.ok(String(logged.mock.calls.at(-1)?.arguments[0]).includes("OWNER_PASSPHRASE"));
      }
    }
  });

  it("on a development server without AUTH_SECRET: the passphrase still locks it, signed with the process's own key", async () => {
    setEnv({ NODE_ENV: "development", OWNER_PASSPHRASE: PASSPHRASE, AUTH_SECRET: undefined });
    const key = authSecret();
    assert.ok(key && key.length >= 32 && key === authSecret(), "one random key for the life of the process");
    const ok = await signIn(PASSPHRASE);
    assert.deepEqual([ok.status, ok.location], [303, "/development"]);
    assert.match(ok.cookie ?? "", /^owner_session=\d+\.[0-9a-f]{64}; Path=\/; Max-Age=43200; HttpOnly; SameSite=Strict$/);
    assert.equal(isOwnerToken(ok.token, PASSPHRASE, key), true);
    assert.equal(isOwnerToken(ok.token, PASSPHRASE, PASSPHRASE), false);
    const wrong = await signIn("not the right passphrase");
    assert.deepEqual([wrong.location, wrong.cookie], ["/development?error=wrong_passphrase", null]);
  });
});

describe("development board: kept away from customers and from the app", () => {
  const read = (...parts: string[]) => readFileSync(path.join(ROOT, ...parts), "utf8");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

  it("publishing needs the admin token, checked before the body is read", () => {
    assert.throws(() => requireAdmin(null, "admin-secret"), { code: "unauthorized", status: 401 });
    assert.throws(() => requireAdmin("Bearer wrong", "admin-secret"), { code: "unauthorized", status: 401 });
    assert.throws(() => requireAdmin(`Bearer ${PASSPHRASE}`, "admin-secret"), { code: "unauthorized" }, "the owner's passphrase is not the admin token");
    assert.throws(() => requireAdmin("Bearer admin-secret", undefined), { code: "not_configured", status: 503 });
    const source = read("app", "api", "admin", "devboard", "route.ts");
    const check = source.indexOf('requireAdmin(req.headers.get("authorization"), env("ADMIN_TOKEN"))');
    assert.ok(check > 0 && check < source.indexOf("readJson(") && check < source.indexOf("getDb()"), "the token is checked first");
    assert.ok(source.includes("readJson(req, MAX_SNAPSHOT_BYTES)"), "the body is limited");
    assert.equal(MAX_SNAPSHOT_BYTES, 1024 * 1024);
    assert.ok(!/OWNER_PASSPHRASE|STAFF_PIN/.test(source));
  });

  it("the passphrase is the only thing that opens the page; the server key only signs the cookie", () => {
    const login = read("app", "api", "development", "login", "route.ts");
    const page = read("app", "development", "page.tsx");
    const service = read("backend", "services", "devboard.ts");
    // Both places build the gate the same way: the passphrase, and the site's key for signed cookies.
    for (const source of [login, page]) assert.ok(source.includes('ownerGate(env("OWNER_PASSPHRASE"), authSecret())'));
    // Never the staff PIN or the admin token, and the service is handed its secrets, it does not look them up.
    assert.ok(!/STAFF_PIN|ADMIN_TOKEN|STAFF_COOKIE|staff_session/.test(login + page + service + read("app", "api", "development", "logout", "route.ts")));
    assert.ok(!/process\.env|\benv\(/.test(service));
    // Knowing the server key opens nothing: it is not the passphrase, and it cannot sign a session without it.
    throwsCode(() => checkPassphrase(SECRET, LOCKED), "wrong_passphrase", 401);
    assert.equal(isOwnerToken(makeOwnerToken(SECRET, SECRET, NOW), PASSPHRASE, SECRET, NOW), false);
    assert.equal(isOwnerToken(makeOwnerToken("a guess at the passphrase", SECRET, NOW), PASSPHRASE, SECRET, NOW), false);
  });

  it("has no state in which it opens without a passphrase, on a development server either", () => {
    const sources = read("backend", "services", "devboard.ts") + read("app", "development", "page.tsx") + read("frontend", "components", "development", "DevBoard.tsx")
      + read("frontend", "components", "development", "OwnerGate.tsx") + read("frontend", "messages.development.ts");
    // ("open" is still an issue's status and the label of the sign-in button; it is no longer a state of the gate.)
    assert.ok(!/state:\s*"open"|state === "open"|\bpreview\b/i.test(sources));
    assert.ok(sources.includes('export type OwnerAccess = "not_configured" | "signed_out" | "signed_in";'));
    // The snapshot is read on one line of the page only, after the gate and the cookie were checked.
    const page = read("app", "development", "page.tsx");
    const reads = page.indexOf("readBoard(await getDb())");
    assert.ok(reads > page.indexOf("if (logNotSetUp(gate)) return <OwnerNotSetUp />") && reads > page.indexOf('!== "signed_in") return <OwnerLogin'));
    assert.equal(page.split("readBoard(").length, 2);
  });

  it("is reachable with the browse gate on, through its own gate", () => {
    for (const pathname of ["/development", "/api/development/login", "/api/development/logout", "/api/admin/devboard"]) {
      assert.equal(gateDecision({ pathname, enabled: true, hasPass: false }), "allow", pathname);
    }
    assert.equal(gateDecision({ pathname: "/developments", enabled: true, hasPass: false }), "redirect");
  });

  it("is not part of the app's contract and not under /api/v1", () => {
    assert.deepEqual(Object.keys(API_ROUTES).filter((key) => /develop|devboard/i.test(key)), []);
    assert.deepEqual(Object.keys(FORM_ROUTES).filter((key) => /develop/.test(key)), ["/api/development/login", "/api/development/logout"]);
    assert.ok("/api/admin/devboard" in OTHER_ROUTES);
    const v1 = walk(path.join(ROOT, "app", "api", "v1"));
    assert.deepEqual(v1.filter((file) => /devboard|development|dev_board|OWNER_PASSPHRASE/.test(readFileSync(file, "utf8"))), []);
  });

  it("is linked from no other page, and is rendered on every request without being indexed", () => {
    const own = [path.join("app", "development"), path.join("app", "api", "development"), path.join("app", "api", "admin", "devboard"), path.join("frontend", "components", "development")];
    const others = [...walk(path.join(ROOT, "app")), ...walk(path.join(ROOT, "frontend"))]
      .filter((file) => /\.tsx?$/.test(file) && !own.some((dir) => file.startsWith(path.join(ROOT, dir) + path.sep)) && file !== path.join(ROOT, "frontend", "messages.development.ts"));
    assert.deepEqual(others.filter((file) => /\/development|components\/development|development\.css/.test(readFileSync(file, "utf8"))).map((file) => path.relative(ROOT, file)), []);
    const page = read("app", "development", "page.tsx");
    assert.ok(page.includes('export const dynamic = "force-dynamic"'));
    assert.ok(page.includes("robots: { index: false, follow: false }"));
    const components = walk(path.join(ROOT, "frontend", "components", "development")).map((file) => readFileSync(file, "utf8")).join("\n");
    assert.ok(!components.includes("dangerouslySetInnerHTML") && !components.includes('"use client"'));
  });

  it("keeps its labels out of what is sent to visitors' browsers", () => {
    // frontend/messages.ts is imported by client components, so all of it is in the public
    // JavaScript. The page's labels live in their own module, imported by server components only.
    const sources = [...walk(path.join(ROOT, "app")), ...walk(path.join(ROOT, "frontend")), ...walk(path.join(ROOT, "shared"))].filter((file) => /\.tsx?$/.test(file));
    const importers = sources.filter((file) => /from "[^"]*messages\.development"/.test(readFileSync(file, "utf8")));
    assert.deepEqual(importers.map((file) => path.relative(ROOT, file)).sort(), [
      path.join("app", "development", "page.tsx"),
      path.join("frontend", "components", "development", "DevBoard.tsx"),
      path.join("frontend", "components", "development", "DevSections.tsx"),
      path.join("frontend", "components", "development", "OwnerGate.tsx"),
    ]);
    for (const file of importers) assert.ok(!readFileSync(file, "utf8").includes('"use client"'), file);
    const shipped = read("frontend", "messages.ts");
    assert.ok(!/OWNER_PASSPHRASE|AUTH_SECRET|devboard|passphrase|Waiting on you/i.test(shipped));
    assert.equal(Object.hasOwn(m, "dev"), false);
  });

  it("its stylesheet has no colour of its own", () => {
    const css = read("frontend", "styles", "development.css").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(/gi) ?? [], []);
  });
});
