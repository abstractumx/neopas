// Early birds against an in-memory PGlite database: the sale phases, the one gate both ways
// of paying (and pass reservations) go through, the commission of a ticket type, the
// early-bird list and the sync fields. Stripe is faked throughout.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { deleteAccount } from "../backend/services/account";
import { createSession, toUser } from "../backend/services/auth";
import { createApplePayOrder, createCheckout, type CheckoutSessionParams, type PaymentIntentParams } from "../backend/services/checkout";
import { joinEarlyBirds, leaveEarlyBirds, listMyEarlyBirds } from "../backend/services/early-birds";
import { getEvent, listEarlyBirdEvents, listEvents } from "../backend/services/events";
import { reserveWithPass } from "../backend/services/pass-reservations";
import { applySync } from "../backend/services/sync";
import { handleStripeEvent } from "../backend/services/tickets";
import { checkAnswer } from "../backend/services/voice";
import { salePhase, typeOnSale } from "../shared/sale";
import type { UserDTO } from "../shared/types";

// Early access opens Monday 1 March 2027 at 10:00 in Rome; the public sale a week later.
const OPENS = "2027-03-01T09:00:00Z";
const PUBLIC = "2027-03-08T09:00:00Z";
const BEFORE = new Date("2027-02-20T12:00:00Z");
const EARLY = new Date("2027-03-03T12:00:00Z");
const AFTER = new Date("2027-03-10T12:00:00Z");
const DEFAULTS = { currency: "eur", timezone: "Europe/Rome" };
const hook = { sendEmail: async () => {}, siteUrl: "https://site.test" };

const types = () => [
  { id: "early", name: "Early bird", price: 100, capacity: 50, early_bird: true, commission_percent: 15 },
  { id: "ga", name: "General admission", price: 150, capacity: 500 },
];
const fest = (slug: string, club: string, extra: Record<string, unknown> = {}) => ({
  slug, club, title: slug, date: "2027-06-10", doors: "14:00", min_age: 18, ticket_types: types(), early_opens_at: OPENS, public_sale_at: PUBLIC, ...extra,
});
const world = () => ({
  clubs: [
    { slug: "fest", name: "Fest", type: "festival", city: "Split", country: "HR", commission_percent: 10, stripe_account: "acct_FEST", pass_accepted: true, pass_fee_percent: 40 },
    { slug: "club", name: "Club", type: "club", city: "Milano", country: "IT", commission_percent: 10, stripe_account: "acct_CLUB" },
  ],
  events: [
    fest("birds", "fest", { pass_seats: 5, pass_ticket_type: "early" }),
    fest("birds-ga", "fest", { pass_seats: 5, pass_ticket_type: "ga" }),
    fest("later-birds", "fest", { early_opens_at: "2027-04-01T09:00:00Z", public_sale_at: "2027-04-10T09:00:00Z" }),
    fest("club-birds", "club"),
    // Early access still running on paper, but the event itself is over by March.
    fest("old-birds", "fest", { date: "2027-02-25", early_opens_at: "2027-02-01T09:00:00Z", public_sale_at: "2027-03-30T09:00:00Z" }),
    {
      slug: "plain", club: "fest", title: "plain", date: "2027-06-12", doors: "14:00", min_age: 18,
      ticket_types: [{ id: "ga", name: "General admission", price: 150, capacity: 500 }, { id: "zero", name: "No commission", price: 80, capacity: 10, commission_percent: 0 }],
    },
  ],
  passes: {
    enabled: true, currency: "eur",
    plans: [{ id: "p3", name: "3-month pass", months: 3, price: 100, events_per_month: 4 }, { id: "p12", name: "12-month pass", months: 12, price: 300, events_per_month: 4 }],
  },
});

