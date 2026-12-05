// Shared by "/" and "/browse/...": loads data through the backend services (the same ones
// the JSON API uses) and hands it to presentational components.
import Link from "next/link";
import { getDb } from "@backend/db";
import { getFacets, listEarlyBirdEvents, listEvents } from "@backend/services/events";
import { getDiscoverMarkers, listDiscover } from "@backend/services/discover";
import { buildMap, getMapVenues } from "@backend/services/map";
import { DiscoverList } from "@frontend/components/events/Discover";
import { EarlyBirdList } from "@frontend/components/events/EarlyBirds";
import { ForYou } from "@frontend/components/events/ForYou";
import { EventList, FilterBar, TonightList } from "@frontend/components/events/Listing";
import { VoiceBuy } from "@frontend/components/checkout/VoiceBuy";
import { WorldMap } from "@frontend/components/map/WorldMap";
import { m } from "@frontend/messages";
import type { BrowseState } from "@shared/browse";

export async function ListingPage({ state }: { state: BrowseState }) {
  const db = await getDb();
  const now = new Date();
  // The unfiltered first page is the home page: only there, early birds and "For you".
  const home = !state.type && !state.country && !state.city && !state.tonight && !state.pass && !state.cursor;
  const [page, facets, tonight, venues, discoverMarkers, discover, earlyBirds] = await Promise.all([
    listEvents(db, { ...state, now }),
    getFacets(db, now),
    listEvents(db, { tonight: true, limit: 12, now }),
    getMapVenues(db, now),
    getDiscoverMarkers(db, now),
    listDiscover(db, { limit: 6, now }),
    home ? listEarlyBirdEvents(db, { now, limit: 4 }) : [],
  ]);
  const map = buildMap([...venues, ...discoverMarkers]);
  return (
    <main id="main" className="page">
      <section className="hero">
        <h1 className="title">{m.site.tagline}</h1>
      </section>
      <VoiceBuy />
      {state.tonight ? null : <TonightList events={tonight.events} />}
      {earlyBirds.length ? (
        <section className="section" aria-labelledby="early-home">
          <div className="map-head">
            <h2 id="early-home" className="label label--accent">{m.early.homeTitle}</h2>
            <Link href="/early-birds" prefetch={false}>{m.early.all} →</Link>
          </div>
          <EarlyBirdList events={earlyBirds} />
        </section>
      ) : null}
      {/* Signed-in visitors with a taste profile: loaded in the browser, so this page stays static. */}
      {home ? <ForYou /> : null}
      {map.markers.length ? (
        <section className="section" aria-labelledby="map-title">
          <div className="map-head">
            <h2 id="map-title" className="label">{m.map.homeTitle}</h2>
            <Link href="/map" prefetch={false}>{m.map.open} →</Link>
          </div>
          <WorldMap model={map} compact />
        </section>
      ) : null}
      {facets.pass ? (
        <p className="pass-teaser">
          {m.passes.teaser} <Link href="/passes" prefetch={false}>{m.passes.teaserLink} →</Link>
        </p>
      ) : null}
      <FilterBar state={state} facets={facets} />
      <h2 className="sr-only">{state.tonight ? m.listing.tonightTitle : m.listing.title}</h2>
      <EventList events={page.events} state={state} nextCursor={page.next_cursor} />
      {/* Always after what is on sale here: events we do not sell, for information. */}
      {discover.listings.length && !state.cursor ? (
        <section className="section" aria-labelledby="discover-home">
          <div className="map-head">
            <h2 id="discover-home" className="label">{m.discover.homeTitle}</h2>
            <Link href="/discover" prefetch={false}>{m.discover.all} →</Link>
          </div>
          <p className="muted discover-note">{m.discover.homeNote}</p>
          <DiscoverList listings={discover.listings} />
        </section>
      ) : null}
    </main>
  );
}
