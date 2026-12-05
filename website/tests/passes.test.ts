// Global passes against an in-memory PGlite database: sync fields, buying, reserving,
// cancelling, door scans, venue fees and the admin summary. Stripe is faked throughout.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { offeredProviders } from "../backend/integrations/oauth";
import { listMyTickets } from "../backend/services/account";
import { createSession, toUser } from "../backend/services/auth";
import { getEvent, getFacets, listEvents } from "../backend/services/events";
import { getMapVenues } from "../backend/services/map";
import { passSummary, settlePassEntries, type TransferDeps } from "../backend/services/pass-entries";
import { cancelPassReservation, reserveWithPass } from "../backend/services/pass-reservations";
import { createPassCheckout, getMyPass, getPassOffer, type PassSessionParams } from "../backend/services/passes";
import { authSecret } from "../backend/access";
import { ENTRY_CODE_SECONDS, issueEntryCode, makeEntryCode } from "../backend/services/pass-entry-code";
import { scanTicket } from "../backend/services/scan";
import { applySync } from "../backend/services/sync";
import { handleStripeEvent } from "../backend/services/tickets";
import { addMonths } from "../shared/time";
import type { UserDTO } from "../shared/types";

// Saturday 16 Jan 2027, 21:00 in Rome.
const NOW = new Date("2027-01-16T20:00:00Z");
const DEFAULTS = { currency: "eur", timezone: "Europe/Rome" };
const CANCEL = { cancelHours: 24 };
const hook = { sendEmail: async () => {}, siteUrl: "https://site.test" };

const std = (capacity = 100, price = 20) => [{ id: "std", name: "Standard", price, capacity }, { id: "vip", name: "VIP", price: 50, capacity: 10 }];
const night = (slug: string, club: string, date: string, pass_seats: number, extra: Record<string, unknown> = {}) => ({
  slug, club, title: slug, date, doors: "23:00", min_age: 18, ticket_types: std(), pass_seats, pass_ticket_type: "std", ...extra,
});
const today = new Date();
const soon = new Date(today.getTime() + 10 * 86_400_000).toISOString().slice(0, 10);

const PLANS = [
  { id: "p3", name: "3-month pass", months: 3, price: 100, events_per_month: 2 },
  { id: "p6", name: "6-month pass", months: 6, price: null, events_per_month: 4 },
  { id: "p12", name: "12-month pass", months: 12, price: 300, events_per_month: 3 },
];
const world = () => ({
  clubs: [
    { slug: "alpha", name: "Alpha", city: "Milano", country: "IT", commission_percent: 10, stripe_account: "acct_ALPHA", pass_accepted: true, pass_fee_percent: 50 },
    { slug: "beta", name: "Beta", city: "Roma", country: "IT", commission_percent: 10, stripe_account: null, pass_accepted: true, pass_fee_percent: 33.3 },
    { slug: "gamma", name: "Gamma", city: "Torino", country: "IT", commission_percent: 10, stripe_account: "acct_GAMMA", pass_accepted: false, pass_fee_percent: 50 },
    { slug: "tokyo", name: "Tokyo", city: "Tokyo", country: "JP", timezone: "Asia/Tokyo", currency: "jpy", commission_percent: 10, stripe_account: "acct_TOKYO", pass_accepted: true, pass_fee_percent: 50 },
    // EUR venue four hours ahead of UTC: for "which day / month is it at the venue".
    { slug: "reunion", name: "Reunion", city: "Saint-Denis", country: "RE", timezone: "Indian/Reunion", commission_percent: 10, stripe_account: "acct_REUNION", pass_accepted: true, pass_fee_percent: 50 },
  ],
  events: [
    night("a-jan1", "alpha", "2027-01-20", 2),
    night("a-jan2", "alpha", "2027-01-25", 5),
    night("a-jan3", "alpha", "2027-01-30", 5),
    night("a-jan4", "alpha", "2027-01-31", 5),
    night("a-feb1", "alpha", "2027-02-05", 5),
    night("a-feb2", "alpha", "2027-02-10", 5),
    night("a-feb3", "alpha", "2027-02-11", 5),
    night("a-edge", "alpha", "2027-04-16", 5),
    night("a-late", "alpha", "2027-04-17", 5),
    night("a-21", "alpha", "2027-01-22", 5, { min_age: 21 }),
    night("a-tight", "alpha", "2027-01-23", 1, { ticket_types: std(1) }),
    night("a-zero", "alpha", "2027-01-24", 0),
    night("a-past", "alpha", "2027-01-10", 5),
    night("a-multi", "alpha", "2027-01-14", 5, { end_date: "2027-01-18" }),
    night("a-race", "alpha", "2027-01-26", 2),
    night("a-soon", "alpha", soon, 5),
    night("b-night", "beta", "2027-01-28", 5, { ticket_types: std(100, 15.55) }),
    night("g-night", "gamma", "2027-01-27", 5),
    night("t-night", "tokyo", "2027-01-27", 5, { ticket_types: std(100, 3000) }),
    night("r-edge", "reunion", "2027-04-17", 5),
    night("r-feb1", "reunion", "2027-02-01", 5, { doors: "00:30" }),
  ],
  passes: { enabled: true, currency: "eur", plans: PLANS.map((p) => ({ ...p })) },
});

let db: Db;
let n = 0;
async function user(over: { verified?: boolean; age?: boolean } = {}): Promise<UserDTO> {
  const id = `usr_p${++n}`;
  await db.query(
    "INSERT INTO users (id, email, name, email_verified_at, age_confirmed_at) VALUES ($1,$2,$3,$4::timestamptz,$5::timestamptz)",
    [id, `${id}@example.com`, `User ${n}`, over.verified === false ? null : NOW.toISOString(), over.age === false ? null : NOW.toISOString()],
  );
  return toUser((await db.query("SELECT * FROM users WHERE id = $1", [id]))[0]);
}
const paid = (userId: string, plan: string, session: string, at: Date = NOW, amount = 10000) => ({
  type: "checkout.session.completed",
  created: Math.floor(at.getTime() / 1000),
  data: { object: { id: session, payment_status: "paid", amount_total: amount, currency: "eur", metadata: { kind: "pass", plan, user_id: userId } } },
});
/** A verified user holding a pass bought at `at`. */
async function holder(plan = "p3", at: Date = NOW): Promise<UserDTO> {
  const u = await user();
  const res = await handleStripeEvent(db, paid(u.id, plan, `cs_test_${u.id}`, at), hook);
  assert.equal(res.status, "pass_created");
  return u;
}
const reserve = (u: UserDTO | null, slug: string, body: unknown = {}, now: Date = NOW) => reserveWithPass(db, u, slug, body, { now });
const counters = async (slug: string) => {
  const e = (await db.query("SELECT pass_reserved FROM events WHERE slug = $1", [slug]))[0];
  const t = (await db.query("SELECT sold FROM ticket_types WHERE event_slug = $1 AND id = 'std'", [slug]))[0];
  return { pass_reserved: e.pass_reserved as number, sold: t.sold as number };
};
async function rejects(p: Promise<unknown>, code: string, status?: number) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.equal(err.code, code, err.message);
    if (status) assert.equal(err.status, status);
    return true;
  });
}
const fakeStripe = () => {
  const calls: PassSessionParams[] = [];
  return { calls, deps: { siteUrl: "https://site.test", now: NOW, createSession: async (p: PassSessionParams) => (calls.push(p), { id: `cs_test_pass_${calls.length}`, url: "https://stripe.test/pass" }) } };
};

