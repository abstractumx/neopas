import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { offeredProviders } from "@backend/integrations/oauth";
import { emailConfigured } from "@backend/integrations/resend";
import { AuthShell, SignupForm } from "@frontend/components/account/AuthForms";
import { m } from "@frontend/messages";
import { safeNext } from "@shared/next";
import { currentUser, one, type Query } from "../_session";

export const metadata: Metadata = { title: m.auth.signUpTitle, robots: { index: false } };

export default async function Signup({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const next = safeNext(one(q, "next"));
  if (await currentUser()) redirect(next === "/" ? "/account" : next);
  return (
    <AuthShell title={m.auth.signUpTitle} intro={m.auth.signUpIntro} error={one(q, "error")}>
      <SignupForm providers={offeredProviders().map((o) => o.provider)} next={next} email={emailConfigured() || process.env.NODE_ENV !== "production"} />
    </AuthShell>
  );
}