let db: Db;
let n = 0;
async function user(over: { verified?: boolean; age?: boolean } = {}): Promise<UserDTO> {
  const id = `usr_eb${++n}`;
  await db.query(
    "INSERT INTO users (id, email, name, email_verified_at, age_confirmed_at) VALUES ($1,$2,$3,$4::timestamptz,$5::timestamptz)",
    [id, `${id}@example.com`, `User ${n}`, over.verified === false ? null : BEFORE.toISOString(), over.age === false ? null : BEFORE.toISOString()],
  );
  return toUser((await db.query("SELECT * FROM users WHERE id = $1", [id]))[0]);
}
/** A verified user holding a pass bought at `at`. */
async function passHolder(plan: string, at: Date): Promise<UserDTO> {
  const u = await user();
  const res = await handleStripeEvent(
    db,
    {
      type: "checkout.session.completed", created: Math.floor(at.getTime() / 1000),
      data: { object: { id: `cs_test_${u.id}`, payment_status: "paid", amount_total: 10000, currency: "eur", metadata: { kind: "pass", plan, user_id: u.id } } },
    },
    hook,
  );
  assert.equal(res.status, "pass_created");
  return u;
}
async function rejects(p: Promise<unknown>, code: string, status?: number, message?: RegExp) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.equal(err.code, code, err.message);
    if (status) assert.equal(err.status, status);
    if (message) assert.match(err.message, message);
    return true;
  });
}
const held = async (slug: string) => (await db.query<{ n: number }>("SELECT COALESCE(SUM(quantity), 0)::int AS n FROM checkout_holds WHERE event_slug = $1", [slug]))[0].n;
const order = (event: string, ticket_type: string, quantity = 1) => ({ event, ticket_type, quantity });

// Both ways of paying, reduced to what the gate decides: refused, or the commission Stripe is asked for.
let seq = 0;
const applePay = { publishableKey: "pk_test_x", merchantId: "merchant.test.tickets", country: "IT" };
const WAYS: [string, (body: unknown, buyer: UserDTO | null, now: Date) => Promise<number>][] = [
  ["Stripe Checkout page", async (body, buyer, now) => {
    const calls: CheckoutSessionParams[] = [];
    await createCheckout(db, body, buyer, { siteUrl: "https://site.test", now, createSession: async (p) => (calls.push(p), { id: `cs_test_eb_${++seq}`, url: "https://stripe.test/pay" }) });
    return calls[0].payment_intent_data.application_fee_amount;
  }],
  ["Apple Pay", async (body, buyer, now) => {
    const calls: PaymentIntentParams[] = [];
    await createApplePayOrder(db, body, buyer, { config: applePay, now, createIntent: async (p) => (calls.push(p), { id: `pi_test_eb_${++seq}`, client_secret: "pi_secret" }) });
    return calls[0].application_fee_amount;
  }],
];

let stranger: UserDTO, member: UserDTO, holder: UserDTO, lapsed: UserDTO;

before(async () => {
  db = await createMemoryDb();
  await applySync(db, world(), DEFAULTS);
  stranger = await user();
  member = await user();
  await joinEarlyBirds(db, member, "birds", { now: BEFORE });
  holder = await passHolder("p12", new Date("2027-02-01T12:00:00Z")); // valid into 2028
  lapsed = await passHolder("p3", new Date("2026-10-01T12:00:00Z")); // ended on 1 January 2027
});

