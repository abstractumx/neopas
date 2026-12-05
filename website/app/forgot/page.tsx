import type { Metadata } from "next";
import { AuthShell, ForgotForm } from "@frontend/components/account/AuthForms";
import { m } from "@frontend/messages";
import { one, type Query } from "../_session";

export const metadata: Metadata = { title: m.auth.forgotTitle, robots: { index: false } };

export default async function Forgot({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  if (one(q, "sent")) return <AuthShell title={m.auth.checkInbox} notice={m.auth.forgotSent} />;
  return (
    <AuthShell title={m.auth.forgotTitle} intro={m.auth.forgotIntro} error={one(q, "error")}>
      <ForgotForm />
    </AuthShell>
  );
}
