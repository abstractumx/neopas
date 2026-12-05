// Deleting an account from the app, with Apple's tokens revoked for Sign in with Apple accounts.
// In-memory PGlite; Apple and the CRM are faked.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createMemoryDb, type Db } from "../backend/db";
import { AppError } from "../backend/errors";
import { appleRevocationConfigured, revokeAppleAuthorization } from "../backend/integrations/apple-revoke";
import { deleteFromApp } from "../backend/services/account";
import { signInWithIdentity, type AuthDeps } from "../backend/services/auth";
import type { UserDTO } from "../shared/types";

const NOW = new Date("2027-01-16T20:00:00Z");
let db: Db;
let n = 0;
const optOuts: string[] = [];
const auth: AuthDeps = { siteUrl: "https://site.test", crm: { upsertOptIn: async () => {}, setOptOut: async () => {} }, now: NOW } as AuthDeps;

async function appleUser(): Promise<{ user: UserDTO; subject: string }> {
  const subject = `apple-del-${++n}`;
  const session = await signInWithIdentity(db, { provider: "apple", subject, email: `${subject}@privaterelay.appleid.com`, emailVerified: true, name: "Del" }, auth, "bearer");
  return { user: session.user, subject };
}
async function googleUser(): Promise<UserDTO> {
  const subject = `google-del-${++n}`;
  return (await signInWithIdentity(db, { provider: "google", subject, email: `${subject}@example.com`, emailVerified: true, name: "G" }, auth, "bearer")).user;
}
const exists = async (id: string) => (await db.query("SELECT 1 FROM users WHERE id = $1", [id])).length === 1;
function deps(revoke?: (code: string, subject: string) => Promise<boolean>) {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    deps: {
      now: NOW,
      crm: { setOptOut: async (email: string) => void optOuts.push(email) },
      revokeApple: revoke && (async (code: string, subject: string) => (calls.push([code, subject]), revoke(code, subject))),
    },
  };
}
async function rejects(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof AppError, `expected AppError, got ${err}`);
    assert.equal(err.code, code, err.message);
    return true;
  });
}

before(async () => {
  db = await createMemoryDb();
});

describe("deleting an account from the app", () => {
  it("needs an explicit confirmation, and revokes nothing without it", async () => {
    const { user } = await appleUser();
    const d = deps(async () => true);
    await rejects(deleteFromApp(db, user, { apple_authorization_code: "c1" }, d.deps), "confirmation_required");
    await rejects(deleteFromApp(db, user, "yes", d.deps), "invalid_request");
    await rejects(deleteFromApp(db, user, { confirm: true, apple_authorization_code: 42 }, d.deps), "invalid_request");
    assert.deepEqual(d.calls, []);
    assert.ok(await exists(user.id), "the account is still there");
  });

  it("revokes Apple's tokens for the linked Apple account, then deletes and opts out", async () => {
    const { user, subject } = await appleUser();
    const d = deps(async () => true);
    assert.deepEqual(await deleteFromApp(db, user, { confirm: true, apple_authorization_code: "fresh-code" }, d.deps), { status: "deleted", apple_revoked: true });
    assert.deepEqual(d.calls, [["fresh-code", subject]]);
    assert.equal(await exists(user.id), false);
    assert.ok(optOuts.includes(user.email));
  });

  it("still deletes when Apple refuses, and says the revocation did not happen", async () => {
    const { user } = await appleUser();
    const d = deps(async () => { throw new Error("Apple down"); });
    assert.deepEqual(await deleteFromApp(db, user, { confirm: true, apple_authorization_code: "c" }, d.deps), { status: "deleted", apple_revoked: false });
    assert.equal(await exists(user.id), false);
  });

  it("does not try Apple for an account that is not linked to Apple, or without a code", async () => {
    const google = await googleUser();
    const d = deps(async () => true);
    assert.deepEqual(await deleteFromApp(db, google, { confirm: true, apple_authorization_code: "c" }, d.deps), { status: "deleted", apple_revoked: false });
    const { user } = await appleUser();
    assert.deepEqual(await deleteFromApp(db, user, { confirm: true }, d.deps), { status: "deleted", apple_revoked: false });
    assert.deepEqual(d.calls, []);
  });

  it("revokes nothing when the Apple key is not configured", async () => {
    assert.equal(appleRevocationConfigured(), false, "tests run without Apple keys");
    assert.equal(await revokeAppleAuthorization("code", "subject"), false);
  });
});
