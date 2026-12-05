// Taste profile, recommendations and the public "crowd" of an event, against an in-memory
// PGlite database. Also what the pages render for early birds and the crowd.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { deleteAccount } from "../backend/services/account";
import { CROWD_MIN_BUYERS } from "../backend/services/audience";
import { createSession, getSessionUser, toUser } from "../backend/services/auth";
import { getEvent, getFacets, listEvents } from "../backend/services/events";
import { listRecommendations, MAX_RECOMMENDATIONS, updateTasteProfile } from "../backend/services/profile";
import { applySync } from "../backend/services/sync";
import { BuyWidget } from "../frontend/components/checkout/BuyWidget";
import { Crowd, crowdLine } from "../frontend/components/events/Crowd";
import { EarlyBirdBox } from "../frontend/components/events/EarlyBirdBox";
import { EarlyBirdList } from "../frontend/components/events/EarlyBirds";
import { EventRow } from "../frontend/components/events/EventRow";
import { fromPrice } from "../frontend/availability";
import { parseAgeRange, splitGenres } from "../shared/validation";
import type { AudienceDTO, ProfileDTO, UserDTO } from "../shared/types";

// Saturday 16 Jan 2027, 21:00 in Rome.
const NOW = new Date("2027-01-16T20:00:00Z");
const DEFAULTS = { currency: "eur", timezone: "Europe/Rome" };
const EMPTY: ProfileDTO = { genres: [], age_group: null, night_types: [], cities: [], completed: false };

const night = (slug: string, club: string, date: string, extra: Record<string, unknown> = {}) => ({
  slug, club, title: slug, date, doors: "23:00", min_age: 18, ticket_types: [{ id: "std", name: "Standard", price: 10, capacity: 500 }], ...extra,
});
const world = () => ({
  clubs: [
    { slug: "tech", name: "Tech", type: "club", city: "Milano", country: "IT", genres: "Techno, House", commission_percent: 10, stripe_account: "acct_TECH" },
    { slug: "disco", name: "Disco", type: "club", city: "Roma", country: "IT", genres: "disco, house", commission_percent: 10, stripe_account: "acct_DISCO" },
    { slug: "fest", name: "Fest", type: "festival", city: "Split", country: "HR", genres: "techno, trance", commission_percent: 10, stripe_account: "acct_FEST" },
    // No event at all: its genre and city are still choices of the catalogue.
    { slug: "quiet", name: "Quiet", type: "club", city: "Torino", country: "IT", genres: "ambient", commission_percent: 10, stripe_account: null },
    // A second spelling of a city that is already there.
    { slug: "tech-2", name: "Tech 2", type: "club", city: "MILANO", country: "IT", genres: "techno", commission_percent: 10, stripe_account: null },
    { slug: "many", name: "Many", type: "club", city: "Napoli", country: "IT", genres: "minimal", commission_percent: 10, stripe_account: "acct_MANY" },
  ],
  events: [
    night("tech-a", "tech", "2027-01-20", { audience_age: "25-35", audience_style: "mostly in black" }),
    night("tech-b", "tech", "2027-02-10"),
    night("disco-a", "disco", "2027-01-25", { audience_age: "40-55" }),
    night("fest-a", "fest", "2027-03-01"),
    night("tech-past", "tech", "2027-01-10"),
    night("crowd-a", "disco", "2027-04-01", { audience_age: "30-40", audience_style: "dressed up" }),
    night("crowd-b", "disco", "2027-04-02"),
    // More matches than recommendations are ever returned: one night a day from 1 May.
    ...Array.from({ length: MAX_RECOMMENDATIONS + 5 }, (_, i) => night(`many-${String(i).padStart(2, "0")}`, "many", new Date(Date.UTC(2027, 4, 1 + i)).toISOString().slice(0, 10))),
  ],
});

let db: Db;
let n = 0;
async function user(over: { verified?: boolean } = {}): Promise<UserDTO> {
  const id = `usr_t${++n}`;
  await db.query("INSERT INTO users (id, email, name, email_verified_at, age_confirmed_at) VALUES ($1,$2,$3,$4::timestamptz,$5::timestamptz)", [
    id, `${id}@example.com`, `User ${n}`, over.verified === false ? null : NOW.toISOString(), NOW.toISOString(),
  ]);
  return reload(id);
}
const reload = async (id: string) => toUser((await db.query("SELECT * FROM users WHERE id = $1", [id]))[0]);
const save = (u: UserDTO, body: unknown, now: Date = NOW) => updateTasteProfile(db, u, body, { now });

