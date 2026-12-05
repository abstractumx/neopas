import Link from "next/link";
import { countryName } from "../../availability";
import { fmt, m } from "../../messages";
import { EventRow } from "./EventRow";
import { MiniPoster } from "./MiniPoster";
import { browsePath, type BrowseState } from "@shared/browse";
import type { EventDTO, FacetsDTO, VenueDTO } from "@shared/types";

/** A quiet list of what is on tonight, shown above the filters. */
export function TonightList({ events }: { events: EventDTO[] }) {
  if (!events.length) return null;
  return (
    <section className="tonight" aria-labelledby="tonight-title">
      <h2 id="tonight-title" className="label label--accent">{m.listing.tonightTitle}</h2>
      <ul className="tonight__list">
        {events.map((e) => (
          <li key={e.slug}>
            <Link href={e.url} className="tonight__item" prefetch={false}>
              <MiniPoster event={e} size="small" />
              <span className="tonight__text">
                <b>{e.title}</b>
                <span className="tonight__where">{[e.venue.name, e.venue.city, e.doors].filter(Boolean).join(" · ")}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Filter({ href, on, label }: { href: string; on: boolean; label: string }) {
  return (
    <Link href={href} className="filter" aria-current={on ? "true" : undefined} prefetch={false}>
      {label}
    </Link>
  );
}

/** Filters are plain links to cacheable pages: no client JavaScript involved. */
export function FilterBar({ state, facets }: { state: BrowseState; facets: FacetsDTO }) {
  const base: BrowseState = { type: state.type, country: state.country, city: state.city, tonight: state.tonight, pass: state.pass };
  const to = (patch: Partial<BrowseState>) => browsePath({ ...base, ...patch });
  const country = facets.countries.find((c) => c.country === state.country);
  return (
    <nav className="filters" aria-label={m.filters.label}>
      <div className="filters__row">
        <span className="filters__name label">{m.filters.when}</span>
        <Filter href={to({ tonight: false })} on={!state.tonight} label={m.filters.anytime} />
        <Filter href={to({ tonight: true })} on={Boolean(state.tonight)} label={m.filters.tonight} />
      </div>
      <div className="filters__row">
        <span className="filters__name label">{m.filters.type}</span>
        <Filter href={to({ type: undefined })} on={!state.type} label={m.filters.all} />
        <Filter href={to({ type: "club" })} on={state.type === "club"} label={m.filters.clubs} />
        <Filter href={to({ type: "festival" })} on={state.type === "festival"} label={m.filters.festivals} />
      </div>
      {facets.pass || state.pass ? (
        <div className="filters__row">
          <span className="filters__name label">{m.filters.entry}</span>
          <Filter href={to({ pass: false })} on={!state.pass} label={m.filters.anyEntry} />
          <Filter href={to({ pass: true })} on={Boolean(state.pass)} label={m.filters.passOnly} />
        </div>
      ) : null}
      {facets.countries.length ? (
        <div className="filters__row">
          <span className="filters__name label">{m.filters.country}</span>
          <Filter href={to({ country: undefined, city: undefined })} on={!state.country} label={m.filters.anywhere} />
          {facets.countries.map((c) => (
            <Filter key={c.country} href={to({ country: c.country, city: undefined })} on={state.country === c.country} label={countryName(c.country)} />
          ))}
        </div>
      ) : null}
      {country && country.cities.length ? (
        <div className="filters__row">
          <span className="filters__name label">{m.filters.city}</span>
          <Filter href={to({ city: undefined })} on={!state.city} label={m.filters.allCities} />
          {country.cities.map((city) => (
            <Filter key={city} href={to({ city })} on={state.city?.toLowerCase() === city.toLowerCase()} label={city} />
          ))}
        </div>
      ) : null}
    </nav>
  );
}

function groupByVenue(events: EventDTO[]): { venue: VenueDTO; events: EventDTO[] }[] {
  const groups = new Map<string, { venue: VenueDTO; events: EventDTO[] }>();
  for (const e of events) {
    if (!groups.has(e.venue.slug)) groups.set(e.venue.slug, { venue: e.venue, events: [] });
    groups.get(e.venue.slug)!.events.push(e);
  }
  return [...groups.values()];
}

export function EventList({ events, state, nextCursor }: { events: EventDTO[]; state: BrowseState; nextCursor: string | null }) {
  if (!events.length) {
    return (
      <div className="center">
        <p className="heading">{m.listing.empty}</p>
        <p className="muted">{m.listing.emptyHint}</p>
        <p><Link href="/" className="btn">{m.listing.clear}</Link></p>
      </div>
    );
  }
  return (
    <>
      {groupByVenue(events).map(({ venue, events: list }) => (
        <section key={venue.slug} className="venue" aria-labelledby={`venue-${venue.slug}`}>
          <div className="venue__head">
            <h3 id={`venue-${venue.slug}`} className="venue__name">{venue.name}</h3>
            <span className="venue__place">
              {[venue.city, venue.country && countryName(venue.country)].filter(Boolean).join(", ")}
            </span>
            <span className="tag">{venue.type === "festival" ? m.listing.festivalBadge : m.listing.clubBadge}</span>
            {venue.pass_accepted ? <span className="tag tag--pass">{m.listing.passBadge}</span> : null}
            <span className="sr-only">{fmt(m.listing.eventsAt, { n: list.length })}</span>
          </div>
          <ul className="rows">
            {list.map((e) => <EventRow key={e.slug} event={e} />)}
          </ul>
        </section>
      ))}
      {nextCursor ? (
        <div className="pager">
          <Link href={browsePath({ ...state, cursor: nextCursor })} className="btn" prefetch={false}>{m.listing.more}</Link>
        </div>
      ) : null}
    </>
  );
}