describe("early birds: sale phases", () => {
  it("come from the clock alone", () => {
    assert.equal(salePhase(null, null, EARLY), null, "no early access: sold as always");
    assert.equal(salePhase(OPENS, PUBLIC, BEFORE), "upcoming");
    assert.equal(salePhase(OPENS, PUBLIC, new Date(new Date(OPENS).getTime() - 1)), "upcoming");
    assert.equal(salePhase(OPENS, PUBLIC, new Date(OPENS)), "early", "opens at the instant itself");
    assert.equal(salePhase(OPENS, PUBLIC, new Date(new Date(PUBLIC).getTime() - 1)), "early");
    assert.equal(salePhase(OPENS, PUBLIC, new Date(PUBLIC)), "public");
    assert.deepEqual([null, "upcoming", "early", "public"].map((p) => [typeOnSale(p as never, true), typeOnSale(p as never, false)]), [[true, true], [false, false], [true, false], [true, true]]);
  });

  it("show in the catalogue: the window, the phase and which ticket types are on sale", async () => {
    const at = async (slug: string, now: Date) => {
      const e = (await getEvent(db, slug, now))!;
      return { early: e.early_access, types: e.ticket_types.map((t) => [t.id, t.early_bird, t.on_sale]) };
    };
    const window = { opens_at: "2027-03-01T09:00:00.000Z", public_sale_at: "2027-03-08T09:00:00.000Z" };
    assert.deepEqual(await at("birds", BEFORE), { early: { ...window, phase: "upcoming" }, types: [["early", true, false], ["ga", false, false]] });
    assert.deepEqual(await at("birds", EARLY), { early: { ...window, phase: "early" }, types: [["early", true, true], ["ga", false, false]] });
    assert.deepEqual(await at("birds", AFTER), { early: { ...window, phase: "public" }, types: [["early", true, true], ["ga", false, true]] });
    assert.deepEqual(await at("plain", EARLY), { early: null, types: [["ga", false, true], ["zero", false, true]] }, "no early access: as before");
    // The list answers the same way, and seats are a separate matter from the phase.
    const listed = (await listEvents(db, { now: EARLY })).events.find((e) => e.slug === "birds")!;
    assert.deepEqual([listed.early_access?.phase, listed.ticket_types.map((t) => t.on_sale), listed.ticket_types.every((t) => t.remaining > 0)], ["early", [true, false], true]);
  });

  it("list the festivals with early birds announced or open, soonest opening first", async () => {
    const at = async (now: Date) => (await listEarlyBirdEvents(db, { now })).map((e) => `${e.slug}:${e.early_access?.phase}`);
    assert.deepEqual(await at(BEFORE), ["old-birds:early", "birds:upcoming", "birds-ga:upcoming", "later-birds:upcoming"], "the club's event is not a festival");
    assert.deepEqual(await at(EARLY), ["birds:early", "birds-ga:early", "later-birds:upcoming"], "an event that is over is gone");
    assert.deepEqual(await at(AFTER), ["later-birds:upcoming"], "the public sale ends an event's time on this list");
    assert.deepEqual(await at(new Date("2027-04-11T00:00:00Z")), []);
    assert.equal((await listEarlyBirdEvents(db, { now: BEFORE, limit: 2 })).length, 2);
  });

  it("keep voice ordering from proposing a ticket type that is not on sale", async () => {
    const events = [(await getEvent(db, "birds", EARLY))!];
    const pick = (ticket_type: string) => checkAnswer({ status: "match", event: "birds", ticket_type, quantity: 1, message: "" }, events);
    assert.equal(pick("early").status, "match");
    assert.deepEqual(pick("ga"), { status: "none", message: "General admission tickets for birds are not on sale yet." });
  });
});

