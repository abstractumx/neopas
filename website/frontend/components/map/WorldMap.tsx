import Link from "next/link";
import { countryName } from "../../availability";
import { fmt, m } from "../../messages";
import { MapZoom } from "./MapZoom";
import type { MapModel, MapRegion, MapVenueDTO, VenueType } from "@shared/types";

/** "Club" or "Festival". */
export function typeBadge(type: VenueType): string {
  return type === "festival" ? m.listing.festivalBadge : m.listing.clubBadge;
}

export function venueLabel(v: MapVenueDTO): string {
  const place = [v.name, v.city].filter(Boolean).join(", ");
  if (v.kind === "discover") return fmt(m.discover.marker, { place });
  return fmt(v.upcoming === 1 ? m.map.markerOne : m.map.markerMany, { place, n: v.upcoming });
}

/** Server-rendered SVG: land outline plus one real link per venue. The full map adds zoom and pan
 *  (MapZoom) on top; the compact one on the home page stays static. */
export function WorldMap({ model, compact = false }: { model: MapModel; compact?: boolean }) {
  const { viewBox: vb, unit: u } = model;
  const content = (
    <>
        <path className="map__land" d={model.landPath} aria-hidden="true" />
        {model.markers.map(({ venue, x, y, r, labelAnchor }) => (
          <a
            key={venue.slug}
            href={venue.href}
            className={`marker${venue.tonight ? " marker--tonight" : ""}${venue.kind === "discover" ? " marker--discover" : ""}`}
            aria-label={venueLabel(venue)}
          >
            {/* scaled by 1/zoom about the marker's own point, so dots and labels keep their size on screen */}
            <g className="marker__body" style={{ transformOrigin: `${x}px ${y}px` }}>
            <circle className="marker__hit" cx={x} cy={y} r={Math.max(r, 12 * u)} />
            <circle className="marker__focus" cx={x} cy={y} r={r + 7 * u} />
            {venue.type === "festival" ? <circle className="marker__ring" cx={x} cy={y} r={r + 3.5 * u} /> : null}
            {venue.pass_accepted ? <circle className="marker__pass" cx={x} cy={y} r={r + 6.5 * u} /> : null}
            <circle className="marker__dot" cx={x} cy={y} r={r} />
            <text
              className="marker__label"
              x={x + (labelAnchor === "end" ? -1 : 1) * (r + 10 * u)}
              y={y + 4 * u}
              fontSize={13 * u}
              strokeWidth={4 * u}
              textAnchor={labelAnchor}
              aria-hidden="true"
            >
              {venue.name}
              {venue.city ? ` · ${venue.city}` : ""}
            </text>
            </g>
          </a>
        ))}
    </>
  );
  if (compact) {
    return (
      <div className="map map--compact">
        <svg className="map__svg" viewBox={`${vb.x} ${vb.y} ${vb.width} ${vb.height}`} role="group" aria-label={m.map.svgLabel}>
          {content}
        </svg>
      </div>
    );
  }
  return (
    <div className="map map--zoom">
      <MapZoom base={vb} label={m.map.svgLabel}>{content}</MapZoom>
    </div>
  );
}

export function MapLegend({ pass, discover }: { pass: boolean; discover: boolean }) {
  return (
    <ul className="map-legend" aria-label={m.map.legend}>
      <li><i className="map-legend__dot" aria-hidden="true" />{m.map.legendClub}</li>
      <li><i className="map-legend__dot map-legend__dot--ring" aria-hidden="true" />{m.map.legendFestival}</li>
      <li><i className="map-legend__dot map-legend__dot--tonight" aria-hidden="true" />{m.map.legendTonight}</li>
      {pass ? <li><i className="map-legend__dot map-legend__dot--pass" aria-hidden="true" />{m.map.legendPass}</li> : null}
      {discover ? <li><i className="map-legend__dot map-legend__dot--discover" aria-hidden="true" />{m.map.legendDiscover}</li> : null}
    </ul>
  );
}

const REGION_LABEL: Record<MapRegion, string> = {
  world: m.map.world,
  europe: m.map.europe,
  americas: m.map.americas,
  "africa-middle-east": m.map.africaMiddleEast,
  "asia-pacific": m.map.asiaPacific,
};

export function RegionNav({ current, regions }: { current: MapRegion; regions: MapRegion[] }) {
  return (
    <nav className="filters__row" aria-label={m.map.regions}>
      {regions.map((r) => (
        <Link key={r} href={r === "world" ? "/map" : `/map/${r}`} className="filter" aria-current={r === current ? "true" : undefined} prefetch={false}>
          {REGION_LABEL[r]}
        </Link>
      ))}
    </nav>
  );
}

/** Text equivalent of the map: every venue with upcoming events, grouped by country. */
export function VenueDirectory({ venues }: { venues: MapVenueDTO[] }) {
  const groups = new Map<string, MapVenueDTO[]>();
  for (const v of venues) {
    const key = v.country ? countryName(v.country) : m.map.noCountry;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(v);
  }
  const sorted = [...groups.entries()].sort(([a], [b]) => (a === m.map.noCountry ? 1 : b === m.map.noCountry ? -1 : a.localeCompare(b)));
  return (
    <div className="directory">
      {sorted.map(([country, list]) => (
        <section key={country} className="directory__group">
          <h3 className="label">{country}</h3>
          <ul>
            {list.sort((a, b) => a.name.localeCompare(b.name)).map((v) => (
              <li key={v.slug}>
                <Link href={v.href} className="directory__item" prefetch={false}>
                  <b>{v.name}</b>
                  <span className="directory__meta">
                    {[v.city, typeBadge(v.type), v.kind === "discover" ? "" : fmt(m.listing.eventsAt, { n: v.upcoming })]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {v.tonight ? <span className="tag tag--tonight">{m.listing.tonightBadge}</span> : null}
                  {v.pass_accepted ? <span className="tag tag--pass">{m.listing.passBadge}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
