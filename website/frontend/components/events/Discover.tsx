// "Discover": events this site does not sell. Information and one outbound link, nothing
// that looks like buying. All text comes from web research and is rendered as plain text.
import Link from "next/link";
import { countryName } from "../../availability";
import { fmt, m } from "../../messages";
import { formatDay } from "@shared/time";
import { typeBadge } from "../map/WorldMap";
import type { DiscoverDTO, MapRegion } from "@shared/types";

function dayParts(date: string) {
  const d = new Date(`${date}T12:00:00Z`);
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(d);
  return { weekday: part({ weekday: "short" }), day: part({ day: "numeric", month: "short" }) };
}

const place = (d: DiscoverDTO) => [d.city, d.country && countryName(d.country)].filter(Boolean).join(", ");

export function DiscoverList({ listings }: { listings: DiscoverDTO[] }) {
  if (!listings.length) return <p className="muted section">{m.discover.empty}</p>;
  return (
    <ul className="rows">
      {listings.map((d) => {
        const { weekday, day } = dayParts(d.date);
        return (
          <li key={d.slug}>
            <Link href={d.url} className="row" prefetch={false}>
              <p className="row__date">
                <b>{day}</b>
                {weekday}
              </p>
              <div>
                <h3 className="row__title">{d.name}</h3>
                <p className="row__meta row__lineup">
                  {[d.end_date ? fmt(m.listing.until, { date: formatDay(d.end_date) }) : "", place(d), d.genres].filter(Boolean).join(" · ")}
                </p>
              </div>
              <div className="row__side">
                <span className="tag">{typeBadge(d.type)}</span>
                <span className="tag">{m.discover.official}</span>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

const REGION_NAME: Record<Exclude<MapRegion, "world">, string> = {
  europe: m.map.europe,
  americas: m.map.americas,
  "africa-middle-east": m.map.africaMiddleEast,
  "asia-pacific": m.map.asiaPacific,
};

/** Filters are links to cacheable pages, like the event listing. */
export function DiscoverFilters({ region, country, countries }: { region?: string; country?: string; countries: string[] }) {
  const item = (href: string, on: boolean, label: string) => (
    <Link key={href} href={href} className="filter" aria-current={on ? "true" : undefined} prefetch={false}>{label}</Link>
  );
  return (
    <nav className="filters" aria-label={m.filters.label}>
      <div className="filters__row">
        <span className="filters__name label">{m.discover.region}</span>
        {item("/discover", !region && !country, m.discover.everywhere)}
        {(Object.keys(REGION_NAME) as (keyof typeof REGION_NAME)[]).map((r) => item(`/discover/region/${r}`, region === r, REGION_NAME[r]))}
      </div>
      {countries.length ? (
        <div className="filters__row">
          <span className="filters__name label">{m.filters.country}</span>
          {countries.map((c) => item(`/discover/in/${c.toLowerCase()}`, country === c, countryName(c)))}
        </div>
      ) : null}
    </nav>
  );
}

function host(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export function DiscoverDetail({ listing: d }: { listing: DiscoverDTO }) {
  const when = [formatDay(d.date), d.end_date ? fmt(m.listing.until, { date: formatDay(d.end_date) }) : ""].filter(Boolean).join(" ");
  return (
    <main id="main" className="page page--narrow">
      <header className="event-head">
        <Link href="/discover" className="back">← {m.discover.back}</Link>
        <div className="tags">
          <span className="tag">{typeBadge(d.type)}</span>
        </div>
        <h1 className="title">{d.name}</h1>
        {place(d) ? <p className="event-head__venue">{place(d)}</p> : null}
      </header>
      <div className="stack">
        <dl className="facts">
          <div><dt className="label">{m.event.when}</dt><dd>{when}</dd></div>
          {place(d) ? <div><dt className="label">{m.event.where}</dt><dd>{place(d)}</dd></div> : null}
          {d.genres ? <div><dt className="label">{m.discover.genres}</dt><dd>{d.genres}</dd></div> : null}
        </dl>
        <p className="notice">{m.discover.notSold}</p>
        {d.official_url ? (
          <div>
            {/* Untrusted address: a plain outbound link, never a redirect, with no referrer or opener. */}
            <a className="btn" href={d.official_url} target="_blank" rel="noopener noreferrer nofollow">{m.discover.official} ↗</a>
            <p className="fineprint fineprint--left">{fmt(m.discover.opens, { host: host(d.official_url) })}</p>
          </div>
        ) : null}
        <p className="muted discover-note">
          {m.discover.disclaimer}
          {d.verified_on ? ` ${fmt(m.discover.checked, { date: formatDay(d.verified_on) })}` : ""}
        </p>
      </div>
    </main>
  );
}