before(async () => {
  db = await createMemoryDb();
  await applySync(db, world(), DEFAULTS);
});

describe("sync: pass fields", () => {
  it("stores venue, event and plan fields", async () => {
    const club = (await db.query("SELECT pass_accepted, pass_fee_percent FROM clubs WHERE slug = 'beta'"))[0];
    assert.deepEqual(club, { pass_accepted: true, pass_fee_percent: 33.3 });
    const event = (await db.query("SELECT pass_seats, pass_ticket_type, pass_reserved FROM events WHERE slug = 'a-jan1'"))[0];
    assert.deepEqual(event, { pass_seats: 2, pass_ticket_type: "std", pass_reserved: 0 });
    const plans = await db.query("SELECT id, months, price_cents, events_per_month, listed FROM pass_plans ORDER BY position");
    assert.deepEqual(plans, [
      { id: "p3", months: 3, price_cents: 10000, events_per_month: 2, listed: true },
      { id: "p6", months: 6, price_cents: null, events_per_month: 4, listed: true },
      { id: "p12", months: 12, price_cents: 30000, events_per_month: 3, listed: true },
    ]);
    assert.equal((await applySync(db, { passes: world().passes }, DEFAULTS)).pass_plans, 3);
    assert.equal("pass_plans" in (await applySync(db, { clubs: [], events: [] }, DEFAULTS)), false);
  });

  it("rejects bad values and changes nothing", async () => {
    const fresh = await createMemoryDb();
    const bad = async (mutate: (w: ReturnType<typeof world>) => void, hint: RegExp) => {
      const w = world();
      mutate(w);
      await assert.rejects(applySync(fresh, w, DEFAULTS), (err: unknown) => {
        assert.ok(err instanceof AppError && err.code === "invalid_request", String(err));
        assert.match(err.message, hint);
        return true;
      });
    };
    const club = (w: ReturnType<typeof world>) => w.clubs[0] as Record<string, unknown>;
    const event = (w: ReturnType<typeof world>) => w.events[0] as Record<string, unknown>;
    const passes = (w: ReturnType<typeof world>) => w.passes as Record<string, unknown>;
    await bad((w) => (club(w).pass_fee_percent = 101), /pass_fee_percent/);
    await bad((w) => (club(w).pass_fee_percent = -1), /pass_fee_percent/);
    await bad((w) => (club(w).pass_accepted = "yes"), /pass_accepted/);
    await bad((w) => (event(w).pass_seats = -1), /pass_seats/);
    await bad((w) => (event(w).pass_seats = 1.5), /pass_seats/);
    await bad((w) => (event(w).pass_seats = 101), /must not exceed the capacity of ticket type 'std' \(100\)/);
    await bad((w) => (event(w).pass_ticket_type = "ghost"), /pass_ticket_type/);
    await bad((w) => (event(w).pass_ticket_type = null), /pass_ticket_type' is required/);
    await bad((w) => (passes(w).enabled = "true"), /passes: 'enabled'/);
    await bad((w) => (passes(w).currency = "euro"), /passes: 'currency'/);
    await bad((w) => (passes(w).plans = "none"), /passes: 'plans'/);
    await bad((w) => (w.passes.plans[0].months = 0), /months/);
    await bad((w) => (w.passes.plans[0].events_per_month = 0), /events_per_month/);
    await bad((w) => (w.passes.plans[0].price = -5), /price/);
    await bad((w) => (w.passes.plans[0].price = 9.999), /price/);
    await bad((w) => (w.passes.plans[1].id = "p3"), /duplicated/);
    await bad((w) => ((w as Record<string, unknown>).passes = []), /passes: must be an object/);
    assert.equal((await fresh.query("SELECT 1 FROM clubs")).length, 0);
    assert.equal((await fresh.query("SELECT 1 FROM pass_plans")).length, 0);
    await fresh.close();
  });

  it("keeps stored values when a payload omits them, and never resets the reservation counter", async () => {
    await db.query("UPDATE events SET pass_reserved = 1 WHERE slug = 'a-zero'");
    await applySync(db, {
      clubs: [{ slug: "alpha", name: "Alpha", city: "Milano", country: "IT", commission_percent: 10, stripe_account: "acct_ALPHA" }],
      events: [{ slug: "a-zero", club: "alpha", title: "a-zero", date: "2027-01-24", doors: "23:00", ticket_types: std() }],
    }, DEFAULTS);
    assert.deepEqual((await db.query("SELECT pass_accepted, pass_fee_percent FROM clubs WHERE slug = 'alpha'"))[0], { pass_accepted: true, pass_fee_percent: 50 });
    assert.deepEqual((await db.query("SELECT pass_seats, pass_ticket_type, pass_reserved FROM events WHERE slug = 'a-zero'"))[0], { pass_seats: 0, pass_ticket_type: "std", pass_reserved: 1 });
    assert.equal((await db.query("SELECT enabled FROM pass_config"))[0].enabled, true, "no `passes` key: configuration untouched");
    await db.query("UPDATE events SET pass_reserved = 0 WHERE slug = 'a-zero'");
  });
});

describe("what the public sees", () => {
  const cfg = (enabled: boolean, plans = PLANS) => applySync(db, { passes: { enabled, currency: "eur", plans } }, DEFAULTS);

  it("offers the priced plans and counts what is covered", async () => {
    const offer = await getPassOffer(db, { now: NOW, cancelHours: 24 });
    assert.equal(offer.enabled, true);
    assert.deepEqual(offer.plans.map((p) => [p.id, p.purchasable, p.price?.amount ?? null]), [["p3", true, 10000], ["p6", false, null], ["p12", true, 30000]]);
    assert.equal(offer.coverage.venues, 3, "alpha, beta, reunion: not gamma (not opted in), not tokyo (other currency)");
    assert.equal(offer.cancel_hours, 24);
  });

  it("marks only covered events, in the pass currency, with places left", async () => {
    const e = (await getEvent(db, "a-jan1", NOW))!;
    assert.deepEqual(e.pass, { accepted: true, seats_remaining: 2 });
    assert.equal(e.venue.pass_accepted, true);
    assert.deepEqual((await getEvent(db, "a-tight", NOW))!.pass, { accepted: true, seats_remaining: 1 });
    assert.deepEqual((await getEvent(db, "a-zero", NOW))!.pass, { accepted: false, seats_remaining: 0 });
    assert.deepEqual((await getEvent(db, "g-night", NOW))!.pass, { accepted: false, seats_remaining: 0 });
    const tokyo = (await getEvent(db, "t-night", NOW))!;
    assert.equal(tokyo.pass.accepted, false, "a JPY venue is never pass-accepting while the pass is in EUR");
    assert.equal(tokyo.venue.pass_accepted, false);
    const filtered = await listEvents(db, { pass: true, limit: 100, now: NOW });
    assert.ok(filtered.events.length > 5);
    assert.ok(filtered.events.every((x) => x.pass.accepted));
    assert.equal(filtered.events.some((x) => ["a-zero", "g-night", "t-night"].includes(x.slug)), false);
    assert.equal((await getFacets(db, NOW)).pass, true);
    const map = await getMapVenues(db, NOW);
    assert.deepEqual(map.filter((v) => v.pass_accepted).map((v) => v.slug).sort(), ["alpha", "beta", "reunion"]);
  });

  it("hides every mark and the filter while passes are disabled or unpriced", async () => {
    for (const off of [() => cfg(false), () => cfg(true, PLANS.map((p) => ({ ...p, price: null })))]) {
      await off();
      const offer = await getPassOffer(db, { now: NOW, cancelHours: 24 });
      assert.equal(offer.enabled, false);
      assert.ok(offer.plans.every((p) => !p.purchasable));
      assert.equal(offer.coverage.venues, 0);
      const e = (await getEvent(db, "a-jan1", NOW))!;
      assert.equal(e.pass.accepted, false);
      assert.equal(e.venue.pass_accepted, false);
      assert.equal((await listEvents(db, { pass: true, now: NOW })).events.length, 0);
      assert.equal((await getFacets(db, NOW)).pass, false);
      assert.equal((await getMapVenues(db, NOW)).some((v) => v.pass_accepted), false);
    }
    await cfg(true);
  });
});

describe("buying a pass", () => {
  it("needs an account that may buy", async () => {
    const s = fakeStripe();
    await rejects(createPassCheckout(db, { plan: "p3" }, null, s.deps), "auth_required", 401);
    await rejects(createPassCheckout(db, { plan: "p3" }, await user({ verified: false }), s.deps), "email_not_verified", 403);
    await rejects(createPassCheckout(db, { plan: "p3" }, await user({ age: false }), s.deps), "account_age_unconfirmed", 403);
    assert.equal(s.calls.length, 0);
  });

  it("refuses unknown, unpriced, dropped and disabled plans", async () => {
    const s = fakeStripe();
    const u = await user();
    await rejects(createPassCheckout(db, { plan: "nope" }, u, s.deps), "plan_not_found", 404);
    await rejects(createPassCheckout(db, {}, u, s.deps), "invalid_request", 400);
    await rejects(createPassCheckout(db, { plan: "p6" }, u, s.deps), "pass_not_on_sale", 409);
    await applySync(db, { passes: { enabled: false, currency: "eur", plans: PLANS } }, DEFAULTS);
    await rejects(createPassCheckout(db, { plan: "p3" }, u, s.deps), "pass_not_on_sale", 409);
    // A plan the tools stop sending is kept (sold passes refer to it) but taken off sale.
    await applySync(db, { passes: { enabled: true, currency: "eur", plans: PLANS.slice(0, 2) } }, DEFAULTS);
    await rejects(createPassCheckout(db, { plan: "p12" }, u, s.deps), "plan_not_found", 404);
    assert.equal((await db.query("SELECT listed FROM pass_plans WHERE id = 'p12'"))[0].listed, false);
    await applySync(db, { passes: { enabled: true, currency: "eur", plans: PLANS } }, DEFAULTS);
    assert.equal(s.calls.length, 0);
  });

  it("creates a platform charge (no destination) with the pass metadata", async () => {
    const s = fakeStripe();
    const u = await user();
    const res = await createPassCheckout(db, { plan: "p3" }, u, s.deps);
    assert.equal(res.url, "https://stripe.test/pass");
    const p = s.calls[0] as PassSessionParams & { payment_intent_data: Record<string, unknown> };
    assert.equal(p.mode, "payment");
    assert.deepEqual(p.metadata, { kind: "pass", plan: "p3", user_id: u.id });
    assert.equal(p.line_items[0].price_data.unit_amount, 10000);
    assert.equal(p.line_items[0].price_data.currency, "eur");
    assert.equal(p.line_items[0].quantity, 1);
    assert.equal(p.customer_email, u.email);
    assert.equal("transfer_data" in p.payment_intent_data, false);
    assert.equal("application_fee_amount" in p.payment_intent_data, false);
    assert.equal("subscription_data" in p, false);
    assert.equal(p.success_url, "https://site.test/account?pass=paid");
  });

  it("the webhook creates the pass once: validity, cap and price paid are fixed at that moment", async () => {
    const u = await user();
    const first = await handleStripeEvent(db, paid(u.id, "p3", "cs_test_once", NOW, 9000), hook);
    assert.equal(first.status, "pass_created");
    const replay = await handleStripeEvent(db, paid(u.id, "p3", "cs_test_once", new Date(NOW.getTime() + 60_000), 9000), hook);
    assert.equal(replay.status, "pass_duplicate");
    assert.ok(first.status === "pass_created" && replay.status === "pass_duplicate" && first.pass_id === replay.pass_id);
    const rows = await db.query("SELECT * FROM passes WHERE user_id = $1", [u.id]);
    assert.equal(rows.length, 1);
    assert.equal(new Date(rows[0].valid_from).toISOString(), "2027-01-16T20:00:00.000Z");
    assert.equal(new Date(rows[0].valid_until).toISOString(), "2027-04-16T20:00:00.000Z");
    assert.deepEqual([rows[0].price_cents, rows[0].currency, rows[0].events_per_month, rows[0].months], [9000, "eur", 2, 3], "9000 paid, not the list price");

    // Later plan changes do not touch a sold pass.
    await applySync(db, { passes: { enabled: true, currency: "eur", plans: PLANS.map((p) => (p.id === "p3" ? { ...p, events_per_month: 9, price: 500 } : p)) } }, DEFAULTS);
    const mine = (await getMyPass(db, u.id, { now: NOW, ...CANCEL }))!;
    assert.equal(mine.events_per_month, 2);
    assert.deepEqual(mine.price, { amount: 9000, currency: "eur" });
    assert.deepEqual(mine.usage.map((x) => x.month), ["2027-01", "2027-02", "2027-03", "2027-04"]);
    await applySync(db, { passes: { enabled: true, currency: "eur", plans: PLANS } }, DEFAULTS);

    assert.equal((await handleStripeEvent(db, paid(u.id, "ghost-plan", "cs_test_ghost"), hook)).status, "ignored");
    const unpaid = paid(u.id, "p3", "cs_test_unpaid");
    unpaid.data.object.payment_status = "unpaid";
    assert.equal((await handleStripeEvent(db, unpaid, hook)).status, "ignored");
  });

  it("adds calendar months, clamped to the end of shorter months", () => {
    assert.equal(addMonths(new Date("2027-01-31T10:00:00Z"), 1).toISOString(), "2027-02-28T10:00:00.000Z");
    assert.equal(addMonths(new Date("2027-11-30T10:00:00Z"), 3).toISOString(), "2028-02-29T10:00:00.000Z");
    assert.equal(addMonths(new Date("2027-01-16T20:00:00Z"), 12).toISOString(), "2028-01-16T20:00:00.000Z");
  });

  it("allows one active pass: a second purchase is refused, and one paid anyway is flagged for refund, never stacked", async () => {
    const s = fakeStripe();
    const u = await holder("p3");
    await rejects(createPassCheckout(db, { plan: "p12" }, u, s.deps), "pass_already_active", 409);
    assert.equal(s.calls.length, 0);
    // After it has ended, buying again is fine.
    await createPassCheckout(db, { plan: "p12" }, u, { ...s.deps, now: new Date("2027-04-17T00:00:00Z") });

    // Two checkouts were open at once and both got paid.
    const second = await handleStripeEvent(db, paid(u.id, "p12", "cs_test_second", new Date(NOW.getTime() + 3600_000), 30000), hook);
    assert.equal(second.status, "pass_created");
    const rows = await db.query("SELECT plan_id, needs_refund FROM passes WHERE user_id = $1 ORDER BY created_at", [u.id]);
    assert.deepEqual(rows, [{ plan_id: "p3", needs_refund: false }, { plan_id: "p12", needs_refund: true }]);
    const active = (await getMyPass(db, u.id, { now: new Date(NOW.getTime() + 7200_000), ...CANCEL }))!;
    assert.equal(active.plan.id, "p3");
    assert.equal(active.events_per_month, 2);
    assert.equal(await getMyPass(db, u.id, { now: new Date("2027-06-01T00:00:00Z"), ...CANCEL }), null, "the flagged pass never becomes the active one");
    const summary = await passSummary(db, NOW);
    assert.deepEqual(summary.needs_refund.map((r) => [r.user_id, r.plan, r.stripe_session_id, r.paid.amount]), [[u.id, "p12", "cs_test_second", 30000]]);
  });
});

describe("reserving with a pass", () => {
  it("issues one normal ticket, takes a pass place and a general seat, and fixes the venue fee", async () => {
    const u = await holder();
    const before = await counters("a-jan2");
    const r = await reserve(u, "a-jan2");
    assert.deepEqual([r.event, r.month, r.used_this_month, r.events_per_month], ["a-jan2", "2027-01", 1, 2]);
    assert.match(r.ticket_code, /^[0-9A-Z]{32}$/);
    const after = await counters("a-jan2");
    assert.deepEqual(after, { pass_reserved: before.pass_reserved + 1, sold: before.sold + 1 });
    const order = (await db.query("SELECT o.kind, o.amount_cents, o.quantity, o.user_id FROM orders o JOIN tickets t ON t.order_id = o.id WHERE t.code = $1", [r.ticket_code]))[0];
    assert.deepEqual(order, { kind: "pass", amount_cents: 0, quantity: 1, user_id: u.id });
    assert.deepEqual((await db.query("SELECT fee_cents, currency FROM pass_reservations WHERE id = $1", [r.id]))[0], { fee_cents: 1000, currency: "eur" }, "50% of 20.00");
    const mine = await listMyTickets(db, u.id, { now: NOW });
    assert.deepEqual(mine.map((o) => [o.event.slug, o.tickets[0].code, o.tickets[0].status]), [["a-jan2", r.ticket_code, "valid"]]);
    assert.equal((await getEvent(db, "a-jan2", NOW))!.pass.seats_remaining, 5 - after.pass_reserved);
  });

  it("refuses everyone who may not reserve", async () => {
    await rejects(reserve(null, "a-jan2"), "auth_required", 401);
    await rejects(reserve(await user({ verified: false }), "a-jan2"), "email_not_verified", 403);
    await rejects(reserve(await user({ age: false }), "a-jan2"), "account_age_unconfirmed", 403);
    await rejects(reserve(await user(), "a-jan2"), "no_active_pass", 403);
    const expired = await holder("p3", new Date("2026-09-01T00:00:00Z"));
    await rejects(reserve(expired, "a-jan2"), "no_active_pass", 403);
  });

  it("refuses events the pass does not cover", async () => {
    const u = await holder();
    await rejects(reserve(u, "ghost"), "event_not_found", 404);
    await rejects(reserve(u, "../x"), "event_not_found", 404);
    await rejects(reserve(u, "a-past"), "event_past", 409);
    await rejects(reserve(u, "g-night"), "pass_not_accepted", 409); // venue has not opted in
    await rejects(reserve(u, "a-zero"), "pass_not_accepted", 409); // no pass places on this event
    await rejects(reserve(u, "t-night"), "pass_not_accepted", 409); // venue sells in another currency
    assert.equal((await db.query("SELECT 1 FROM pass_reservations WHERE user_id = $1", [u.id])).length, 0);
  });

  it("refuses when the event is outside the pass validity, by the venue's calendar", async () => {
    const u = await holder("p3"); // valid until 16 Apr 2027 20:00 UTC = 16 Apr in Rome, already 17 Apr on Réunion
    await rejects(reserve(u, "a-late"), "outside_pass_validity", 409);
    await reserve(u, "a-edge");
    await reserve(u, "r-edge");
    await rejects(reserve(u, "a-multi"), "outside_pass_validity", 409); // still running, but it began before the pass did
  });

  it("refuses a second reservation for the same event", async () => {
    const u = await holder();
    await reserve(u, "a-jan3");
    await rejects(reserve(u, "a-jan3"), "already_reserved", 409);
  });

  it("asks for an explicit confirmation above 18", async () => {
    const u = await holder();
    await rejects(reserve(u, "a-21"), "age_not_confirmed", 400);
    await rejects(reserve(u, "a-21", { age_confirmed: "true" }), "age_not_confirmed", 400);
    await reserve(u, "a-21", { age_confirmed: true });
  });

  it("refuses when the pass places are gone, or the ticket type itself is sold out", async () => {
    const [a, b, c] = [await holder(), await holder(), await holder()];
    await reserve(a, "a-jan1");
    await reserve(b, "a-jan1");
    await rejects(reserve(c, "a-jan1"), "pass_seats_taken", 409);
    assert.equal((await getEvent(db, "a-jan1", NOW))!.pass.seats_remaining, 0);

    // One pass place, but the one seat of the type is held by somebody's checkout in progress.
    await db.query("INSERT INTO checkout_holds (id, event_slug, ticket_type_id, quantity, expires_at) VALUES ('hold_t', 'a-tight', 'std', 1, $1::timestamptz)", [new Date(NOW.getTime() + 600_000).toISOString()]);
    assert.equal((await getEvent(db, "a-tight", NOW))!.pass.seats_remaining, 0);
    await rejects(reserve(c, "a-tight"), "pass_seats_taken", 409);
    await db.query("DELETE FROM checkout_holds WHERE id = 'hold_t'");
    await reserve(c, "a-tight");
    assert.deepEqual(await counters("a-tight"), { pass_reserved: 1, sold: 1 });
    await rejects(reserve(a, "a-tight"), "pass_seats_taken", 409);
  });

  it("enforces the cap per calendar month of the event, across the months a pass spans", async () => {
    const u = await holder("p3"); // two events per month, valid 16 Jan to 16 Apr
    await reserve(u, "a-jan2");
    await reserve(u, "a-jan3");
    await rejects(reserve(u, "a-jan4"), "monthly_cap_reached", 409);
    // February is a new bucket, even though the pass is the same.
    await reserve(u, "a-feb1");
    // 1 Feb 00:30 on Réunion is still 31 Jan in UTC and in Rome: it is a February event, by the venue's date.
    const r = await reserve(u, "r-feb1");
    assert.equal(r.month, "2027-02");
    assert.equal(r.used_this_month, 2);
    await rejects(reserve(u, "a-feb2"), "monthly_cap_reached", 409);
    const mine = (await getMyPass(db, u.id, { now: NOW, ...CANCEL }))!;
    assert.deepEqual(mine.usage, [
      { month: "2027-01", used: 2, remaining: 0 },
      { month: "2027-02", used: 2, remaining: 0 },
      { month: "2027-03", used: 0, remaining: 2 },
      { month: "2027-04", used: 0, remaining: 2 },
    ]);
    // A bigger plan has its own cap.
    const big = await holder("p12");
    for (const slug of ["a-jan2", "a-jan3", "a-jan4"]) await reserve(big, slug);
    await rejects(reserve(big, "a-21", { age_confirmed: true }), "monthly_cap_reached", 409);
  });

  it("never oversells pass places or the cap when reservations arrive together", async () => {
    // Six holders, two places.
    const people = await Promise.all(Array.from({ length: 6 }, () => holder()));
    const before = await counters("a-race");
    const results = await Promise.allSettled(people.map((p) => reserve(p, "a-race")));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
    for (const r of results) if (r.status === "rejected") assert.equal((r.reason as AppError).code, "pass_seats_taken");
    assert.deepEqual(await counters("a-race"), { pass_reserved: 2, sold: before.sold + 2 });
    assert.equal((await db.query("SELECT 1 FROM tickets WHERE event_slug = 'a-race'")).length, 2);

    // One holder, cap of two, four events of the same month at once.
    const u = await holder();
    const mine = await Promise.allSettled(["a-jan2", "a-jan3", "a-jan4", "b-night"].map((slug) => reserve(u, slug)));
    assert.equal(mine.filter((r) => r.status === "fulfilled").length, 2);
    for (const r of mine) if (r.status === "rejected") assert.equal((r.reason as AppError).code, "monthly_cap_reached");
    assert.equal((await db.query("SELECT 1 FROM pass_reservations WHERE user_id = $1 AND cancelled_at IS NULL", [u.id])).length, 2);

    // The same holder double-clicking one event.
    const d = await holder();
    const twice = await Promise.allSettled([reserve(d, "a-feb3"), reserve(d, "a-feb3")]);
    assert.equal(twice.filter((r) => r.status === "fulfilled").length, 1);
    assert.deepEqual((await counters("a-feb3")).pass_reserved, 1);
  });
});

describe("cancelling a reservation", () => {
  it("before the cutoff frees the place, the seat and the month's slot", async () => {
    const u = await holder();
    await reserve(u, "a-feb1");
    const r = await reserve(u, "a-feb2");
    await rejects(reserve(u, "a-feb3"), "monthly_cap_reached");
    const before = await counters("a-feb2");
    const view = (await getMyPass(db, u.id, { now: NOW, ...CANCEL }))!.reservations.find((x) => x.event.slug === "a-feb2")!;
    assert.equal(view.cancellable, true);
    assert.equal(view.cancel_until, "2027-02-09T22:00:00.000Z", "24 hours before doors at 23:00 in Rome");

    await cancelPassReservation(db, u, "a-feb2", { now: NOW, ...CANCEL });
    assert.deepEqual(await counters("a-feb2"), { pass_reserved: before.pass_reserved - 1, sold: before.sold - 1 });
    assert.equal((await db.query("SELECT 1 FROM tickets WHERE code = $1", [r.ticket_code])).length, 0, "the ticket can no longer be scanned");
    assert.equal((await scanTicket(db, r.ticket_code, "a-feb2", NOW)).result, "unknown");
    assert.equal((await listMyTickets(db, u.id, { now: NOW })).some((o) => o.event.slug === "a-feb2"), false);
    assert.ok((await db.query("SELECT cancelled_at FROM pass_reservations WHERE id = $1", [r.id]))[0].cancelled_at);
    await reserve(u, "a-feb3"); // the slot is back
    await reserve(await holder(), "a-feb2"); // and so is the place
    await rejects(cancelPassReservation(db, u, "a-feb2", { now: NOW, ...CANCEL }), "reservation_not_found", 404);
  });

  it("after the cutoff is refused and still counts (no-shows count)", async () => {
    const u = await holder();
    await reserve(u, "a-jan2"); // 25 Jan, doors 23:00 Rome = 22:00 UTC
    const justBefore = new Date("2027-01-24T21:59:00Z");
    const justAfter = new Date("2027-01-24T22:01:00Z");
    await rejects(cancelPassReservation(db, u, "a-jan2", { now: justAfter, ...CANCEL }), "cancel_too_late", 409);
    const view = (await getMyPass(db, u.id, { now: justAfter, ...CANCEL }))!;
    assert.equal(view.reservations[0].cancellable, false);
    assert.equal(view.usage[0].used, 1);
    // A shorter cutoff (PASS_CANCEL_HOURS) moves the line.
    await rejects(cancelPassReservation(db, u, "a-jan2", { now: new Date("2027-01-25T21:30:00Z"), cancelHours: 1 }), "cancel_too_late");
    await cancelPassReservation(db, u, "a-jan2", { now: justBefore, ...CANCEL });
  });

  it("is refused once the ticket was used, and for anyone but the holder", async () => {
    const [u, other] = [await holder(), await holder()];
    const r = await reserve(u, "a-jan3");
    await rejects(cancelPassReservation(db, other, "a-jan3", { now: NOW, ...CANCEL }), "reservation_not_found", 404);
    await rejects(cancelPassReservation(db, null, "a-jan3", { now: NOW, ...CANCEL }), "auth_required", 401);
    assert.equal((await scanTicket(db, live(r.ticket_code), "a-jan3", NOW)).result, "valid");
    await rejects(cancelPassReservation(db, u, "a-jan3", { now: NOW, ...CANCEL }), "already_used", 409);
    assert.equal((await db.query("SELECT cancelled_at FROM pass_reservations WHERE id = $1", [r.id]))[0].cancelled_at, null);
  });
});

/** What the holder's screen shows at the door: the signed, short-lived form of a pass ticket's code. */
const live = (ticketCode: string, at: Date = NOW) => makeEntryCode(ticketCode, at, authSecret()!).code;

describe("live entry code", () => {
  it("a pass entry is accepted only through its live code, for under a minute, once", async () => {
    await applySync(db, world(), DEFAULTS);
    const u = await holder();
    const r = await reserve(u, "a-jan2");
    const day = (await db.query("SELECT date FROM events WHERE slug = 'a-jan2'"))[0].date as string;
    const door = new Date(`${day}T21:00:00Z`);

    // The bare code (typed, or from a picture of an old screen) is refused and uses nothing up.
    assert.deepEqual(await scanTicket(db, r.ticket_code, "a-jan2", door), { result: "live_code_required" });
    const issued = await issueEntryCode(db, u, "a-jan2", { now: door });
    assert.equal(issued.valid_seconds, ENTRY_CODE_SECONDS);
    assert.ok(issued.code.startsWith("P1.") && issued.qr_svg.startsWith("<svg"));

    // A screenshot shown a minute later, and a code with a changed signature or expiry.
    const late = new Date(door.getTime() + (ENTRY_CODE_SECONDS + 1) * 1000);
    assert.deepEqual(await scanTicket(db, issued.code, "a-jan2", late), { result: "expired_code" });
    const [p, t, exp, sig] = issued.code.split(".");
    assert.deepEqual(await scanTicket(db, [p, t, Number(exp) + 3600, sig].join("."), "a-jan2", late), { result: "unknown" });
    assert.deepEqual(await scanTicket(db, [p, t, exp, sig.replace(/.$/, sig.endsWith("0") ? "1" : "0")].join("."), "a-jan2", door), { result: "unknown" });
    assert.equal((await db.query("SELECT used_at FROM tickets WHERE code = $1", [r.ticket_code]))[0].used_at, null);

    // Issued only to the holder, only on the day of the event.
    await rejects(issueEntryCode(db, u, "a-jan2", { now: new Date(door.getTime() - 2 * 86400_000) }), "entry_not_open", 409);
    await rejects(issueEntryCode(db, u, "a-jan2", { now: new Date(door.getTime() + 3 * 86400_000) }), "event_past", 409);
    await rejects(issueEntryCode(db, await holder(), "a-jan2", { now: door }), "reservation_not_found", 404);
    await rejects(issueEntryCode(db, null, "a-jan2", { now: door }), "auth_required", 401);

    const ok = await scanTicket(db, issued.code, "a-jan2", new Date(door.getTime() + 20_000));
    assert.deepEqual([ok.result, ok.result === "valid" && ok.pass], ["valid", true]);
    assert.equal((await scanTicket(db, issued.code, "a-jan2", new Date(door.getTime() + 25_000))).result, "already_used");
    await rejects(issueEntryCode(db, u, "a-jan2", { now: door }), "entry_used", 409);
  });

  it("\"my tickets\" marks a pass entry and gives it no fixed QR", async () => {
    const u = await holder();
    await reserve(u, "a-jan4");
    const [order] = await listMyTickets(db, u.id, { withQr: true, now: NOW });
    assert.equal(order.tickets[0].pass_entry, true);
    assert.equal("qr_svg" in order.tickets[0], false);
  });

  it("a live code cannot be wrapped around a bought ticket", async () => {
    const code = (await db.query("SELECT code FROM tickets WHERE pass_reservation_id IS NULL LIMIT 1"))[0]?.code;
    if (code) assert.deepEqual(await scanTicket(db, live(code), "a-jan2", NOW), { result: "unknown" });
  });
});

describe("door scan and venue fees", () => {
  let entryAlpha = "";
  let entryBeta = "";

  it("a scanned pass ticket creates exactly one entry with the fee fixed at reservation", async () => {
    const u = await holder();
    const r = await reserve(u, "b-night"); // 15.55 at 33.3% = 5.178 -> 518
    // The venue's price and percentage change afterwards; what is owed for this reservation does not.
    const w = world();
    Object.assign(w.clubs[1], { pass_fee_percent: 90 });
    Object.assign(w.events.find((e) => e.slug === "b-night")!, { ticket_types: std(100, 99) });
    await applySync(db, w, DEFAULTS);

    assert.equal((await db.query("SELECT 1 FROM pass_entries WHERE ticket_code = $1", [r.ticket_code])).length, 0, "nothing is owed before the door");
    const at = new Date("2027-01-28T22:30:00Z");
    const first = await scanTicket(db, live(r.ticket_code, at), "b-night", at);
    assert.deepEqual([first.result, first.result === "valid" && first.pass], ["valid", true]);
    assert.equal((await scanTicket(db, live(r.ticket_code, at), "b-night", at)).result, "already_used");
    assert.equal((await scanTicket(db, live(r.ticket_code, at), "a-jan2", at)).result, "wrong_event");
    const both = await Promise.all([scanTicket(db, live(r.ticket_code, at), "b-night", at), scanTicket(db, live(r.ticket_code, at), "b-night", at)]);
    assert.ok(both.every((x) => x.result === "already_used"));
    const rows = await db.query("SELECT * FROM pass_entries WHERE ticket_code = $1", [r.ticket_code]);
    assert.equal(rows.length, 1);
    assert.deepEqual(
      [rows[0].fee_cents, rows[0].currency, rows[0].club_slug, rows[0].event_slug, rows[0].reservation_id, rows[0].transferred_at, new Date(rows[0].scanned_at).toISOString()],
      [518, "eur", "beta", "b-night", r.id, null, at.toISOString()],
    );
    entryBeta = rows[0].id;
    await applySync(db, world(), DEFAULTS);

    const r2 = await reserve(await holder(), "a-jan4");
    await scanTicket(db, live(r2.ticket_code, at), "a-jan4", at);
    entryAlpha = (await db.query("SELECT id, fee_cents FROM pass_entries WHERE ticket_code = $1", [r2.ticket_code]))[0].id;
  });

  it("paid tickets and no-shows create no entry", async () => {
    const before = (await db.query("SELECT COUNT(*)::int AS n FROM pass_entries"))[0].n;
    const order = await handleStripeEvent(db, {
      type: "checkout.session.completed",
      data: { object: { id: "cs_test_paid_ticket", payment_status: "paid", amount_total: 2000, currency: "eur", customer_details: { email: "x@example.com" }, metadata: { event: "a-jan2", ticket_type: "std", quantity: "1", club: "alpha" } } },
    }, hook);
    assert.ok(order.status === "created");
    if (order.status !== "created") return;
    const scan = await scanTicket(db, order.tickets[0], "a-jan2", NOW);
    assert.deepEqual([scan.result, scan.result === "valid" && "pass" in scan], ["valid", false]);
    await reserve(await holder(), "a-feb1"); // reserved, never scanned
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM pass_entries"))[0].n, before);
  });

  it("settlePassEntries pays each entry once, keyed by the entry id", async () => {
    const calls: Parameters<TransferDeps["createTransfer"]>[0][] = [];
    let down = true;
    const deps: TransferDeps = {
      createTransfer: async (p) => {
        calls.push(p);
        if (down) throw new Error("provider down");
        return { id: `tr_${p.idempotencyKey}` };
      },
    };
    // Entries left over from earlier tests in this file are settled along the way: look only at ours.
    const failed = await settlePassEntries(db, deps, { venue: "alpha", now: NOW });
    assert.ok(failed.failed.some((f) => f.entry === entryAlpha && f.error === "provider down"));
    assert.equal(failed.transferred.length, 0);
    assert.equal((await db.query("SELECT transferred_at FROM pass_entries WHERE id = $1", [entryAlpha]))[0].transferred_at, null, "a failed transfer leaves the entry owed");

    down = false;
    calls.length = 0;
    const ok = await settlePassEntries(db, deps, { now: NOW });
    const mine = calls.find((c) => c.idempotencyKey === entryAlpha)!;
    assert.deepEqual([mine.amount, mine.currency, mine.destination, mine.metadata.entry], [1000, "eur", "acct_ALPHA", entryAlpha]);
    assert.ok(ok.transferred.some((t) => t.entry === entryAlpha && t.transfer === `tr_${entryAlpha}`));
    assert.ok(ok.skipped.some((s) => s.entry === entryBeta && /no connected account/.test(s.reason)), "beta has no Stripe account yet");
    assert.equal(calls.some((c) => c.idempotencyKey === entryBeta), false);
    const row = (await db.query("SELECT transferred_at, transfer_id FROM pass_entries WHERE id = $1", [entryAlpha]))[0];
    assert.ok(row.transferred_at);
    assert.equal(row.transfer_id, `tr_${entryAlpha}`);
    assert.equal(new Set(calls.map((c) => c.idempotencyKey)).size, calls.length, "one call per entry");

    calls.length = 0;
    const again = await settlePassEntries(db, deps, { now: NOW });
    assert.equal(calls.length, 0, "a second run transfers nothing");
    assert.equal(again.transferred.length, 0);
    assert.ok(again.skipped.some((s) => s.entry === entryBeta), "still owed, still reported");
  });
});

describe("admin summary", () => {
  it("needs the admin token", async () => {
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(db);
    const { GET } = await import("../app/api/admin/passes/summary/route");
    const saved = process.env.ADMIN_TOKEN;
    process.env.ADMIN_TOKEN = "admin-secret-token";
    try {
      const call = (headers: Record<string, string> = {}) => GET(new Request("https://site.test/api/admin/passes/summary", { headers }), undefined as never);
      assert.equal((await call()).status, 401);
      assert.equal((await call({ authorization: "Bearer wrong" })).status, 401);
      const ok = await call({ authorization: "Bearer admin-secret-token" });
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get("cache-control"), "no-store");
      const body = await ok.json();
      assert.ok(Array.isArray(body.plans) && Array.isArray(body.venues) && Array.isArray(body.needs_refund));
    } finally {
      if (saved === undefined) delete process.env.ADMIN_TOKEN; else process.env.ADMIN_TOKEN = saved;
    }
  });

  it("adds up passes, revenue, reservations, entries and fees", async () => {
    const fresh = await createMemoryDb();
    const saved = db;
    db = fresh;
    try {
      await applySync(db, world(), DEFAULTS);
      const [a, b, c] = [await holder("p3"), await holder("p3"), await holder("p12")];
      await handleStripeEvent(db, paid((await user()).id, "p3", "cs_test_old", new Date("2026-06-01T00:00:00Z")), hook); // expired by now
      const ra = await reserve(a, "a-jan2");
      const rb = await reserve(b, "a-jan2");
      await reserve(c, "a-jan3");
      const rc = await reserve(c, "b-night");
      await reserve(a, "b-night");
      await cancelPassReservation(db, a, "b-night", { now: NOW, ...CANCEL });
      for (const [code, slug] of [[ra.ticket_code, "a-jan2"], [rb.ticket_code, "a-jan2"], [rc.ticket_code, "b-night"]]) await scanTicket(db, live(code), slug, NOW);
      await settlePassEntries(db, { createTransfer: async (p) => ({ id: `tr_${p.idempotencyKey}` }) }, { venue: "alpha", limit: 1, now: NOW });

      const s = await passSummary(db, NOW);
      assert.equal(s.enabled, true);
      assert.deepEqual(s.plans, [
        { plan: "p12", name: "12-month pass", currency: "eur", sold: 1, active: 1, revenue: { amount: 10000, currency: "eur" } },
        { plan: "p3", name: "3-month pass", currency: "eur", sold: 3, active: 2, revenue: { amount: 30000, currency: "eur" } },
      ]);
      assert.deepEqual(s.needs_refund, []);
      const alpha = s.venues.find((v) => v.venue === "alpha")!;
      assert.deepEqual(
        [alpha.reservations, alpha.cancelled, alpha.entries, alpha.fees_owed, alpha.fees_unsettled, alpha.pass_fee_percent],
        [3, 0, 2, { amount: 2000, currency: "eur" }, { amount: 1000, currency: "eur" }, 50],
      );
      assert.deepEqual(alpha.events.find((e) => e.event === "a-jan2"), {
        event: "a-jan2", title: "a-jan2", date: "2027-01-25", pass_seats: 5, reservations: 2, cancelled: 0, entries: 2, fees_owed: { amount: 2000, currency: "eur" },
      });
      assert.equal(alpha.events.find((e) => e.event === "a-jan3")!.entries, 0, "reserved, not scanned: nothing owed");
      const beta = s.venues.find((v) => v.venue === "beta")!;
      assert.deepEqual([beta.reservations, beta.cancelled, beta.entries, beta.fees_owed.amount, beta.fees_unsettled.amount], [1, 1, 1, 518, 518]);
      assert.equal(s.venues.some((v) => v.venue === "gamma"), false);
    } finally {
      db = saved;
      await fresh.close();
    }
  });
});

