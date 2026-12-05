import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { devEmailCode } from "@backend/integrations/resend";
import { AuthShell, CodeForm, TokenForm } from "@frontend/components/account/AuthForms";
import { fmt, m } from "@frontend/messages";
import { currentUser, one, pendingSignup, type Query } from "../_session";

export const metadata: Metadata = { title: m.auth.verifyTitle, robots: { index: false }, referrer: "no-referrer" };

export default async function Verify({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const error = one(q, "error");
  // From the link in the e-mail (any device): the link plus the password chosen at sign-up.
  const token = one(q, "token");
  if (token) {
    return (
      <AuthShell title={m.auth.verifyTitle} intro={m.auth.verifyIntro} error={error}>
        <TokenForm action="/api/auth/verify" token={token} label={m.auth.password} button={m.auth.verifyButton} fresh={false} />
      </AuthShell>
    );
  }
  // Otherwise the six-digit code, for the signed-in account or the one this browser just created.
  const user = await currentUser();
  if (user?.email_verified) redirect("/account");
  const email = user?.email ?? (await pendingSignup())?.email;
  if (!email) {
    return (
      <AuthShell title={m.auth.verifyTitle} intro={m.auth.verifyNoAccount} error={error}>
        <p className="auth-links"><Link href="/login?next=%2Fverify">{m.auth.signIn}</Link><Link href="/signup">{m.auth.toSignUp}</Link></p>
      </AuthShell>
    );
  }
  const previewCode = devEmailCode(email);
  return (
    <AuthShell title={m.auth.codeTitle} intro={fmt(m.auth.codeIntro, { email })} error={error} notice={one(q, "sent") ? m.auth.codeResent : undefined}>
      {previewCode ? <p className="notice" role="status">{fmt(m.auth.codePreview, { code: previewCode })}</p> : null}
      <CodeForm />
    </AuthShell>
  );
}
