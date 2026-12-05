// The account page and "My tickets". Server-rendered, forms post to /api/account/*.
import Link from "next/link";
import { fmt, m } from "../../messages";
import { Consents, Field, PasswordField } from "./AuthForms";
import { TasteForm } from "./TasteForm";
import { LiveEntryCode } from "../passes/LiveEntryCode";
import { formatMoney } from "@shared/money";
import { formatDay } from "@shared/time";
import type { MyOrderDTO, UserDTO } from "@shared/types";
import { MAX_NAME } from "@shared/validation";

export function AccountSections({ user, choices }: { user: UserDTO; choices: { genres: string[]; cities: string[] } }) {
  return (
    <>
      <section className="account-section">
        <p><Link href="/account/tickets" className="btn">{m.account.tickets}</Link></p>
      </section>

      <section className="account-section">
        <h2 className="label">{m.account.profile}</h2>
        <p className="account-email">
          {user.email}
          {user.email_verified ? <span className="tag tag--valid">{m.account.emailVerified}</span> : null}
        </p>
        {!user.email_verified ? (
          <div className="form">
            <p className="notice notice--error">{m.account.emailUnverified}</p>
            <a className="btn" href="/verify">{m.account.resend}</a>
          </div>
        ) : null}
        <form method="post" action="/api/account/profile" className="form">
          <Field label={m.auth.name} name="name" required defaultValue={user.name} autoComplete="name" maxLength={MAX_NAME} />
          <Consents age={false} marketing={user.marketing_opt_in} />
          <button type="submit" className="btn">{m.account.save}</button>
        </form>
      </section>

      {/* Optional answers; the same form as the step shown once after sign-up. */}
      <section className="account-section" id="taste">
        <h2 className="label">{m.taste.title}</h2>
        <p className="muted">{m.taste.intro}</p>
        <TasteForm profile={user.profile} choices={choices} />
      </section>

      <section className="account-section">
        <h2 className="label">{m.account.passwordTitle}</h2>
        <form method="post" action="/api/account/password" className="form">
          {user.has_password ? <PasswordField label={m.account.currentPassword} name="current" /> : <p className="muted">{m.account.passwordSet}</p>}
          <PasswordField label={m.auth.newPassword} fresh />
          <button type="submit" className="btn">{m.account.passwordButton}</button>
        </form>
      </section>

      <section className="account-section">
        <form method="post" action="/api/auth/logout">
          <button type="submit" className="btn">{m.account.signOut}</button>
        </form>
      </section>

      <section className="account-section">
        <h2 className="label">{m.account.deleteTitle}</h2>
        <p className="muted">{m.account.deleteBody}</p>
        <form method="post" action="/api/account/delete" className="form">
          {user.has_password ? (
            <PasswordField label={m.auth.password} />
          ) : (
            <label className="check">
              <input type="checkbox" name="confirm" required />
              <span>{m.account.deleteConfirm}</span>
            </label>
          )}
          <button type="submit" className="btn btn--danger">{m.account.deleteButton}</button>
        </form>
      </section>
    </>
  );
}

export function MyTickets({ orders }: { orders: MyOrderDTO[] }) {
  if (!orders.length) {
    return (
      <div className="center">
        <p className="muted">{m.myTickets.empty}</p>
        <p><Link href="/" className="btn">{m.myTickets.browse}</Link></p>
      </div>
    );
  }
  return (
    <>
      <p className="muted">{m.myTickets.show}</p>
      {orders.map((o) => (
        <section key={o.order_id} className="my-order">
          <header className="my-order__head">
            <h2 className="my-order__title">
              <Link href={`/events/${o.event.slug}`}>{o.event.title}</Link>
            </h2>
            <p className="muted">
              {[o.event.venue, o.event.city, o.event.date ? formatDay(o.event.date) : "", o.event.doors ? fmt(m.listing.doors, { time: o.event.doors }) : ""]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p className="tags">
              <span className="tag">{fmt(m.myTickets.line, { quantity: o.quantity, ticket: o.ticket_name })}</span>
              <span className="tag">{formatMoney(o.amount.amount, o.amount.currency)}</span>
              {o.event.past ? <span className="tag">{m.myTickets.past}</span> : null}
            </p>
          </header>
          <ul className="tickets">
            {o.tickets.map((t) => (
              <li key={t.code} className={t.status === "used" ? "ticket--used" : undefined}>
                <p className={`tag ${t.status === "used" ? "tag--soldout" : "tag--valid"}`}>
                  {t.status === "used" ? (t.used_at ? fmt(m.myTickets.usedAt, { time: t.used_at.slice(0, 16).replace("T", " ") + " UTC" }) : m.myTickets.used) : m.myTickets.valid}
                </p>
                {t.pass_entry ? (
                  // No fixed QR and no code to copy for a pass entry: only the live code works at the door.
                  t.status === "valid" && !o.event.past ? <LiveEntryCode event={o.event.slug} /> : null
                ) : (
                  <>
                    {t.qr_svg ? <div className="ticket__qr" role="img" aria-label={`QR ${t.code}`} dangerouslySetInnerHTML={{ __html: t.qr_svg }} /> : null}
                    <p className="ticket__code">{t.code}</p>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
