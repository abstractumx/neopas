import type { Metadata } from "next";
import { getDb } from "@backend/db";
import { passCancelHours } from "@backend/env";
import { catalogueChoices } from "@backend/services/events";
import { getMyPass } from "@backend/services/passes";
import { AccountSections } from "@frontend/components/account/Account";
import { PassSection } from "@frontend/components/passes/Passes";
import { AuthShell } from "@frontend/components/account/AuthForms";
import { m } from "@frontend/messages";
import { one, requirePageUser, type Query } from "../_session";

export const metadata: Metadata = { title: m.account.title, robots: { index: false } };

export default async function Account({ searchParams }: { searchParams: Promise<Query> }) {
  const user = await requirePageUser("/account");
  const q = await searchParams;
  const saved = one(q, "saved");
  const db = await getDb();
  const [pass, choices] = await Promise.all([getMyPass(db, user.id, { cancelHours: passCancelHours() }), catalogueChoices(db)]);
  // Back from Stripe before the webhook has recorded the pass: say so and reload shortly.
  const passPending = one(q, "pass") === "paid" && !pass;
  const notice = one(q, "verified")
    ? m.account.verified
    : saved === "password"
      ? m.account.passwordSaved
      : saved === "reservation"
        ? m.passes.reservationCancelled
        : saved
          ? m.account.saved
          : undefined;
  return (
    <AuthShell title={m.account.title} intro={user.name} error={one(q, "error")} notice={notice}>
      {passPending ? <meta httpEquiv="refresh" content="4" /> : null}
      <PassSection pass={pass} pending={passPending} month={new Date().toISOString().slice(0, 7)} />
      <AccountSections user={user} choices={choices} />
    </AuthShell>
  );
}
