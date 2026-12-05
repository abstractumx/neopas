// What the buyer is told when Stripe refuses to start a payment. In-memory PGlite; Stripe is faked.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { toUser } from "../backend/services/auth";
import { createApplePayOrder, createCheckout, type ApplePayDeps } from "../backend/services/checkout";
import { applySync } from "../backend/services/sync";
import type { UserDTO } from "../shared/types";

const NOW = new Date("2027-01-16T20:00:00Z");
const ORDER = { event: "night", ticket_type: "std", quantity: 1 };
let db: Db;
let buyer: UserDTO;

/** Stripe's answer when the destination account of a destination charge does not exist. */
const missingVenue = Object.assign(new Error("No such destination: 'acct_SEEDDEMO000001'"), {
  type: "StripeInvalidRequestError", code: "resource_missing", param: "payment_intent_data[transfer_data][destination]",
});
const otherFailure = Object.assign(new Error("Stripe is down"), { type: "StripeAPIError" });

async function refuses(p: Promise<unknown>, code: string, status: number) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.deepEqual([err.code, err.status], [code, status], err.message);
    return true;
  });
}
const holds = async () => (await db.query("SELECT COUNT(*)::int AS n FROM checkout_holds"))[0].n as number;

before(async () => {
  db = await createMemoryDb();
  await applySync(db, {
    clubs: [{ slug: "club", name: "Club", city: "Milano", country: "IT", commission_percent: 10, stripe_account: "acct_SEEDDEMO000001" }],
    events: [{ slug: "night", club: "club", title: "Night", date: "2027-02-20", doors: "23:00", min_age: 18, ticket_types: [{ id: "std", name: "Standard", price: 10, capacity: 500 }] }],
  }, { currency: "eur", timezone: "Europe/Rome" });
  await db.query("INSERT INTO users (id, email, name, email_verified_at, age_confirmed_at) VALUES ('usr_buyer', 'b@example.com', 'B', $1::timestamptz, $1::timestamptz)", [NOW.toISOString()]);
  buyer = toUser((await db.query("SELECT * FROM users WHERE id = 'usr_buyer'"))[0]);
});

describe("Stripe refusing to start a payment", () => {
  it("a venue whose payout account Stripe cannot find is 'not on sale yet', not 'try again', and frees the seats", async () => {
    const card = { siteUrl: "https://site.test", now: NOW, createSession: async () => { throw missingVenue; } };
    await refuses(createCheckout(db, ORDER, buyer, card), "venue_not_payable", 409);
    const applePay: ApplePayDeps = {
      now: NOW, createIntent: async () => { throw missingVenue; },
      config: { publishableKey: "pk_test_x", merchantId: "merchant.test", country: "IT" },
    };
    await refuses(createApplePayOrder(db, ORDER, buyer, applePay), "venue_not_payable", 409);
    assert.equal(await holds(), 0);
  });

  it("any other Stripe failure still says the provider refused, and frees the seats", async () => {
    const card = { siteUrl: "https://site.test", now: NOW, createSession: async () => { throw otherFailure; } };
    await refuses(createCheckout(db, ORDER, buyer, card), "payment_provider_error", 502);
    assert.equal(await holds(), 0);
  });
});