describe("early birds: the gate at checkout", () => {
  for (const [name, buy] of WAYS) {
    it(`${name}: nothing can be bought before early access opens`, async () => {
      const holds = await held("birds");
      for (const who of [stranger, member, holder]) {
        await rejects(buy(order("birds", "early"), who, BEFORE), "not_on_sale_yet", 409, /^Tickets go on sale on Mon 1 Mar 2027, 10:00 /);
        await rejects(buy(order("birds", "ga"), who, BEFORE), "not_on_sale_yet", 409, /goes on sale with the public sale on Mon 8 Mar 2027, 10:00 /);
      }
      assert.equal(await held("birds"), holds, "a refusal holds no seat");
    });

    it(`${name}: during early access, only early-bird types and only for the list or a pass`, async () => {
      const holds = await held("birds");
      await rejects(buy(order("birds", "early"), stranger, EARLY), "early_access_only", 403, /Join the list to buy now/);
      await rejects(buy(order("birds", "early"), lapsed, EARLY), "early_access_only", 403);
      await rejects(buy(order("birds-ga", "early"), member, EARLY), "early_access_only", 403);
      for (const who of [stranger, member, holder]) {
        await rejects(buy(order("birds", "ga"), who, EARLY), "not_on_sale_yet", 409, /public sale on Mon 8 Mar 2027/);
      }
      // The account rules come first, as for any purchase.
      await rejects(buy(order("birds", "early"), null, EARLY), "auth_required", 401);
      await rejects(buy(order("birds", "early"), await user({ verified: false }), EARLY), "email_not_verified", 403);
      await rejects(buy(order("birds", "nope"), member, EARLY), "ticket_type_not_found", 404);
      assert.equal(await held("birds"), holds, "a refusal holds no seat");

      // On the list, or with a pass that is valid now: the early-bird type, at its own commission (15%, the venue's is 10%).
      assert.equal(await buy(order("birds", "early", 2), member, EARLY), 3000);
      assert.equal(await buy(order("birds", "early"), holder, EARLY), 1500);
      assert.equal(await buy(order("birds-ga", "early"), holder, EARLY), 1500, "a pass opens every event's early access");
      assert.equal(await held("birds"), holds + 3);
    });

    it(`${name}: from the public sale, every type for everyone who may buy`, async () => {
      assert.equal(await buy(order("birds", "early"), stranger, AFTER), 1500, "the early-bird type keeps its own commission");
      assert.equal(await buy(order("birds", "ga", 2), stranger, AFTER), 3000, "10% of 2 x 150.00: the venue's commission");
      await rejects(buy(order("birds", "ga"), null, AFTER), "auth_required", 401);
    });

    it(`${name}: an event without early access sells as before, and a ticket type's commission may be zero`, async () => {
      assert.equal(await buy(order("plain", "ga"), stranger, BEFORE), 1500);
      assert.equal(await buy(order("plain", "zero", 3), stranger, BEFORE), 0, "0 is a commission of its own, not 'use the venue's'");
    });
  }

  it("applies to pass reservations too: none before early access, then only an early-bird pass type", async () => {
    const counters = async (slug: string) => (await db.query("SELECT pass_reserved FROM events WHERE slug = $1", [slug]))[0].pass_reserved;
    await rejects(reserveWithPass(db, holder, "birds", {}, { now: BEFORE }), "not_on_sale_yet", 409, /^Tickets go on sale on/);
    await rejects(reserveWithPass(db, holder, "birds-ga", {}, { now: BEFORE }), "not_on_sale_yet", 409);
    await rejects(reserveWithPass(db, holder, "birds-ga", {}, { now: EARLY }), "not_on_sale_yet", 409, /public sale/);
    assert.deepEqual([await counters("birds"), await counters("birds-ga")], [0, 0]);
    assert.equal((await reserveWithPass(db, holder, "birds", {}, { now: EARLY })).event, "birds");
    assert.equal((await reserveWithPass(db, holder, "birds-ga", {}, { now: AFTER })).event, "birds-ga");
    assert.deepEqual([await counters("birds"), await counters("birds-ga")], [1, 1]);
  });
});