async function rejects(p: Promise<unknown>, code: string, status?: number, message?: RegExp) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.equal(err.code, code, err.message);
    if (status) assert.equal(err.status, status);
    if (message) assert.match(err.message, message);
    return true;
  });
}

// Buyers for the crowd tests: an account with some answers, and paid orders for an event.
let orders = 0;
async function order(userId: string, event: string, kind: "ticket" | "pass" = "ticket") {
  const id = `ord_t${++orders}`;
  await db.query(
    "INSERT INTO orders (id, stripe_session_id, email, event_slug, ticket_type_id, quantity, amount_cents, currency, user_id, kind) VALUES ($1,$2,$3,$4,'std',1,1000,'eur',$5,$6)",
    [id, `cs_test_${id}`, `${userId}@example.com`, event, userId, kind],
  );
}
async function buyer(event: string, answers: { age?: string; genres?: string[]; cities?: string[] } = {}): Promise<UserDTO> {
  const u = await user();
  await db.query("UPDATE users SET age_group = $2, genres = $3::text[], cities = $4::text[] WHERE id = $1", [u.id, answers.age ?? null, answers.genres ?? [], answers.cities ?? []]);
  await order(u.id, event);
  return reload(u.id);
}
const buyers = async (count: number, event: string, answers: Parameters<typeof buyer>[1]) => {
  const made: UserDTO[] = [];
  for (let i = 0; i < count; i++) made.push(await buyer(event, answers));
  return made;
};
const audience = async (slug: string) => (await getEvent(db, slug, NOW))!.audience;

before(async () => {
  db = await createMemoryDb();
  await applySync(db, world(), DEFAULTS);
});

describe("taste profile", () => {
  it("starts empty and not completed, for every account", async () => {
    const u = await user();
    assert.deepEqual(u.profile, EMPTY);
    assert.deepEqual((await getSessionUser(db, (await createSession(db, u.id, "bearer", NOW)).token, NOW))!.profile, EMPTY, "part of the account everywhere it is read");
  });

  it("offers the catalogue's own genres and cities as choices", async () => {
    const facets = await getFacets(db, NOW);
    assert.deepEqual(facets.genres, ["ambient", "disco", "house", "minimal", "techno", "trance"], "lower case, each once, venues without events included");
    assert.deepEqual(facets.cities, ["Milano", "Napoli", "Roma", "Split", "Torino"], "one spelling per city");
    assert.deepEqual(facets.types, ["club", "festival"], "the existing filters are unchanged");
    assert.deepEqual(facets.countries.map((c) => c.country), ["HR", "IT"]);
    assert.deepEqual(splitGenres(" Techno,house , ,HOUSE"), ["techno", "house"]);
  });

  it("saves answers tidied up: lower-case genres, the catalogue's spelling of cities, no duplicates", async () => {
    const u = await user();
    const saved = await save(u, { genres: [" Techno ", "house", "HOUSE"], age_group: "25-34", night_types: ["festival", "club", "club"], cities: ["milano", "ROMA"] });
    assert.deepEqual(saved.profile, { genres: ["techno", "house"], age_group: "25-34", night_types: ["club", "festival"], cities: ["Milano", "Roma"], completed: true });
    assert.deepEqual((await reload(u.id)).profile, saved.profile);
    assert.deepEqual([saved.id, saved.email, saved.email_verified], [u.id, u.email, true], "the answer is the whole account");

    // A field left out keeps what is stored; null or [] clears it. The first save's time stays.
    const later = new Date(NOW.getTime() + 86_400_000);
    assert.deepEqual((await save(saved, { age_group: null }, later)).profile, { ...saved.profile, age_group: null });
    assert.deepEqual((await save(await reload(u.id), { genres: [], cities: ["Split"] }, later)).profile, { genres: [], age_group: null, night_types: ["club", "festival"], cities: ["Split"], completed: true });
    assert.equal(new Date((await db.query("SELECT profile_completed_at FROM users WHERE id = $1", [u.id]))[0].profile_completed_at).toISOString(), NOW.toISOString());
  });

  it("an empty answer is a valid one and still counts as done (the 'Not now' button)", async () => {
    for (const body of [{}, { genres: [], age_group: null, night_types: [], cities: [] }]) {
      const u = await user();
      assert.deepEqual((await save(u, body)).profile, { ...EMPTY, completed: true });
    }
    // Not a condition for anything: an account that has not confirmed its e-mail may answer too.
    assert.equal((await save(await user({ verified: false }), { genres: ["techno"] })).profile.completed, true);
  });

  it("refuses what is not a choice, and changes nothing", async () => {
    const u = await user();
    await save(u, { genres: ["house"], cities: ["Roma"] });
    const before = (await reload(u.id)).profile;
    const bad: unknown[] = [
      null, [], "techno",
      { genres: "techno" }, { genres: [7] }, { genres: ["polka"] }, { genres: ["x".repeat(41)] },
      { genres: Array.from({ length: 11 }, (_, i) => `genre ${i}`) },
      { cities: ["Atlantis"] }, { cities: ["Milano", "Roma", "Split", "Torino", "Napoli", "Atlantis"] }, { cities: "Roma" },
      { age_group: "30-40" }, { age_group: 25 }, { age_group: "" },
      { night_types: ["rave"] }, { night_types: "club" }, { night_types: ["club", 1] },
      { genres: ["techno"], cities: ["Atlantis"] },
    ];
    for (const body of bad) await rejects(save(await reload(u.id), body), "invalid_request", 400);
    assert.deepEqual((await reload(u.id)).profile, before);
    await rejects(save(u, { genres: ["polka"] }), "invalid_request", 400, /'polka' is not one of the genres on offer/);
    await rejects(save(u, { cities: ["Milano", "Roma", "Split", "Torino", "Napoli", "Atlantis"] }), "invalid_request", 400, /at most 5 cities/);
    // The limits themselves are fine.
    assert.equal((await save(u, { genres: ["ambient", "disco", "house", "minimal", "techno", "trance"], cities: ["Milano", "Napoli", "Roma", "Split", "Torino"] })).profile.cities.length, 5);
  });

  it("is deleted with the account", async () => {
    const u = await save(await user(), { genres: ["techno"], age_group: "45+" });
    await deleteAccount(db, u, { confirm: true }, { crm: { upsertOptIn: async () => {}, setOptOut: async () => {} } });
    assert.equal((await db.query("SELECT 1 FROM users WHERE id = $1", [u.id])).length, 0);
  });
});

