import type { Metadata } from "next";
import { cookies } from "next/headers";
import { authSecret } from "@backend/access";
import { getDb } from "@backend/db";
import { env } from "@backend/env";
import { listEvents } from "@backend/services/events";
import { isStaffToken, STAFF_COOKIE } from "@backend/services/scan";
import { Scanner, type ScanEvent } from "@frontend/components/door/Scanner";
import { m } from "@frontend/messages";
import { formatDay } from "@shared/time";

export const metadata: Metadata = { title: m.scan.title, robots: { index: false } };

export default async function ScanPage() {
  const authed = isStaffToken((await cookies()).get(STAFF_COOKIE)?.value, env("STAFF_PIN"), authSecret());
  // Soonest first, so tonight's events are at the top of the picker.
  const { events } = await listEvents(await getDb(), { limit: 100 });
  const options: ScanEvent[] = events.map((e) => ({
    slug: e.slug,
    label: `${e.tonight ? `● ${m.scan.tonight} · ` : ""}${e.title} · ${e.venue.name} · ${formatDay(e.date)}`,
  }));
  return (
    <main id="main" className="page page--narrow">
      <h1 className="heading hero">{m.scan.title}</h1>
      <Scanner authed={authed} events={options} />
    </main>
  );
}
