import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell, CompleteForm } from "@frontend/components/account/AuthForms";
import { m } from "@frontend/messages";
import { safeNext } from "@shared/next";
import { one, requirePageUser, type Query } from "../../_session";

export const metadata: Metadata = { title: m.auth.completeTitle, robots: { index: false } };

// Accounts created with Google / Apple have not confirmed their age yet.
export default async function Complete({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const next = safeNext(one(q, "next"));
  const user = await requirePageUser("/account/complete");
  if (user.age_confirmed) redirect(next);
  return (
    <AuthShell title={m.auth.completeTitle} intro={m.auth.completeIntro} error={one(q, "error")}>
      <CompleteForm next={next} />
    </AuthShell>
  );
}
