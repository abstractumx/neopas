"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiClientError, callApi, redirectForAccount } from "../../api";
import { useAccount } from "../../hooks/useAccount";
import { useSalePhase } from "../../hooks/useSalePhase";
import { fmt, m } from "../../messages";
import { formatMonth } from "@shared/time";
import type { EventDTO, MyPassDTO } from "@shared/types";

/**
 * "Reserve with pass" on an event page. The page itself is static; whether this visitor
 * holds a pass (and already has a place here) is fetched in the browser once signed in.
 */
export function PassReserve({ event }: { event: EventDTO }) {
  const signedIn = useAccount().user !== null;
  const [pass, setPass] = useState<MyPassDTO | null | undefined>(undefined);
  const [age, setAge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const askAge = event.min_age > 18;
  const params = { slug: event.slug };
  // Early birds: nothing can be reserved before the sale opens (the server refuses it too).
  const notOpenYet = useSalePhase(event.early_access) === "upcoming";

  async function load() {
    try {
      setPass(await callApi("GET /api/v1/me/pass"));
    } catch {
      setPass(null);
    }
  }
  useEffect(() => {
    if (signedIn) void load();
  }, [signedIn]);

  async function act(method: "POST" | "DELETE") {
    if (method === "POST" && askAge && !age) return setError(m.buy.needAge);
    setBusy(true);
    setError("");
    try {
      if (method === "POST") await callApi("POST /api/v1/events/{slug}/pass-reservation", { params, body: { age_confirmed: askAge ? true : undefined } });
      else await callApi("DELETE /api/v1/events/{slug}/pass-reservation", { params });
      await load();
    } catch (err) {
      if (redirectForAccount(err)) return;
      setError(err instanceof ApiClientError ? err.message : m.buy.genericError);
    } finally {
      setBusy(false);
    }
  }

  const mine = pass?.reservations.find((r) => r.event.slug === event.slug);
  const month = event.date.slice(0, 7);
  const usage = pass?.usage.find((u) => u.month === month);

  return (
    <section className="pass-box" aria-labelledby="pass-title">
      <h2 id="pass-title" className="label">{m.passes.reserveTitle}</h2>
      {!signedIn || !pass ? (
        <p className="muted">
          {m.passes.holderOnly} <Link href="/passes" prefetch={false}>{m.passes.getPass}</Link>
        </p>
      ) : mine ? (
        <>
          <p className="notice notice--ok">{m.passes.reserved}</p>
          <p className="muted">
            {mine.cancel_until ? fmt(m.passes.cancelUntil, { time: new Date(mine.cancel_until).toLocaleString() }) : m.passes.cancelClosed}
          </p>
          <div className="pass-box__actions">
            <Link href="/account/tickets" className="btn" prefetch={false}>{m.passes.viewTicket}</Link>
            {mine.cancellable ? (
              <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => act("DELETE")}>{m.passes.cancel}</button>
            ) : null}
          </div>
        </>
      ) : event.pass.seats_remaining <= 0 ? (
        <p className="muted">{m.passes.seatsGone}</p>
      ) : notOpenYet ? (
        <p className="muted">{m.early.passReserveSoon}</p>
      ) : (
        <>
          <p className="muted">
            {fmt(m.passes.seatsLeft, { n: event.pass.seats_remaining })}.{" "}
            {fmt(m.passes.reserveHint, { month: formatMonth(month), used: usage?.used ?? 0, cap: pass.events_per_month })}
          </p>
          {askAge ? (
            <label className="check">
              <input type="checkbox" checked={age} onChange={(e) => { setAge(e.target.checked); setError(""); }} />
              <span>{fmt(m.passes.ageConfirm, { age: event.min_age })}</span>
            </label>
          ) : null}
          <button type="button" className="btn btn--block" disabled={busy} onClick={() => act("POST")}>
            {busy ? m.passes.reserving : m.passes.reserve}
          </button>
        </>
      )}
      <p className="form-error" role="alert">{error}</p>
    </section>
  );
}