describe("recommendations", () => {
  const picks = async (u: UserDTO) => (await listRecommendations(db, u, { now: NOW })).events;

  it("are empty for an empty profile", async () => {
    assert.deepEqual(await picks(await user()), []);
    assert.deepEqual(await picks(await save(await user(), {})), []);
  });

  it("are the upcoming events that fit, with the reasons: more reasons first, then the sooner date", async () => {
    const u = await save(await user(), { genres: ["techno"], cities: ["Roma"], night_types: ["festival"], age_group: "25-34" });
    assert.deepEqual(await picks(u), [
      { slug: "tech-a", reasons: ["genre", "age"] }, // 20 Jan; its organiser says 25-35
      { slug: "fest-a", reasons: ["genre", "night_type"] }, // 1 Mar
      { slug: "crowd-a", reasons: ["city", "age"] }, // 1 Apr; 30-40
      { slug: "disco-a", reasons: ["city"] }, // 25 Jan; 40-55 does not overlap 25-34
      { slug: "tech-b", reasons: ["genre"] }, // 10 Feb
      { slug: "crowd-b", reasons: ["city"] }, // 2 Apr
    ], "the event that is over is not suggested");
  });

  it("match an age group against the event's audience range on any overlap", async () => {
    const reasonsFor = async (age_group: string, slug: string) => (await picks(await save(await user(), { age_group }))).find((e) => e.slug === slug)?.reasons;
    assert.deepEqual(await reasonsFor("45+", "disco-a"), ["age"]);
    assert.deepEqual(await reasonsFor("35-44", "disco-a"), ["age"]);
    assert.equal(await reasonsFor("18-24", "disco-a"), undefined);
    assert.deepEqual(await reasonsFor("18-24", "tech-b"), undefined, "an event that says nothing about age is not matched on age");
    assert.deepEqual([parseAgeRange("25-35"), parseAgeRange("45+"), parseAgeRange("35-25"), parseAgeRange(null)], [[25, 35], [45, 200], null, null]);
  });

  it("stop at the maximum", async () => {
    const all = await picks(await save(await user(), { genres: ["minimal"] }));
    assert.equal(all.length, MAX_RECOMMENDATIONS);
    assert.deepEqual([all[0], all[1].slug], [{ slug: "many-00", reasons: ["genre"] }, "many-01"]);
  });
});

