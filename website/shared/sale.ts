// Early birds: which phase of the sale an event is in. One definition, used by the catalogue
// (what is shown), by checkout (what is allowed) and by the browser (to follow the clock
// between two refreshes of a cached page).
import type { SalePhase } from "./types";

type Instant = Date | string | null | undefined;

/**
 * null: the event has no early access, everything is on sale as usual.
 * "upcoming": before `opensAt`, nothing can be bought.
 * "early": from `opensAt` until `publicSaleAt`, only early-bird ticket types, only for the
 *          early-bird list and pass holders.
 * "public": from `publicSaleAt`, every ticket type, everyone who may buy.
 */
export function salePhase(opensAt: Instant, publicSaleAt: Instant, now: Date): SalePhase | null {
  if (opensAt == null || publicSaleAt == null) return null;
  const at = now.getTime();
  if (at < new Date(opensAt).getTime()) return "upcoming";
  return at < new Date(publicSaleAt).getTime() ? "early" : "public";
}

/** Whether the phase lets an eligible account buy a ticket type (seats are a separate question). */
export function typeOnSale(phase: SalePhase | null, earlyBird: boolean): boolean {
  return phase === null || phase === "public" || (phase === "early" && earlyBird);
}
