import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getDb } from "@backend/db";
import { getEvent } from "@backend/services/events";
import { countryName, headliner } from "@frontend/availability";
import { BuyWidget } from "@frontend/components/checkout/BuyWidget";
import { Crowd } from "@frontend/components/events/Crowd";
import { EarlyBirdBox } from "@frontend/components/events/EarlyBirdBox";
import { AvailabilityTag, EarlyBirdTag } from "@frontend/components/events/EventRow";
import { MiniPoster } from "@frontend/components/events/MiniPoster";
import { SoundcloudPlayer } from "@frontend/components/events/SoundcloudPlayer";
import { PassReserve } from "@frontend/components/passes/PassReserve";
import { fmt, m } from "@frontend/messages";
import { formatDay, formatInstant } from "@shared/time";
import { isSlug } from "@shared/validation";

export const revalidate = 60;
export const generateStaticParams = async () => [];

const load = cache(async (slug: string) => (isSlug(slug) ? getEvent(await getDb(), slug) : null));

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const event = await load((await params).slug);
  if (!event) return { title: m.event.notFoundTitle };
  return {
    title: `${event.title} · ${event.venue.name}`,
    description: `${event.title}, ${event.venue.name}, ${event.venue.city}. ${formatDay(event.date)}. ${event.lineup}`.slice(0, 200),
  };
}

export default async function EventPage({ params }: { params: Promise<{ slug: string }> }) {
  const event = await load((await params).slug);
  if (!event) notFound();
  const { venue } = event;
  const when = [
    formatDay(event.date),
    event.end_date ? fmt(m.listing.until, { date: formatDay(event.end_date) }) : "",
    event.doors ? `· ${fmt(m.listing.doors, { time: event.doors })}` : "",
  ].filter(Boolean).join(" ");
  const where = [venue.name, venue.address, [venue.city, venue.country && countryName(venue.country)].filter(Boolean).join(", ")]
    .filter(Boolean)
    .join("\n");
  // Early birds: the two moments as text in the venue's time zone, formatted here once (the
  // browser only decides which phase it is, see useSalePhase).
  const dates = event.early_access
    ? { opens: formatInstant(event.early_access.opens_at, venue.timezone), publicSale: formatInstant(event.early_access.public_sale_at, venue.timezone) }
    : undefined;

  return (
    <main id="main" className="page">
      <header className="event-head">
        <Link href="/" className="back">← {m.event.back}</Link>
        <div className="event-head__main">
          <MiniPoster event={event} size="large" caption={`${venue.name} · ${venue.city}`} />
          <div>
            <div className="tags">
              <span className="tag">{venue.type === "festival" ? m.listing.festivalBadge : m.listing.clubBadge}</span>
              {event.tonight ? <span className="tag tag--tonight">{m.listing.tonightBadge}</span> : null}
              {event.pass.accepted ? <span className="tag tag--pass">{m.listing.passBadge}</span> : null}
              <EarlyBirdTag event={event} />
              {event.past ? null : <AvailabilityTag event={event} />}
            </div>
            <h1 className="title">{event.title}</h1>
            <p className="event-head__venue">{venue.name} · {venue.city}</p>
          </div>
        </div>
      </header>

      <div className="event-layout">
        <div className="stack">
          <dl className="facts">
            <div><dt className="label">{m.event.when}</dt><dd>{when}</dd></div>
            <div><dt className="label">{m.event.where}</dt><dd>{where}</dd></div>
            {event.lineup ? <div><dt className="label">{m.event.lineup}</dt><dd>{event.lineup}</dd></div> : null}
            {event.soundcloud_url ? (
              <div>
                <dt className="label">{m.event.listen}</dt>
                <dd><SoundcloudPlayer url={event.soundcloud_url} artist={headliner(event.lineup)} /></dd>
              </div>
            ) : null}
            {event.description ? <div><dt className="label">{m.event.about}</dt><dd>{event.description}</dd></div> : null}
            <Crowd audience={event.audience} />
          </dl>
          <p className="age-note">{event.min_age > 0 ? fmt(m.event.minAge, { age: event.min_age }) : m.event.allAges}</p>
        </div>
        <section className="event-layout__buy" aria-labelledby="tickets-title">
          <h2 id="tickets-title" className="label buy-title">{m.event.tickets}</h2>
          {event.past ? (
            <p className="notice">{m.event.past}</p>
          ) : !event.on_sale ? (
            <p className="notice">{m.event.notOnSale}</p>
          ) : (
            <>
              {dates ? <EarlyBirdBox event={event} opens={dates.opens} publicSale={dates.publicSale} /> : null}
              <BuyWidget event={event} dates={dates} />
            </>
          )}
          {/* Pass holders reserve instead of buying; their state loads in the browser so this page stays static. */}
          {event.pass.accepted && !event.past ? <PassReserve event={event} /> : null}
        </section>
      </div>
    </main>
  );
}
