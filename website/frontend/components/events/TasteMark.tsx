"use client";
import { useRecommendations } from "../../hooks/useRecommendations";
import { m } from "../../messages";

/**
 * "Matches your taste" on an event row, for a signed-in visitor whose taste profile fits the
 * event. A client island: the row itself is static and the same for everyone.
 */
export function TasteMark({ slug }: { slug: string }) {
  const picks = useRecommendations();
  return picks?.has(slug) ? <span className="tag tag--taste">{m.listing.tasteMatch}</span> : null;
}
