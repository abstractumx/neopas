import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@backend/db";
import { listMyTickets } from "@backend/services/account";
import { MyTickets } from "@frontend/components/account/Account";
import { m } from "@frontend/messages";
import { requirePageUser } from "../../_session";

export const metadata: Metadata = { title: m.myTickets.title, robots: { index: false } };

export default async function Tickets() {
  const user = await requirePageUser("/account/tickets");
  // Scoped to the session's user id; nothing in the URL selects whose tickets are shown.
  const orders = await listMyTickets(await getDb(), user.id, { withQr: true });
  return (
    <main id="main" className="page">
      <header className="hero">
        <p className="label"><Link href="/account">{m.account.nav}</Link></p>
        <h1 className="title">{m.myTickets.title}</h1>
      </header>
      {!user.email_verified ? <p className="notice notice--error">{m.myTickets.unverified}</p> : null}
      <MyTickets orders={orders} />
    </main>
  );
}
