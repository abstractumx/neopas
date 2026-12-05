import type { Metadata } from "next";
import { env } from "@backend/env";
import { verifyUnsubscribeLink } from "@backend/services/unsubscribe";
import { fmt, m } from "@frontend/messages";

export const metadata: Metadata = { title: m.unsubscribe.title, robots: { index: false } };

type Params = { email?: string | string[]; sig?: string | string[]; result?: string | string[] };

export default async function Unsubscribe({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const sig = typeof p.sig === "string" ? p.sig : "";
  const email = verifyUnsubscribeLink(p.email, sig, env("UNSUBSCRIBE_SECRET"));
  const result = typeof p.result === "string" ? p.result : "";

  return (
    <main id="main" className="page page--narrow">
      <div className="stack hero">
        <h1 className="heading">{m.unsubscribe.title}</h1>
        {!email ? (
          <p className="notice notice--error" role="alert">{m.unsubscribe.invalid}</p>
        ) : result === "done" ? (
          <>
            <p className="notice notice--ok" role="status">{fmt(m.unsubscribe.done, { email })}</p>
            <p className="muted">{m.unsubscribe.note}</p>
          </>
        ) : (
          <>
            {result === "failed" ? <p className="notice notice--error" role="alert">{m.unsubscribe.failed}</p> : null}
            <p>{fmt(m.unsubscribe.confirm, { email })}</p>
            <form method="post" action="/api/unsubscribe">
              <input type="hidden" name="email" value={email} />
              <input type="hidden" name="sig" value={sig} />
              <button type="submit" className="btn btn--primary btn--block">{m.unsubscribe.button}</button>
            </form>
            <p className="muted">{m.unsubscribe.note}</p>
          </>
        )}
      </div>
    </main>
  );
}
