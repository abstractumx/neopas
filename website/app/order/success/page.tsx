import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@backend/db";
import { getOrderBySession } from "@backend/services/tickets";
import { fmt, m } from "@frontend/messages";
import { formatDay } from "@shared/time";

export const metadata: Metadata = { title: m.order.title, robots: { index: false } };

export default async function OrderSuccess({ searchParams }: { searchParams: Promise<{ session_id?: string | string[] }> }) {
  const raw = (await searchParams).session_id;
  const sessionId = typeof raw === "string" && /^cs_[A-Za-z0-9_]{8,200}$/.test(raw) ? raw : null;
  const order = sessionId ? await getOrderBySession(await getDb(), sessionId) : null;

  if (!order) {
    return (
      <main id="main" className="page page--narrow">
        {/* The webhook usually lands within seconds; reload until the order exists. */}
        {sessionId ? <meta httpEquiv="refresh" content="4" /> : null}
        <div className="center" role="status">
          <h1 className="heading">{sessionId ? m.order.pendingTitle : m.order.title}</h1>
          <p className="muted">{sessionId ? m.order.pendingBody : m.order.missing}</p>
        </div>
      </main>
    );
  }
  return (
    <main id="main" className="page">
      <header className="event-head">
        <h1 className="title">{m.order.title}</h1>
        <p className="event-head__venue">
          {order.event.title} · {order.event.venue}
          {order.event.date ? ` · ${formatDay(order.event.date)}` : ""}
          {order.event.doors ? ` · ${fmt(m.listing.doors, { time: order.event.doors })}` : ""}
        </p>
      </header>
      <p className="notice notice--ok">{m.order.thanks}</p>
      <p className="muted section">{m.order.show}</p>
      <p className="muted">{fmt(m.event.minAge, { age: order.event.min_age })}</p>
      <ul className="tickets">
        {order.tickets.map((t, i) => (
          <li key={t.code}>
            <p className="label">{fmt(m.order.ticket, { n: i + 1, total: order.tickets.length })} · {order.ticket_name}</p>
            <div className="ticket__qr" role="img" aria-label={`QR ${t.code}`} dangerouslySetInnerHTML={{ __html: t.qr_svg }} />
            <p className="ticket__code">{t.code}</p>
          </li>
        ))}
      </ul>
      <p className="section">
        <Link href="/account/tickets" className="btn">{m.order.myTickets}</Link> <Link href="/" className="btn">{m.order.browse}</Link>
      </p>
    </main>
  );
}