describe("early birds: the list", () => {
  const onList = async (slug: string) => (await db.query<{ user_id: string }>("SELECT user_id FROM early_bird_signups WHERE event_slug = $1 ORDER BY user_id", [slug])).map((r) => r.user_id);

  it("is joined with an account that may buy, while early access is announced or open", async () => {
    const [a, b] = [await user(), await user()];
    await rejects(joinEarlyBirds(db, null, "later-birds", { now: BEFORE }), "auth_required", 401);
    await rejects(joinEarlyBirds(db, await user({ verified: false }), "later-birds", { now: BEFORE }), "email_not_verified", 403);
    await rejects(joinEarlyBirds(db, await user({ age: false }), "later-birds", { now: BEFORE }), "account_age_unconfirmed", 403);

    assert.deepEqual(await joinEarlyBirds(db, a, "later-birds", { now: BEFORE }), { joined: true }, "announced");
    assert.deepEqual(await joinEarlyBirds(db, a, "later-birds", { now: EARLY }), { joined: true }, "twice changes nothing");
    assert.deepEqual(await joinEarlyBirds(db, b, "later-birds", { now: new Date("2027-04-05T00:00:00Z") }), { joined: true }, "open");
    assert.deepEqual(await onList("later-birds"), [a.id, b.id].sort());

    await rejects(joinEarlyBirds(db, a, "birds", { now: AFTER }), "early_access_over", 409, /is over/);
    await rejects(joinEarlyBirds(db, a, "plain", { now: EARLY }), "early_access_over", 409, /no early-bird list/);
    await rejects(joinEarlyBirds(db, a, "old-birds", { now: EARLY }), "early_access_over", 409);
    await rejects(joinEarlyBirds(db, a, "ghost", { now: EARLY }), "event_not_found", 404);
    await rejects(joinEarlyBirds(db, a, "Not A Slug", { now: EARLY }), "event_not_found", 404);
  });

  it("is what opens early access, and leaving closes it again", async () => {
    const [, buy] = WAYS[0];
    const u = await user();
    await rejects(buy(order("birds", "early"), u, EARLY), "early_access_only", 403);
    await joinEarlyBirds(db, u, "birds", { now: EARLY });
    assert.equal(await buy(order("birds", "early"), u, EARLY), 1500);
    assert.deepEqual(await leaveEarlyBirds(db, u, "birds"), { joined: false });
    assert.deepEqual(await leaveEarlyBirds(db, u, "birds"), { joined: false }, "twice changes nothing");
    await rejects(buy(order("birds", "early"), u, EARLY), "early_access_only", 403);
    await rejects(leaveEarlyBirds(db, null, "birds"), "auth_required", 401);
    await rejects(leaveEarlyBirds(db, u, "ghost"), "event_not_found", 404);
  });

  it("shows an account only its own lists, and goes with the account when it is deleted", async () => {
    const [a, b] = [await user(), await user()];
    await joinEarlyBirds(db, a, "birds", { now: BEFORE });
    await joinEarlyBirds(db, a, "birds-ga", { now: new Date(BEFORE.getTime() + 60_000) });
    await joinEarlyBirds(db, b, "birds-ga", { now: BEFORE });
    assert.deepEqual(await listMyEarlyBirds(db, a), { events: ["birds-ga", "birds"] }, "latest first");
    assert.deepEqual(await listMyEarlyBirds(db, b), { events: ["birds-ga"] });
    await rejects(listMyEarlyBirds(db, null), "auth_required", 401);

    await deleteAccount(db, a, { confirm: true }, { crm: { upsertOptIn: async () => {}, setOptOut: async () => {} } });
    assert.equal((await db.query("SELECT 1 FROM early_bird_signups WHERE user_id = $1", [a.id])).length, 0);
    assert.ok((await onList("birds-ga")).includes(b.id), "other people's places stay");
  });

  it("works over the API: public list, bearer session to join and leave", async () => {
    // The routes use the real clock, so this festival's window is set around today.
    const live = await createMemoryDb();
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000);
    await applySync(
      live,
      {
        clubs: world().clubs,
        events: [
          fest("live-birds", "fest", { date: day(40).toISOString().slice(0, 10), early_opens_at: day(-1).toISOString(), public_sale_at: day(5).toISOString() }),
          fest("live-public", "fest", { date: day(40).toISOString().slice(0, 10), early_opens_at: day(-9).toISOString(), public_sale_at: day(-2).toISOString() }),
        ],
      },
      DEFAULTS,
    );
    await live.query("INSERT INTO users (id, email, name, email_verified_at, age_confirmed_at) VALUES ('usr_live', 'live@example.com', 'Live', now(), now())");
    const auth = { authorization: `Bearer ${(await createSession(live, "usr_live", "bearer")).token}` };
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(live);
    const listRoute = await import("../app/api/v1/early-birds/route");
    const joinRoute = await import("../app/api/v1/events/[slug]/early-bird/route");
    const mineRoute = await import("../app/api/v1/me/early-birds/route");
    const url = "https://site.test/api/v1";
    const ctx = (slug: string) => ({ params: Promise.resolve({ slug }) });
    const call = async (res: Promise<Response>) => {
      const r = await res;
      return { status: r.status, cache: r.headers.get("cache-control"), body: await r.json() };
    };

    const list = await call(listRoute.GET(new Request(`${url}/early-birds`), undefined as never));
    assert.equal(list.status, 200);
    assert.match(list.cache!, /^public/, "the same answer for everyone, so it may be cached");
    assert.deepEqual(list.body.data.map((e: { slug: string; early_access: { phase: string } }) => [e.slug, e.early_access.phase]), [["live-birds", "early"]]);

    const join = (slug: string, headers: Record<string, string> = {}) => call(joinRoute.POST(new Request(`${url}/events/${slug}/early-bird`, { method: "POST", headers }), ctx(slug)));
    const leave = (slug: string, headers: Record<string, string> = {}) => call(joinRoute.DELETE(new Request(`${url}/events/${slug}/early-bird`, { method: "DELETE", headers }), ctx(slug)));
    const mine = (headers: Record<string, string> = {}) => call(mineRoute.GET(new Request(`${url}/me/early-birds`, { headers }), undefined as never));

    assert.deepEqual([(await join("live-birds")).status, (await leave("live-birds")).status, (await mine()).status], [401, 401, 401]);
    assert.deepEqual((await mine(auth)).body, { data: { events: [] } });
    assert.deepEqual(await join("live-birds", auth).then((r) => [r.status, r.body]), [200, { data: { joined: true } }]);
    assert.deepEqual((await mine(auth)).body, { data: { events: ["live-birds"] } });
    const over = await join("live-public", auth);
    assert.deepEqual([over.status, over.body.error.code], [409, "early_access_over"]);
    assert.deepEqual(await leave("live-birds", auth).then((r) => [r.status, r.body]), [200, { data: { joined: false } }]);
    assert.deepEqual((await mine(auth)).body, { data: { events: [] } });
    // A browser's cookie session from another site is refused before anything happens.
    const token = auth.authorization.slice(7);
    const foreign = await join("live-birds", { cookie: `session=${token}`, origin: "https://evil.test" });
    assert.deepEqual([foreign.status, foreign.body.error.code], [403, "cross_site_request"]);
  });
});

