"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { callApi } from "../../api";
import { useRecommendations } from "../../hooks/useRecommendations";
import { m } from "../../messages";
import { EventRow } from "./EventRow";
import type { EventDTO } from "@shared/types";

const SHOWN = 6;

/**
 * "For you" on the home page: the best matches of the signed-in visitor's taste profile.
 * Loaded in the browser (the page is static and the same for everyone); renders nothing for
 * visitors who are not signed in, have no profile, or have no match.
 */
export function ForYou() {
  const picks = useRecommendations();
  const [events, setEvents] = useState<EventDTO[]>([]);
  useEffect(() => {
    if (!picks?.size) return;
    let live = true;
    const slugs = [...picks.keys()].slice(0, SHOWN);
    void Promise.all(slugs.map((slug) => callApi("GET /api/v1/events/{slug}", { params: { slug } }).catch(() => null))).then((found) => {
      if (live) setEvents(found.filter((e): e is EventDTO => e !== null && !e.past));
    });
    return () => {
      live = false;
    };
  }, [picks]);
  if (!picks?.size || !events.length) return null;
  return (
    <section className="section" aria-labelledby="for-you-title">
      <div className="map-head">
        <h2 id="for-you-title" className="label label--accent">{m.forYou.title}</h2>
        <Link href="/account#taste" prefetch={false}>{m.forYou.change} →</Link>
      </div>
      <p className="muted discover-note">{m.forYou.hint}</p>
      <ul className="rows">
        {events.map((e) => (
          <EventRow key={e.slug} event={e} note={(picks.get(e.slug) ?? []).map((r) => m.forYou.reasons[r]).join(" · ")} />
        ))}
      </ul>
    </section>
  );
}
