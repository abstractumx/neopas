"use client";
import { useState } from "react";
import { ApiClientError, callApi, redirectForAccount } from "../../api";
import { useAccount } from "../../hooks/useAccount";
import { m } from "../../messages";

/** Starts Stripe Checkout for one plan. Renders nothing until the visitor's account may buy (see PassBuyGate). */
export function PassBuyButton({ plan }: { plan: string }) {
  const { problem } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function buy() {
    setBusy(true);
    setError("");
    try {
      const { url } = await callApi("POST /api/v1/passes/checkout", { body: { plan } });
      window.location.assign(url);
    } catch (err) {
      if (redirectForAccount(err)) return;
      setError(err instanceof ApiClientError ? err.message : m.buy.genericError);
      setBusy(false);
    }
  }

  if (problem) return null;
  return (
    <>
      <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={buy}>
        {busy ? m.passes.buying : m.passes.buy}
      </button>
      <p className="form-error" role="alert">{error}</p>
    </>
  );
}
