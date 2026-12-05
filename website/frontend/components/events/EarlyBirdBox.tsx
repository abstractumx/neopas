"use client";
import { useState } from "react";
import { ApiClientError, redirectForAccount } from "../../api";
import { joinEarlyBirdList, leaveEarlyBirdList, useEarlyBirds } from "../../hooks/useEarlyBirds";
import { useAccount } from "../../hooks/useAccount";
import { useSalePhase } from "../../hooks/useSalePhase";
import { AccountGate } from "../account/AccountGate";
import { fmt, m } from "../../messages";
import type { EventDTO } from "@shared/types";

/**
 * Early birds on an event page: which phase the sale is in, and the button to join or leave
 * the event's early-bird list. Nothing once the public sale has started. The page is static;
 * whether this visitor is on the list (or holds a pass) loads in the browser once signed in.
 * `opens` and `publicSale` are the two moments as text, formatted on the server in the
 * venue's time zone.
 */
export function EarlyBirdBox({ event, opens, publicSale }: { event: EventDTO; opens: string; publicSale: string }) {
  const phase = useSalePhase(event.early_access);
  const { problem } = useAccount();
  const open = phase === "upcoming" || phase === "early";
  const access = useEarlyBirds(open && problem === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!open) return null;
  const onList = access.onList(event.slug);

  async function act(change: (slug: string) => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await change(event.slug);
    } catch (err) {
      if (redirectForAccount(err)) return;
      setError(err instanceof ApiClientError ? err.message : m.buy.genericError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="early-box" aria-labelledby="early-title">
      <h3 id="early-title" className="early-box__title">{phase === "upcoming" ? fmt(m.early.opensOn, { date: opens }) : m.early.openNow}</h3>
      <p className="muted">{fmt(m.early.publicOn, { date: publicSale })}</p>
      {problem ? (
        <>
          <p className="muted">{phase === "upcoming" ? m.early.listSoon : m.early.listNow}</p>
          <AccountGate problem={problem} purpose="early" returnTo={event.url} />
        </>
      ) : !access.ready ? (
        <p className="muted" role="status">{m.gate.checking}</p>
      ) : onList ? (
        <>
          <p className="notice notice--ok" role="status">{phase === "upcoming" ? m.early.onListSoon : m.early.onListNow}</p>
          <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => act(leaveEarlyBirdList)}>
            {busy ? m.early.leaving : m.early.leave}
          </button>
        </>
      ) : access.hasPass ? (
        <p className="notice notice--ok" role="status">{phase === "upcoming" ? m.early.passSoon : m.early.passNow}</p>
      ) : (
        <>
          <p className="muted">{phase === "upcoming" ? m.early.listSoon : m.early.listNow}</p>
          <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => act(joinEarlyBirdList)}>
            {busy ? m.early.joining : m.early.join}
          </button>
        </>
      )}
      <p className="form-error" role="alert">{error}</p>
    </section>
  );
}
