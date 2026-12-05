import type { EventDTO, TicketTypeDTO } from "@shared/types";

export type Availability = "available" | "low" | "soldout";

/** "Low" means few seats in absolute terms or under a tenth of the capacity. */
export function typeAvailability(t: TicketTypeDTO): Availability {
  if (t.remaining <= 0) return "soldout";
  if (t.remaining <= 20 || t.remaining <= t.capacity * 0.1) return "low";
  return "available";
}

export function eventAvailability(e: EventDTO): Availability {
  const states = e.ticket_types.map(typeAvailability);
  if (!states.length || states.every((s) => s === "soldout")) return "soldout";
  if (states.every((s) => s !== "available")) return "low";
  return "available";
}

/**
 * Cheapest ticket that can be bought now; failing that (early birds not open yet) the
 * cheapest with seats; failing that (sold out) the cheapest overall.
 */
export function fromPrice(e: EventDTO): TicketTypeDTO | undefined {
  const seats = e.ticket_types.filter((t) => t.remaining > 0);
  const onSale = seats.filter((t) => t.on_sale);
  const open = onSale.length ? onSale : seats;
  return (open.length ? open : e.ticket_types).reduce<TicketTypeDTO | undefined>(
    (min, t) => (!min || t.price.amount < min.price.amount ? t : min),
    undefined,
  );
}

export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The night's main artist: the first name of the line-up ("A, B b2b C" -> "A"); "" when there is no line-up. */
export function headliner(lineup: string): string {
  return lineup.split(/[,\n·]/)[0]?.trim() ?? "";
}