describe("crowd: the public audience of an event", () => {
  it("is what the organiser says, or nothing, until enough buyers have answered", async () => {
    assert.equal(CROWD_MIN_BUYERS, 20);
    assert.deepEqual(await audience("crowd-a"), { source: "organiser", age: "30-40", genres: [], style: "dressed up" });
    assert.equal(await audience("crowd-b"), null);
    assert.deepEqual(await audience("disco-a"), { source: "organiser", age: "40-55", genres: [], style: null });
    assert.equal(await audience("tech-b"), null);
  });

  it("each figure needs its own 20 answers: 25 profiles with 19 age answers show no age", async () => {
    // 25 buyers with a profile, but only 19 of them gave an age group and none a genre.
    const withAge = [...(await buyers(12, "crowd-a", { age: "25-34" })), ...(await buyers(7, "crowd-a", { age: "18-24" }))];
    await buyers(6, "crowd-a", { cities: ["Roma"] });
    assert.deepEqual(await audience("crowd-a"), { source: "organiser", age: "30-40", genres: [], style: "dressed up" }, "19 age answers: still the organiser's words");

    // Buying again, or reserving with a pass, does not make one person count twice.
    await order(withAge[0].id, "crowd-a");
    await order(withAge[1].id, "crowd-a");
    await order((await user()).id, "crowd-a"); // a buyer with no answers at all
    const reserved = await user();
    await db.query("UPDATE users SET age_group = '18-24' WHERE id = $1", [reserved.id]);
    await order(reserved.id, "crowd-a", "pass");
    assert.equal((await audience("crowd-a"))?.source, "organiser");

    // The 20th age answer: the most common group, and still no genres.
    const twentieth = await buyer("crowd-a", { age: "18-24" });
    assert.deepEqual(await audience("crowd-a"), { source: "buyers", age: "25-34", genres: [], style: null });

    // 19 buyers name a genre: not enough for genres. The 20th makes it two most common ones.
    for (const [i, u] of withAge.entries()) await db.query("UPDATE users SET genres = $2::text[] WHERE id = $1", [u.id, i < 12 ? ["techno", "house"] : i < 16 ? ["techno"] : ["disco", "house"]]);
    assert.deepEqual(await audience("crowd-a"), { source: "buyers", age: "25-34", genres: [], style: null });
    await db.query("UPDATE users SET genres = '{disco}' WHERE id = $1", [twentieth.id]);
    assert.deepEqual(await audience("crowd-a"), { source: "buyers", age: "25-34", genres: ["techno", "house"], style: null }, "techno 16, house 15, disco 4");

    // The same answer in the list and nothing in it but the four fields: no counts, no shares.
    const listed = (await listEvents(db, { now: NOW, limit: 100 })).events.find((e) => e.slug === "crowd-a")!;
    assert.deepEqual(listed.audience, await audience("crowd-a"));
    assert.deepEqual(Object.keys(listed.audience!).sort(), ["age", "genres", "source", "style"]);

    // An account that is deleted takes its answers out: back under 20, back to the organiser.
    await deleteAccount(db, twentieth, { confirm: true }, { crm: { upsertOptIn: async () => {}, setOptOut: async () => {} } });
    assert.deepEqual(await audience("crowd-a"), { source: "organiser", age: "30-40", genres: [], style: "dressed up" });
  });

  it("shows one figure without the other, and nothing when the organiser said nothing", async () => {
    // 20 buyers chose a genre, 19 of them also an age group.
    await buyers(19, "crowd-b", { age: "35-44", genres: ["house"] });
    assert.equal(await audience("crowd-b"), null, "19 of each and no organiser statement: nothing");
    await buyer("crowd-b", { genres: ["disco"] });
    assert.deepEqual(await audience("crowd-b"), { source: "buyers", age: null, genres: ["house", "disco"], style: null });
    await buyer("crowd-b", { age: "45+" });
    assert.deepEqual(await audience("crowd-b"), { source: "buyers", age: "35-44", genres: ["house", "disco"], style: null });
    // Other events are untouched by these buyers.
    assert.equal(await audience("tech-b"), null);
  });

  it("feeds the 'age' reason of recommendations", async () => {
    const u = await save(await user(), { age_group: "35-44" });
    const reasons = (await listRecommendations(db, u, { now: NOW })).events.find((e) => e.slug === "crowd-b")?.reasons;
    assert.deepEqual(reasons, ["age"]);
  });
});

