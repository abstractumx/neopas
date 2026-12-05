import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@backend/db";
import { listEarlyBirdEvents } from "@backend/services/events";
import { EarlyBirdList } from "@frontend/components/events/EarlyBirds";
import { m } from "@frontend/messages";

// Statically rendered and the same for everyone, like the home page; refreshed every 60 s.
export const revalidate = 60;
export const metadata: Metadata = { title: m.early.title, description: m.early.intro };

export default async function EarlyBirds() {
  const events = await listEarlyBirdEvents(await getDb());
  return (
    <main id="main" className="page">
      <section className="hero">
        <Link href="/" className="back">← {m.event.back}</Link>
        <h1 className="title">{m.early.title}</h1>
        <p className="muted early-intro">{m.early.intro}</p>
      </section>
      {events.length ? <EarlyBirdList events={events} /> : <p className="notice">{m.early.empty}</p>}
    </main>
  );
}
