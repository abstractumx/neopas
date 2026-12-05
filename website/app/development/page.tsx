import type { Metadata } from "next";
import { cookies } from "next/headers";
import { authSecret } from "@backend/access";
import { getDb } from "@backend/db";
import { defaultTimezone, env } from "@backend/env";
import { logNotSetUp, ownerAccess, ownerCookieName, ownerGate, readBoard } from "@backend/services/devboard";
import { DevBoard } from "@frontend/components/development/DevBoard";
import { OwnerLogin, OwnerNotSetUp } from "@frontend/components/development/OwnerGate";
import { dev } from "@frontend/messages.development";
// Imported here rather than in the root layout: the public pages never load it.
import "@frontend/styles/development.css";
import { one, type Query } from "../_session";

// The owner's page: internal, behind its own gate (OWNER_PASSPHRASE), linked from nowhere and
// absent from /api/v1 and the app. Rendered on every request, never prerendered or cached, and
// kept out of search engines.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: dev.title, robots: { index: false, follow: false } };

export default async function Development({ searchParams }: { searchParams: Promise<Query> }) {
  // The passphrase opens the page; the server key signs the session cookie. Either one missing,
  // on a development server too, and the page is "not set up": the reason goes to the server log.
  const gate = ownerGate(env("OWNER_PASSPHRASE"), authSecret());
  if (logNotSetUp(gate)) return <OwnerNotSetUp />;
  const cookie = (await cookies()).get(ownerCookieName(process.env.NODE_ENV === "production"))?.value;
  if (ownerAccess(gate, cookie) !== "signed_in") return <OwnerLogin error={one(await searchParams, "error")} />;
  // Only from here on is the snapshot read at all.
  const board = await readBoard(await getDb());
  return <DevBoard board={board} timezone={defaultTimezone()} />;
}
