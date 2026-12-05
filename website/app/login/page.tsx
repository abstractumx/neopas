import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { offeredProviders } from "@backend/integrations/oauth";
import { AuthShell, LoginForm } from "@frontend/components/account/AuthForms";
import { m } from "@frontend/messages";
import { safeNext } from "@shared/next";
import { currentUser, one, type Query } from "../_session";

export const metadata: Metadata = { title: m.auth.signInTitle, robots: { index: false } };

export default async function Login({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const next = safeNext(one(q, "next"));
  if (await currentUser()) redirect(next === "/" ? "/account" : next);
  const notice = one(q, "reset") ? m.auth.resetDone : one(q, "signed_out") ? m.auth.signedOut : one(q, "deleted") ? m.auth.deleted : undefined;
  return (
    <AuthShell title={m.auth.signInTitle} error={one(q, "error")} notice={notice}>
      <LoginForm providers={offeredProviders().map((o) => o.provider)} next={next} />
    </AuthShell>
  );
}
