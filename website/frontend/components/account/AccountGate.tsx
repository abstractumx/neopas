"use client";
import { useEffect, useState } from "react";
import type { AccountProblem } from "../../hooks/useAccount";
import { m } from "../../messages";

/**
 * Shown in place of anything that buys, reserves or joins an early-bird list until the visitor
 * has an account that may do so: says what is missing and links to the page that fixes it,
 * then back here.
 */
export function AccountGate({ problem, purpose, returnTo }: { problem: Exclude<AccountProblem, null>; purpose: "tickets" | "pass" | "early"; returnTo: string }) {
  // The server-rendered link returns to the page; in the browser it also keeps the query (campaign tags).
  const [next, setNext] = useState(returnTo);
  useEffect(() => setNext(window.location.pathname + window.location.search), []);
  const q = `?next=${encodeURIComponent(next)}`;

  if (problem === "checking") return <p className="gate muted" role="status">{m.gate.checking}</p>;
  if (problem === "unverified") {
    return (
      <div className="gate">
        <p className="gate__title">{purpose === "early" ? m.gate.unverifiedTitleEarly : m.gate.unverifiedTitle}</p>
        <p className="muted">{m.gate.unverifiedBody}</p>
        <div className="gate__actions">
          <a className="btn btn--primary" href="/verify">{m.gate.resend}</a>
          <a className="btn" href="/account">{m.account.nav}</a>
        </div>
      </div>
    );
  }
  if (problem === "age") {
    return (
      <div className="gate">
        <p className="gate__title">{purpose === "early" ? m.gate.ageTitleEarly : m.gate.ageTitle}</p>
        <p className="muted">{m.gate.ageBody}</p>
        <div className="gate__actions">
          <a className="btn btn--primary" href={`/account/complete${q}`}>{m.gate.ageLink}</a>
        </div>
      </div>
    );
  }
  return (
    <div className="gate">
      <p className="gate__title">{purpose === "pass" ? m.gate.titlePass : purpose === "early" ? m.gate.titleEarly : m.gate.titleTickets}</p>
      <div className="gate__actions">
        <a className="btn btn--primary" href={`/signup${q}`}>{m.gate.createAccount}</a>
        <a className="btn" href={`/login${q}`}>{m.gate.signIn}</a>
      </div>
    </div>
  );
}
