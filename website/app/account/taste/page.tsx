import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDb } from "@backend/db";
import { catalogueChoices } from "@backend/services/events";
import { AuthShell } from "@frontend/components/account/AuthForms";
import { TasteForm } from "@frontend/components/account/TasteForm";
import { m } from "@frontend/messages";
import { safeNext } from "@shared/next";
import { one, requirePageUser, type Query } from "../../_session";

export const metadata: Metadata = { title: m.taste.title, robots: { index: false } };

// The optional step right after an account is confirmed: one screen, with "Not now". Shown
// once; afterwards the same form lives on the account page.
export default async function Taste({ searchParams }: { searchParams: Promise<Query> }) {
  const next = safeNext(one(await searchParams, "next"), "/account");
  const user = await requirePageUser("/account/taste");
  if (user.profile.completed) redirect(next);
  const choices = await catalogueChoices(await getDb());
  return (
    <AuthShell title={m.taste.title} intro={m.taste.intro}>
      <p className="muted">{m.taste.stepNote}</p>
      <TasteForm profile={user.profile} choices={choices} next={next} />
    </AuthShell>
  );
}
