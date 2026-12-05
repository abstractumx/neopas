import Link from "next/link";
import { eventAvailability, fromPrice, headliner } from "../../availability";
import { fmt, m } from "../../messages";
import { MiniPoster } from "./MiniPoster";
import { SoundcloudPlayer } from "./SoundcloudPlayer";
import { TasteMark } from "./TasteMark";
import { formatMoney } from "@shared/money";
import { formatDay } from "@shared/time";
import type { EventDTO } from "@shared/types";

export function dayParts(date: string) {
  const d = new Date(`${date}T12:00:00Z`);
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(d);
  return { weekday: part({ weekday: "short" }), day: part({ day: "numeric", month: "short" }) };
}

export function AvailabilityTag({ event }: { event: EventDTO }) {
  if (!event.on_sale) return <span className="tag">{m.listing.notOnSale}</span>;
  const state = eventAvailability(event);
  if (state === "soldout") return <span className="tag tag--soldout">{m.listing.soldOut}</span>;
  if (state === "low") {
    const left = event.ticket_types.reduce((n, t) => n + t.remaining, 0);
    return <span className="tag tag--low">{left <= 99 ? fmt(m.listing.low, { n: left }) : m.listing.sellingFast}</span>;
  }
  return null;
}

/** Early birds: announced, or open to the event's list. Nothing once the public sale has started. */
export function EarlyBirdTag({ event }: { event: EventDTO }) {
  const phase = event.past ? null : event.early_access?.phase;
  if (phase !== "upcoming" && phase !== "early") return null;
  return <span className="tag tag--early">{phase === "upcoming" ? m.listing.earlySoon : m.listing.earlyOpen}</span>;
}

/**
 * One event as a hairline row: mini poster (with the date), title, details, price, and under it
 * the headliner's track when there is one (outside the link, so pressing play does not open the
 * event). `note` replaces the "Matches your taste" mark (a small client island that asks once per
 * page) with a given text.
 */
export function EventRow({ event, note }: { event: EventDTO; note?: string }) {
  const cheapest = fromPrice(event);
  const soldOut = event.on_sale && eventAvailability(event) === "soldout";
  const meta = [
    event.end_date ? fmt(m.listing.until, { date: formatDay(event.end_date) }) : "",
    event.doors ? fmt(m.listing.doors, { time: event.doors }) : "",
    event.lineup,
  ].filter(Boolean).join(" · ");
  return (
    <li className="row-item">
      <Link href={event.url} className={`row row--poster${soldOut ? " row--soldout" : ""}`} prefetch={false}>
        <MiniPoster event={event} />
        <div>
          <h4 className="row__title">{event.title}</h4>
          {meta ? <p className="row__meta row__lineup">{meta}</p> : null}
        </div>
        <div className="row__side">
          {cheapest ? (
            <span className="row__price">{fmt(m.listing.from, { price: formatMoney(cheapest.price.amount, cheapest.price.currency) })}</span>
          ) : null}
          {event.tonight ? <span className="tag tag--tonight">{m.listing.tonightBadge}</span> : null}
          {event.pass.accepted ? <span className="tag tag--pass">{m.listing.passBadge}</span> : null}
          <EarlyBirdTag event={event} />
          <AvailabilityTag event={event} />
          {note === undefined ? <TasteMark slug={event.slug} /> : note ? <span className="tag tag--taste">{note}</span> : null}
        </div>
      </Link>
      {event.soundcloud_url ? <SoundcloudPlayer url={event.soundcloud_url} artist={headliner(event.lineup)} compact /> : null}
    </li>
  );
}
