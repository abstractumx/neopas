// The public passes page and the pass section of the account page. Server-rendered.
import Link from "next/link";
import { fmt, m } from "../../messages";
import { PassBuyButton } from "./PassBuyButton";
import { PassBuyGate } from "./PassBuyGate";
import { browsePath } from "@shared/browse";
import { formatMoney } from "@shared/money";
import { formatDay, formatMonth } from "@shared/time";
import type { MyPassDTO, PassOfferDTO } from "@shared/types";

export function PassPlans({ offer }: { offer: PassOfferDTO }) {
  return (
    <>
      {!offer.enabled ? (
        <div className="notice">
          <p><b>{m.passes.comingTitle}</b></p>
          <p className="muted">{m.passes.coming}</p>
        </div>
      ) : null}
      {offer.plans.length ? (
        <ul className="plans">
          {offer.plans.map((p) => (
            <li key={p.id} className="plan">
              <h2 className="plan__name">{p.name}</h2>
              <p className="plan__price">
                {p.price && p.purchasable ? formatMoney(p.price.amount, p.price.currency) : <span className="muted">{m.passes.priceSoon}</span>}
              </p>
              <ul className="plan__terms">
                <li>{p.lifetime ? m.passes.lifetime : fmt(m.passes.months, { n: p.months })}</li>
                <li>{p.events_per_month === 1 ? m.passes.capOne : fmt(m.passes.cap, { n: p.events_per_month })}</li>
                <li>{m.passes.once}</li>
              </ul>
              {p.purchasable ? <PassBuyButton plan={p.id} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {offer.enabled ? <PassBuyGate /> : null}

      <section className="section">
        <h2 className="label">{m.passes.coverTitle}</h2>
        <p className="pass-cover">
          {offer.coverage.venues
            ? fmt(m.passes.cover, { venues: offer.coverage.venues, events: offer.coverage.upcoming_events })
            : m.passes.coverNone}
        </p>
        {offer.coverage.upcoming_events ? (
          <p><Link href={browsePath({ pass: true })} className="btn" prefetch={false}>{m.passes.coverLink}</Link></p>
        ) : null}
      </section>

      <section className="section">
        <h2 className="label">{m.passes.rulesTitle}</h2>
        <ol className="pass-rules">
          {m.passes.rules.map((rule) => <li key={rule}>{fmt(rule, { hours: offer.cancel_hours })}</li>)}
        </ol>
      </section>
    </>
  );
}

/** On /account: the pass, this month's use, and reservations with a cancel button each. */
export function PassSection({ pass, pending, month }: { pass: MyPassDTO | null; pending: boolean; month: string }) {
  if (!pass) {
    return (
      <section className="account-section">
        <h2 className="label">{m.passes.accountTitle}</h2>
        {pending ? <p className="notice notice--ok" role="status">{m.passes.accountPending}</p> : <p className="muted">{m.passes.accountNone}</p>}
        <p><Link href="/passes" className="btn">{m.passes.getPass}</Link></p>
      </section>
    );
  }
  const current = pass.usage.find((u) => u.month === month);
  const open = pass.reservations.filter((r) => r.status === "upcoming");
  const closed = pass.reservations.filter((r) => r.status !== "upcoming");
  return (
    <section className="account-section">
      <h2 className="label">{m.passes.accountTitle}</h2>
      <p>{pass.plan.lifetime ? fmt(m.passes.validForLife, { plan: pass.plan.name }) : fmt(m.passes.validUntil, { plan: pass.plan.name, date: formatDay(pass.valid_until.slice(0, 10)) })}</p>
      {current ? (
        <p className="muted">
          {fmt(m.passes.usage, { month: formatMonth(current.month), used: current.used, cap: pass.events_per_month, left: current.remaining })}
        </p>
      ) : null}
      <h3 className="label">{m.passes.upcoming}</h3>
      {open.length + closed.length === 0 ? <p className="muted">{m.passes.noReservations}</p> : null}
      <ul className="reservations">
        {[...open, ...closed].map((r) => (
          <li key={r.id} className="reservation">
            <div>
              <Link href={`/events/${r.event.slug}`}><b>{r.event.title}</b></Link>
              <p className="muted">{[r.event.venue, r.event.city, r.event.date ? formatDay(r.event.date) : ""].filter(Boolean).join(" · ")}</p>
            </div>
            {r.status !== "upcoming" ? (
              <span className="tag">{r.status === "used" ? m.passes.statusUsed : m.passes.statusPast}</span>
            ) : r.cancellable ? (
              <form method="post" action="/api/account/pass-cancel">
                <input type="hidden" name="event" value={r.event.slug} />
                <button type="submit" className="btn btn--quiet">{m.passes.cancel}</button>
              </form>
            ) : (
              <span className="tag">{m.passes.cancelClosed}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
