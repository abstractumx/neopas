import Link from "next/link";
import { countryName, fromPrice, headliner } from "../../availability";
import { fmt, m } from "../../messages";
import { EarlyBirdTag } from "./EventRow";
import { MiniPoster } from "./MiniPoster";
import { SoundcloudPlayer } from "./SoundcloudPlayer";
import { formatMoney } from "@shared/money";
import { formatInstant } from "@shared/time";
import type { EventDTO } from "@shared/types";

/** When early birds open (or that they are open) and when the public sale starts, in the venue's time zone. */
export function earlyBirdLine(event: EventDTO): string {
  const early = event.early_access;
  if (!early) return "";
  const tz = event.venue.timezone;
  return [
    early.phase === "upcoming" ? fmt(m.early.opensOn, { date: formatInstant(early.opens_at, tz) }) : early.phase === "early" ? m.early.openNow : "",
    fmt(m.early.publicOn, { date: formatInstant(early.public_sale_at, tz) }),
  ].filter(Boolean).join(" · ");
}

/**
 * Festivals with early birds announced or open, soonest opening first. Server-rendered
 * (it formats instants; see formatInstant), the same for everyone.
 */
export function EarlyBirdList({ events }: { events: EventDTO[] }) {
  return (
    <ul className="rows">
      {events.map((event) => {
        const cheapest = fromPrice(event);
        const place = [event.venue.name, event.venue.city, event.venue.country && countryName(event.venue.country)].filter(Boolean).join(" · ");
        return (
          <li key={event.slug} className="row-item">
            <Link href={event.url} className="row row--poster" prefetch={false}>
              <MiniPoster event={event} />
              <div>
                <h3 className="row__title">{event.title}</h3>
                <p className="row__meta">{place}</p>
                <p className="row__meta">{earlyBirdLine(event)}</p>
              </div>
              <div className="row__side">
                {cheapest ? (
                  <span className="row__price">{fmt(m.listing.from, { price: formatMoney(cheapest.price.amount, cheapest.price.currency) })}</span>
                ) : null}
                <EarlyBirdTag event={event} />
              </div>
            </Link>
            {event.soundcloud_url ? <SoundcloudPlayer url={event.soundcloud_url} artist={headliner(event.lineup)} compact /> : null}
          </li>
        );
      })}
    </ul>
  );
}