describe("early birds: catalogue sync", () => {
  const club = { slug: "sync-fest", name: "Sync Fest", type: "festival", city: "Lisboa", country: "PT", commission_percent: 8, stripe_account: "acct_SYNC" };
  const event = (extra: Record<string, unknown> = {}, ticket_types: unknown[] = types()) => ({
    slug: "sync-event", club: "sync-fest", title: "Sync", date: "2027-07-01", doors: "16:00", min_age: 18, ticket_types, ...extra,
  });
  const stored = async (slug = "sync-event") => {
    const e = (await db.query("SELECT early_opens_at, public_sale_at, audience_age, audience_style FROM events WHERE slug = $1", [slug]))[0];
    const t = await db.query("SELECT id, early_bird, commission_percent FROM ticket_types WHERE event_slug = $1 ORDER BY position", [slug]);
    return {
      opens: e.early_opens_at ? new Date(e.early_opens_at).toISOString() : null, public: e.public_sale_at ? new Date(e.public_sale_at).toISOString() : null,
      age: e.audience_age, style: e.audience_style, types: t.map((r) => [r.id, r.early_bird, r.commission_percent]),
    };
  };
  const plainTypes = [{ id: "early", name: "Early bird", price: 100, capacity: 50 }, { id: "ga", name: "General admission", price: 150, capacity: 500 }];

  it("a payload without the new fields works as before and leaves what is stored alone", async () => {
    await applySync(db, { clubs: [club], events: [event({}, plainTypes)] }, DEFAULTS);
    assert.deepEqual(await stored(), { opens: null, public: null, age: null, style: null, types: [["early", false, null], ["ga", false, null]] }, "defaults for a new event");

    await applySync(db, { events: [event({ early_opens_at: "2027-03-01T10:00:00+01:00", public_sale_at: PUBLIC, audience_age: "25-35", audience_style: "  easy-going, dressed up  " })] }, DEFAULTS);
    const full = { opens: "2027-03-01T09:00:00.000Z", public: "2027-03-08T09:00:00.000Z", age: "25-35", style: "easy-going, dressed up", types: [["early", true, 15], ["ga", false, null]] };
    assert.deepEqual(await stored(), full, "instants are stored in UTC, text is trimmed");

    // An older tool that has never heard of early birds publishes the same event again.
    await applySync(db, { events: [event({ title: "Sync, renamed" }, plainTypes)] }, DEFAULTS);
    assert.deepEqual(await stored(), full);
    assert.equal((await getEvent(db, "sync-event", EARLY))!.title, "Sync, renamed");
  });

  it("null switches a field off", async () => {
    await applySync(db, { events: [event({ audience_age: null, audience_style: "" }, [{ ...types()[0], commission_percent: null }, types()[1]])] }, DEFAULTS);
    const now = await stored();
    assert.deepEqual([now.age, now.style, now.types], [null, null, [["early", true, null], ["ga", false, null]]]);
    await applySync(db, { events: [event({ early_opens_at: null, public_sale_at: null })] }, DEFAULTS);
    assert.deepEqual([(await stored()).opens, (await stored()).public, (await getEvent(db, "sync-event", EARLY))!.early_access], [null, null, null]);
    // With early access off, the event is free to have no early-bird type at all.
    await applySync(db, { events: [event({}, types().map((t) => ({ ...t, early_bird: false })))] }, DEFAULTS);
    assert.deepEqual((await stored()).types.map((t) => t[1]), [false, false]);
  });

  it("refuses bad values and changes nothing", async () => {
    const window = { early_opens_at: OPENS, public_sale_at: PUBLIC };
    const bad: [Record<string, unknown>, unknown[]?][] = [
      [{ early_opens_at: OPENS }],
      [{ public_sale_at: PUBLIC }],
      [{ early_opens_at: OPENS, public_sale_at: null }],
      [{ early_opens_at: PUBLIC, public_sale_at: OPENS }],
      [{ early_opens_at: OPENS, public_sale_at: OPENS }],
      [{ early_opens_at: "2027-03-01 09:00", public_sale_at: PUBLIC }],
      [{ early_opens_at: "2027-03-01T09:00:00", public_sale_at: PUBLIC }], // no zone: which 09:00?
      [{ early_opens_at: "2027-02-30T09:00:00Z", public_sale_at: PUBLIC }],
      [{ early_opens_at: 1772355600, public_sale_at: PUBLIC }],
      [window, types().map((t) => ({ ...t, early_bird: false }))],
      [window, plainTypes], // nothing stored says "early bird" either (see the test above)
      [{ audience_age: "35-25" }],
      [{ audience_age: "5-99" }],
      [{ audience_age: "25–35" }],
      [{ audience_age: "twenties" }],
      [{ audience_age: 25 }],
      [{ audience_style: "x".repeat(121) }],
      [{ audience_style: "two\nlines" }],
      [{ audience_style: 7 }],
      [{}, [{ ...types()[0], early_bird: "yes" }]],
      [{}, [{ ...types()[0], commission_percent: -1 }]],
      [{}, [{ ...types()[0], commission_percent: 100.5 }]],
      [{}, [{ ...types()[0], commission_percent: "15" }]],
    ];
    const snapshot = await stored();
    for (const [extra, ticket_types] of bad) {
      await rejects(applySync(db, { clubs: [{ ...club, slug: "never-created" }], events: [event(extra, ticket_types)] }, DEFAULTS), "invalid_request", 400, /^Nothing was changed\./);
    }
    assert.deepEqual(await stored(), snapshot);
    assert.equal((await db.query("SELECT 1 FROM clubs WHERE slug = 'never-created'")).length, 0, "the whole call is rolled back");

    // Taking the early-bird mark off the only early-bird type of an event with early access is refused too.
    await rejects(applySync(db, { events: [fest("birds", "fest", { ticket_types: types().map((t) => ({ ...t, early_bird: false })) })] }, DEFAULTS), "invalid_request", 400, /early access needs at least one ticket type/);
    await rejects(applySync(db, { events: [{ ...fest("birds", "fest"), early_opens_at: undefined, public_sale_at: undefined, ticket_types: [{ id: "early", name: "Early bird", price: 100, capacity: 50, early_bird: false }, types()[1]] }] }, DEFAULTS), "invalid_request", 400, /event 'birds': early access needs/);
    assert.equal((await getEvent(db, "birds", EARLY))!.ticket_types[0].early_bird, true);
  });

  it("accepts the limits", async () => {
    await applySync(db, { events: [event({ ...{ early_opens_at: OPENS, public_sale_at: PUBLIC }, audience_age: "18-18", audience_style: "x".repeat(120) }, [{ ...types()[0], commission_percent: 100 }, { ...types()[1], commission_percent: 0 }])] }, DEFAULTS);
    const now = await stored();
    assert.deepEqual([now.age, now.style?.length, now.types], ["18-18", 120, [["early", true, 100], ["ga", false, 0]]]);
  });
});
