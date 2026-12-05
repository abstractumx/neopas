import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@frontend/components/account/AuthForms";
import { m } from "@frontend/messages";
import { one, type Query } from "../../_session";

export const metadata: Metadata = { title: m.auth.signInTitle, robots: { index: false } };

// Where a Google / Apple button leads outside production while its credentials are missing.
export default async function Unavailable({ searchParams }: { searchParams: Promise<Query> }) {
  const apple = one(await searchParams, "provider") === "apple";
  return (
    <AuthShell title={apple ? m.auth.notConnectedApple : m.auth.notConnectedGoogle} intro={m.auth.notConnectedBody}>
      <p><Link href="/login" className="btn">{m.auth.back}</Link></p>
    </AuthShell>
  );
}