describe("my pass", () => {
  it("is only ever the caller's own", async () => {
    const [a, b] = [await holder("p3"), await holder("p12")];
    const stranger = await user();
    await reserve(a, "a-feb1");
    const mineA = (await getMyPass(db, a.id, { now: NOW, ...CANCEL }))!;
    const mineB = (await getMyPass(db, b.id, { now: NOW, ...CANCEL }))!;
    assert.deepEqual([mineA.plan.id, mineA.reservations.length], ["p3", 1]);
    assert.deepEqual([mineB.plan.id, mineB.reservations.length, mineB.usage.length], ["p12", 0, 13]);
    assert.notEqual(mineA.id, mineB.id);
    assert.equal(await getMyPass(db, stranger.id, { now: NOW, ...CANCEL }), null);
    assert.equal((await listMyTickets(db, b.id, { now: NOW })).length, 0);
  });

  it("works over the API with a bearer session, and not without one", async () => {
    (globalThis as unknown as { __siteDb: Promise<Db> }).__siteDb = Promise.resolve(db);
    const passRoute = await import("../app/api/v1/me/pass/route");
    const offerRoute = await import("../app/api/v1/passes/route");
    const checkoutRoute = await import("../app/api/v1/passes/checkout/route");
    const reservation = await import("../app/api/v1/events/[slug]/pass-reservation/route");
    const ctx = (slug: string) => ({ params: Promise.resolve({ slug }) });
    const url = "https://site.test/api/v1";

    const a = await holder("p3", new Date()); // these routes use the real clock
    const b = await user();
    const auth = async (u: UserDTO) => ({ authorization: `Bearer ${(await createSession(db, u.id, "bearer")).token}` });
    const [ha, hb] = [await auth(a), await auth(b)];

    const offer = await (await offerRoute.GET(new Request(`${url}/passes`), undefined as never)).json();
    assert.equal(offer.data.enabled, true);
    assert.equal(offer.data.plans.length, 3);

    assert.equal((await passRoute.GET(new Request(`${url}/me/pass`), undefined as never)).status, 401);
    assert.equal((await (await passRoute.GET(new Request(`${url}/me/pass`, { headers: hb }), undefined as never)).json()).data, null);
    assert.equal((await (await passRoute.GET(new Request(`${url}/me/pass`, { headers: ha }), undefined as never)).json()).data.plan.id, "p3");

    const anon = await checkoutRoute.POST(new Request(`${url}/passes/checkout`, { method: "POST", body: JSON.stringify({ plan: "p3" }) }), undefined as never);
    assert.deepEqual([anon.status, (await anon.json()).error.code], [401, "auth_required"]);
    const dup = await checkoutRoute.POST(new Request(`${url}/passes/checkout`, { method: "POST", headers: ha, body: JSON.stringify({ plan: "p3" }) }), undefined as never);
    assert.deepEqual([dup.status, (await dup.json()).error.code], [409, "pass_already_active"]);

    const post = (headers: Record<string, string>) => reservation.POST(new Request(`${url}/events/a-soon/pass-reservation`, { method: "POST", headers }), ctx("a-soon"));
    const del = (headers: Record<string, string>) => reservation.DELETE(new Request(`${url}/events/a-soon/pass-reservation`, { method: "DELETE", headers }), ctx("a-soon"));
    assert.equal((await post({})).status, 401);
    const noPass = await post(hb);
    assert.deepEqual([noPass.status, (await noPass.json()).error.code], [403, "no_active_pass"]);
    const made = await post(ha);
    assert.equal(made.status, 201);
    assert.equal((await made.json()).data.event, "a-soon");
    assert.equal((await post(ha)).status, 409);
    assert.equal((await del(hb)).status, 404, "another user cannot cancel it");
    const cancelled = await del(ha);
    assert.deepEqual([cancelled.status, (await cancelled.json()).data.status], [200, "cancelled"]);
    assert.equal((await del(ha)).status, 404);

    // A browser cookie session from another origin is refused before anything happens.
    const cookie = `session=${(await createSession(db, a.id, "cookie")).token}`;
    const foreign = await post({ cookie, origin: "https://evil.test" });
    assert.deepEqual([foreign.status, (await foreign.json()).error.code], [403, "cross_site_request"]);
  });
});

