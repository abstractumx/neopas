"use client";
import { useState } from "react";
import { ApiClientError, campaignFromUrl, callApi, redirectForAccount } from "../../api";
import { useAccount } from "../../hooks/useAccount";
import { useEarlyBirds } from "../../hooks/useEarlyBirds";
import { useSalePhase } from "../../hooks/useSalePhase";
import { AccountGate } from "../account/AccountGate";
import { typeAvailability } from "../../availability";
import { fmt, m } from "../../messages";
import { formatMoney } from "@shared/money";
import { typeOnSale } from "@shared/sale";
import type { CheckoutRequest, EventDTO, SalePhase, TicketTypeDTO } from "@shared/types";
import { MAX_QUANTITY } from "@shared/validation";

/** The two moments of an event with early birds, as text formatted on the server. */
export interface SaleDates { opens: string; publicSale: string }

/** What one ticket type shows under its name, and whether it can be chosen in this phase. */
function typeState(t: TicketTypeDTO, phase: SalePhase | null, dates: SaleDates | undefined) {
  const seats = typeAvailability(t);
  const open = typeOnSale(phase, t.early_bird);
  if (seats === "soldout") return { open, sellable: false, look: " type--soldout", low: false, text: m.buy.soldOut };
  // Not in its sale window yet: say from when, never a number of seats that cannot be bought.
  if (!open) return { open, sellable: false, look: " type--wait", low: false, text: fmt(m.buy.onSaleFrom, { date: (t.early_bird ? dates?.opens : dates?.publicSale) ?? "" }) };
  return { open, sellable: true, look: "", low: seats === "low", text: fmt(seats === "low" ? m.buy.lowLeft : m.buy.left, { n: t.remaining.toLocaleString("en") }) };
}

function TypeBox({ t, state }: { t: TicketTypeDTO; state: ReturnType<typeof typeState> }) {
  return (
    <span className="type__box">
      <span className="type__name">
        {t.name}
        {t.early_bird ? <span className="tag type__mark">{m.buy.earlyBird}</span> : null}
      </span>
      <span className="type__price">{formatMoney(t.price.amount, t.price.currency)}</span>
      <span className={`type__left${state.low ? " type__left--low" : ""}`}>{state.text}</span>
    </span>
  );
}

export function BuyWidget({ event, dates }: { event: EventDTO; dates?: SaleDates }) {
  const types = event.ticket_types;
  const [chosen, setChosen] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [age, setAge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const { problem } = useAccount();
  // Early birds: before the public sale only the early-bird ticket types are open, and only
  // to accounts on the event's list or with a pass. The server decides; this is what to show.
  const phase = useSalePhase(event.early_access);
  const access = useEarlyBirds(phase === "early" && problem === null);
  const eligible = phase !== "early" || access.onList(event.slug) || access.hasPass;
  // The account already confirms 18+. Only stricter events ask again.
  const askAge = event.min_age > 18;

  const states = new Map(types.map((t) => [t.id, typeState(t, phase, dates)]));
  const sellable = types.filter((t) => states.get(t.id)!.sellable);
  const selected = sellable.find((t) => t.id === chosen) ?? sellable[0];
  const max = Math.min(MAX_QUANTITY, selected?.remaining ?? 0);
  const qty = Math.min(quantity, Math.max(1, max));

  if (!types.some((t) => t.remaining > 0)) return <p className="notice notice--error" role="status">{m.buy.allSoldOut}</p>;

  // Nothing here can be bought by this visitor right now (no account that may buy, the sale
  // has not opened, or early birds without being on the list): prices as a plain list, then
  // why. This is also what the static page ships before the browser knows more.
  const waiting = phase === "early" && problem === null && !access.ready;
  if (problem || !selected || !eligible || waiting) {
    return (
      <div className="buy">
        <ul className="types">
          {types.map((t) => {
            const state = states.get(t.id)!;
            return (
              <li key={t.id} className={`type type--static${state.look}`}>
                <TypeBox t={t} state={state} />
              </li>
            );
          })}
        </ul>
        {phase === "upcoming" ? (
          <p className="buy__note muted" role="status">{m.buy.notYet}</p>
        ) : phase === "early" && waiting ? (
          <p className="buy__note muted" role="status">{m.gate.checking}</p>
        ) : phase === "early" && (problem || !eligible) ? (
          // Signing in or joining is offered by the early-bird box above this list.
          <p className="buy__note muted" role="status">{m.buy.earlyOnly}</p>
        ) : !selected ? (
          <p className="buy__note muted" role="status">{m.buy.restLater}</p>
        ) : problem ? (
          <AccountGate problem={problem} purpose="tickets" returnTo={event.url} />
        ) : null}
      </div>
    );
  }

  async function pay(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    if (askAge && !age) return setError(m.buy.needAge);
    setBusy(true);
    setError("");
    try {
      const body: CheckoutRequest = {
        event: event.slug,
        ticket_type: selected.id,
        quantity: qty,
        campaign: campaignFromUrl(),
        age_confirmed: askAge ? true : undefined,
      };
      const { url } = await callApi("POST /api/v1/checkout", { body });
      window.location.assign(url);
    } catch (err) {
      if (redirectForAccount(err)) return;
      setError(err instanceof ApiClientError ? err.message : m.buy.genericError);
      setBusy(false);
    }
  }

  return (
    <form className="buy" onSubmit={pay} noValidate>
      <fieldset disabled={busy}>
        <legend className="sr-only">{m.buy.chooseType}</legend>
        <div className="types">
          {types.map((t) => {
            const state = states.get(t.id)!;
            return (
              <label key={t.id} className={`type${state.look}`}>
                <input
                  type="radio"
                  name="ticket_type"
                  value={t.id}
                  checked={t.id === selected.id}
                  disabled={!state.sellable}
                  onChange={() => { setChosen(t.id); setQuantity(1); }}
                />
                <TypeBox t={t} state={state} />
              </label>
            );
          })}
        </div>

        <div className="qty">
          <span id="qty-label">{m.buy.quantity}</span>
          <div className="qty__ctl" role="group" aria-labelledby="qty-label">
            <button type="button" className="qty__btn" aria-label={m.buy.fewer} disabled={qty <= 1} onClick={() => setQuantity(qty - 1)}>−</button>
            <output className="qty__value" aria-live="polite">{qty}</output>
            <button type="button" className="qty__btn" aria-label={m.buy.more} disabled={qty >= max} onClick={() => setQuantity(qty + 1)}>+</button>
          </div>
        </div>

        {askAge ? (
          <label className="check">
            <input type="checkbox" checked={age} required onChange={(e) => { setAge(e.target.checked); setError(""); }} />
            <span>{fmt(m.buy.ageConfirm, { age: event.min_age })}</span>
          </label>
        ) : null}

        <p className="total">
          <span>{m.buy.total}</span>
          <b>{formatMoney(selected.price.amount * qty, selected.price.currency)}</b>
        </p>
        <button type="submit" className="btn btn--primary btn--block">{busy ? m.buy.paying : m.buy.pay}</button>
      </fieldset>
      <p className="form-error" role="alert">{error}</p>
      <p className="fineprint">{m.buy.secure}</p>
    </form>
  );
}
