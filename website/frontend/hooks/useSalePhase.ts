"use client";
import { useEffect, useState } from "react";
import { salePhase } from "@shared/sale";
import type { EarlyAccessDTO, SalePhase } from "@shared/types";

const MAX_TIMER = 2 ** 31 - 1;

/**
 * The sale phase of an event by the browser's clock. The page is static and can be a minute
 * old (or left open across the moment a sale starts), so the phase it was rendered with is
 * only the starting point; a timer moves it on at the next boundary. For display only: what
 * can actually be bought is decided by the server at checkout.
 */
export function useSalePhase(early: EarlyAccessDTO | null): SalePhase | null {
  const [phase, setPhase] = useState<SalePhase | null>(early?.phase ?? null);
  const opensAt = early?.opens_at;
  const publicSaleAt = early?.public_sale_at;
  useEffect(() => {
    if (!opensAt || !publicSaleAt) return setPhase(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const now = new Date();
      const current = salePhase(opensAt, publicSaleAt, now);
      setPhase(current);
      const next = current === "upcoming" ? Date.parse(opensAt) : current === "early" ? Date.parse(publicSaleAt) : null;
      if (next !== null) timer = setTimeout(tick, Math.min(Math.max(0, next - now.getTime()) + 500, MAX_TIMER));
    };
    tick();
    return () => clearTimeout(timer);
  }, [opensAt, publicSaleAt]);
  return phase;
}