describe("profile over the API", () => {
  it("PUT /me/profile, GET /me, GET /me/recommendations, GET /filters", async () => {
    // The routes use the real clock, so this night is set after today.
    const live = await createMemoryDb();
    const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await applySync(live, { clubs: world().clubs, events: [night("live-night", "tech", soon)] }, DEFAULTS);
    await live.query("INSERT INTO users (id, email, name, email_verified_at, age_confirmed_at) VALUES ('usr_live', 'live@example.com', 'Live', now(), now())");
    const token = (await createSession(live, "usr_live", "bearer")).token;
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(live);
    const profileRoute = await import("../app/api/v1/me/profile/route");
    const meRoute = await import("../app/api/v1/me/route");
    const picksRoute = await import("../app/api/v1/me/recommendations/route");
    const filtersRoute = await import("../app/api/v1/filters/route");
    const url = "https://site.test/api/v1";
    const call = async (res: Promise<Response>) => {
      const r = await res;
      return { status: r.status, body: await r.json() };
    };
    const put = (body: unknown, headers: Record<string, string> = auth) => call(profileRoute.PUT(new Request(`${url}/me/profile`, { method: "PUT", headers, body: JSON.stringify(body) }), undefined as never));

    const filters = await call(filtersRoute.GET(new Request(`${url}/filters`), undefined as never));
    assert.deepEqual([filters.body.data.genres.includes("techno"), filters.body.data.cities.includes("Milano"), Array.isArray(filters.body.data.types)], [true, true, true]);

    assert.equal((await put({ genres: ["techno"] }, { "content-type": "application/json" })).status, 401);
    assert.equal((await call(picksRoute.GET(new Request(`${url}/me/recommendations`), undefined as never))).status, 401);
    assert.deepEqual((await call(picksRoute.GET(new Request(`${url}/me/recommendations`, { headers: auth }), undefined as never))).body, { data: { events: [] } });

    // The app sends all four fields, with null for "no age group".
    const saved = await put({ genres: ["techno"], age_group: null, night_types: ["club"], cities: [] });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.data.profile, { genres: ["techno"], age_group: null, night_types: ["club"], cities: [], completed: true });
    assert.equal(saved.body.data.email, "live@example.com");
    assert.deepEqual((await call(meRoute.GET(new Request(`${url}/me`, { headers: auth }), undefined as never))).body.data.profile, saved.body.data.profile);
    assert.deepEqual((await call(picksRoute.GET(new Request(`${url}/me/recommendations`, { headers: auth }), undefined as never))).body, {
      data: { events: [{ slug: "live-night", reasons: ["genre", "night_type"] }] },
    });

    const bad = await put({ genres: ["polka"] });
    assert.deepEqual([bad.status, bad.body.error.code], [400, "invalid_request"]);
    const foreign = await put({ genres: [] }, { cookie: `session=${token}`, origin: "https://evil.test", "content-type": "application/json" });
    assert.deepEqual([foreign.status, foreign.body.error.code], [403, "cross_site_request"]);
  });

  it("a just-confirmed account passes through the taste step once", async () => {
    const { viaTasteStep } = await import("../app/api/_auth");
    const fresh = await user();
    assert.equal(viaTasteStep(fresh, "/events/night?campaign=c1"), "/account/taste?next=%2Fevents%2Fnight%3Fcampaign%3Dc1");
    assert.equal(viaTasteStep(await save(fresh, {}), "/events/night?campaign=c1"), "/events/night?campaign=c1", "answered or skipped: never again");
  });
});

