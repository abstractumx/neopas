"use client";
import { useEffect, useRef, useState } from "react";
import { ApiClientError, callApi } from "../../api";
import { m } from "../../messages";

const REFRESH_MS = 30_000;

/**
 * The entry code of a pass reservation. There is no fixed QR to save: the code is fetched when
 * the holder asks for it at the door and replaced every 30 seconds while the page is in front.
 */
export function LiveEntryCode({ event }: { event: string }) {
  const [open, setOpen] = useState(false);
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = async () => {
      if (document.visibilityState !== "visible") return setSvg(""); // never leave a code on a hidden page
      try {
        const res = await callApi("POST /api/v1/events/{slug}/pass-entry-code", { params: { slug: event } });
        if (alive) {
          setSvg(res.qr_svg);
          setError("");
        }
      } catch (err) {
        if (!alive) return;
        setSvg("");
        setError(err instanceof ApiClientError ? err.message : m.buy.genericError);
        if (err instanceof ApiClientError && err.code !== "offline") setOpen(false);
      }
    };
    void load();
    timer.current = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      if (timer.current) clearInterval(timer.current);
      document.removeEventListener("visibilitychange", load);
    };
  }, [open, event]);

  return (
    <div className="live-code">
      {open && svg ? (
        <>
          <div className="ticket__qr" role="img" aria-label={m.myTickets.liveAlt} dangerouslySetInnerHTML={{ __html: svg }} />
          <p className="fineprint">{m.myTickets.liveNote}</p>
        </>
      ) : (
        <button type="button" className="btn" onClick={() => { setError(""); setOpen(true); }} disabled={open}>{m.myTickets.liveShow}</button>
      )}
      {error ? <p className="notice notice--error" role="alert">{error}</p> : null}
      {!open ? <p className="fineprint">{m.myTickets.liveHint}</p> : null}
    </div>
  );
}
