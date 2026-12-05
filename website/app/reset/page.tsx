import type { Metadata } from "next";
import { AuthShell, ForgotForm, TokenForm } from "@frontend/components/account/AuthForms";
import { m } from "@frontend/messages";
import { one, type Query } from "../_session";

// "no-referrer": the one-time token in the URL must not leak to any other site.
export const metadata: Metadata = { title: m.auth.resetTitle, robots: { index: false }, referrer: "no-referrer" };

export default async function Reset({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const token = one(q, "token");
  if (!token) {
    return (
      <AuthShell title={m.auth.forgotTitle} error={one(q, "error")} intro={one(q, "error") ? undefined : m.auth.resetMissing}>
        <ForgotForm />
      </AuthShell>
    );
  }
  return (
    <AuthShell title={m.auth.resetTitle} error={one(q, "error")}>
      <TokenForm action="/api/auth/reset" token={token} label={m.auth.newPassword} button={m.auth.resetButton} fresh />
    </AuthShell>
  );
}