describe("what the pages show", () => {
  const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
  const text = (el: Parameters<typeof renderToStaticMarkup>[0]) => html(el).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const OPENS = "2027-03-01T09:00:00Z";
  const PUBLIC = "2027-03-08T09:00:00Z";
  let seq = 0;
  /** A festival with an early-bird type and a general one, as the catalogue shows it at `now`. */
  async function festival(now: Date) {
    const slug = `show-${++seq}`;
    await applySync(db, {
      events: [{
        slug, club: "fest", title: "Show", date: "2027-06-10", doors: "14:00", min_age: 18, early_opens_at: OPENS, public_sale_at: PUBLIC,
        ticket_types: [{ id: "early", name: "Early bird weekend", price: 100, capacity: 50, early_bird: true }, { id: "ga", name: "Weekend", price: 80, capacity: 500 }],
      }],
    }, DEFAULTS);
    return (await getEvent(db, slug, now))!;
  }
  const dates = { opens: "Mon 1 Mar 2027, 10:00 (CET)", publicSale: "Mon 8 Mar 2027, 10:00 (CET)" };

  it("the crowd line, for information", () => {
    const organiser: AudienceDTO = { source: "organiser", age: "25-35", genres: [], style: "mostly in black" };
    const fromBuyers: AudienceDTO = { source: "buyers", age: "25-34", genres: ["techno", "house"], style: null };
    assert.equal(crowdLine(organiser), "According to the organiser: 25–35 · mostly in black");
    assert.equal(crowdLine(fromBuyers), "People going: mostly 25–34 · techno, house");
    assert.equal(crowdLine({ ...fromBuyers, age: null }), "People going: techno, house");
    assert.equal(crowdLine({ ...fromBuyers, age: "45+", genres: [] }), "People going: mostly 45+");
    assert.equal(crowdLine({ ...organiser, age: null }), "According to the organiser: mostly in black");
    assert.equal(crowdLine(null), null);
    assert.equal(html(createElement(Crowd, { audience: null })), "");
    assert.match(text(createElement(Crowd, { audience: fromBuyers })), /Crowd People going: mostly 25–34 · techno, house For information only\. It does not affect who can buy\./);
  });

  it("before early access opens: every ticket type says from when, and nothing is offered for sale", async () => {
    const event = await festival(new Date("2027-02-20T12:00:00Z"));
    const buy = text(createElement(BuyWidget, { event, dates }));
    assert.match(buy, /Early bird weekend Early bird €100 On sale from Mon 1 Mar 2027, 10:00 \(CET\)/);
    assert.match(buy, /Weekend €80 On sale from Mon 8 Mar 2027, 10:00 \(CET\)/);
    assert.match(buy, /Tickets are not on sale yet\./);
    assert.doesNotMatch(html(createElement(BuyWidget, { event, dates })), /<button|<input|<form|left</, "no control and no seat count");
    const box = text(createElement(EarlyBirdBox, { event, opens: dates.opens, publicSale: dates.publicSale }));
    assert.match(box, /Early birds open on Mon 1 Mar 2027, 10:00 \(CET\) Public sale from Mon 8 Mar 2027, 10:00 \(CET\)/);
    assert.match(box, /Create an account or sign in to join the early-bird list/);
    assert.equal(fromPrice(event)?.id, "ga", "nothing on sale yet: the lowest price there will be");
    assert.match(text(createElement(EventRow, { event, note: "" })), /Early birds soon/);
  });

  it("during early access: the early-bird type is shown as such, the rest waits for the public sale", async () => {
    const event = await festival(new Date("2027-03-03T12:00:00Z"));
    const buy = text(createElement(BuyWidget, { event, dates }));
    assert.match(buy, /Early bird weekend Early bird €100 50 left/);
    assert.match(buy, /Weekend €80 On sale from Mon 8 Mar 2027, 10:00 \(CET\)/);
    assert.match(buy, /Early-bird tickets are for people on the early-bird list\./);
    assert.doesNotMatch(html(createElement(BuyWidget, { event, dates })), /<button|<input|<form/, "a visitor who is not signed in gets no buy form");
    assert.match(text(createElement(EarlyBirdBox, { event, opens: dates.opens, publicSale: dates.publicSale })), /Early birds open now for people on the list/);
    assert.equal(fromPrice(event)?.id, "early", "the price shown is one that can be paid now");
    assert.match(text(createElement(EventRow, { event, note: "" })), /from €100 Early birds open/);
    assert.match(text(createElement(EarlyBirdList, { events: [event] })), /Show Fest · Split · Croatia Early birds open now for people on the list · Public sale from Mon 8 Mar 2027, 10:00 \(CET\)/);
  });

  it("from the public sale: nothing special", async () => {
    const event = await festival(new Date("2027-03-10T12:00:00Z"));
    assert.equal(html(createElement(EarlyBirdBox, { event, opens: dates.opens, publicSale: dates.publicSale })), "");
    const buy = text(createElement(BuyWidget, { event, dates }));
    assert.match(buy, /Early bird weekend Early bird €100 50 left Weekend €80 500 left/);
    assert.match(buy, /Create an account or sign in to buy tickets/);
    assert.doesNotMatch(text(createElement(EventRow, { event, note: "" })), /Early birds/);
  });

  it("an event row carries a given note in place of the taste mark", async () => {
    const event = (await getEvent(db, "tech-a", NOW))!;
    assert.match(text(createElement(EventRow, { event, note: "Your music · Your city" })), /Your music · Your city/);
    assert.doesNotMatch(text(createElement(EventRow, { event })), /Matches your taste/, "the mark only appears in the browser, for a signed-in visitor it fits");
  });
});