describe("sign-in buttons", () => {
  it("production offers only connected providers; elsewhere both always show", () => {
    assert.deepEqual(offeredProviders({ production: true, configured: [] }), []);
    assert.deepEqual(offeredProviders({ production: true, configured: ["apple"] }), [{ provider: "apple", connected: true }]);
    assert.deepEqual(offeredProviders({ production: false, configured: [] }), [{ provider: "google", connected: false }, { provider: "apple", connected: false }]);
    assert.deepEqual(offeredProviders({ production: false, configured: ["google"] }), [{ provider: "google", connected: true }, { provider: "apple", connected: false }]);
  });

  it("an unconnected provider leads to an explanation outside production and nowhere in production", async () => {
    const { GET } = await import("../app/api/auth/oauth/[provider]/route");
    const env = process.env as Record<string, string | undefined>;
    const saved = { node: env.NODE_ENV, id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET };
    delete env.GOOGLE_CLIENT_ID;
    delete env.GOOGLE_CLIENT_SECRET;
    const start = async (provider: string) => (await GET(new Request(`https://site.test/api/auth/oauth/${provider}`), { params: Promise.resolve({ provider }) })).headers.get("location");
    try {
      env.NODE_ENV = "development";
      assert.equal(await start("google"), "/login/unavailable?provider=google");
      assert.equal(await start("apple"), "/login/unavailable?provider=apple");
      assert.equal(await start("facebook"), "/login?error=provider_unavailable");
      env.NODE_ENV = "production";
      assert.equal(await start("google"), "/login?error=provider_unavailable");
    } finally {
      env.NODE_ENV = saved.node;
      if (saved.id !== undefined) env.GOOGLE_CLIENT_ID = saved.id;
      if (saved.secret !== undefined) env.GOOGLE_CLIENT_SECRET = saved.secret;
    }
  });
});
