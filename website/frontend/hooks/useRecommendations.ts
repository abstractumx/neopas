"use client";
import { useEffect, useState } from "react";
import { callApi } from "../api";
import { useSignedIn } from "./useSignedIn";
import type { RecommendationReason } from "@shared/types";

export type Picks = ReadonlyMap<string, RecommendationReason[]>;

// One request per page load, shared by the "For you" block and every "Matches your taste" mark.
let pending: Promise<Picks> | undefined;
const NONE: Picks = new Map();

/** After the taste profile changes: the next page asks again. */
export function forgetRecommendations(): void {
  pending = undefined;
}

/**
 * The events that fit the signed-in visitor's taste profile, in the server's order (best
 * first), with the reasons. Undefined until known; empty for visitors without a profile.
 * Fetched in the browser so that listing pages stay static and the same for everyone.
 */
export function useRecommendations(): Picks | undefined {
  const hinted = useSignedIn();
  const [picks, setPicks] = useState<Picks | undefined>(undefined);
  useEffect(() => {
    if (!hinted) return;
    let live = true;
    pending ??= callApi("GET /api/v1/me/recommendations")
      .then((r): Picks => new Map(r.events.map((e) => [e.slug, e.reasons])))
      .catch(() => NONE);
    void pending.then((p) => live && setPicks(p));
    return () => {
      live = false;
    };
  }, [hinted]);
  return hinted ? picks : NONE;
}
