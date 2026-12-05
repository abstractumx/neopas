import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@backend/db";
import { getDiscoverMarkers } from "@backend/services/discover";
import { buildMap, getMapVenues, isMapRegion, MAP_REGIONS } from "@backend/services/map";
import { MapLegend, RegionNav, VenueDirectory, WorldMap } from "@frontend/components/map/WorldMap";
import { m } from "@frontend/messages";

// Same caching as the listing: static, refreshed every 60 s and on admin sync / sales.
export const revalidate = 60;
export const generateStaticParams = async () => MAP_REGIONS.map((r) => ({ region: r === "world" ? [] : [r] }));

export const metadata: Metadata = { title: m.map.title, description: m.map.intro };

export default async function MapPage({ params }: { params: Promise<{ region?: string[] }> }) {
  const segments = (await params).region ?? [];
  const region = segments.length === 0 ? "world" : segments.length === 1 && segments[0] !== "world" ? segments[0] : null;
  if (!isMapRegion(region)) notFound();
  const db = await getDb();
  // Venues we sell first, so their markers are placed first; discover listings are information only.
  const [venues, discover] = await Promise.all([getMapVenues(db), getDiscoverMarkers(db)]);
  return (
    <main id="main" className="page">
      <section className="hero">
        <h1 className="title">{m.map.title}</h1>
      </section>
      <RegionNav current={region} regions={MAP_REGIONS} />
      <WorldMap model={buildMap([...venues, ...discover], region)} />
      <MapLegend pass={venues.some((v) => v.pass_accepted)} discover={discover.length > 0} />
      <section className="section" aria-labelledby="directory-title">
        <h2 id="directory-title" className="heading">{m.map.onSale}</h2>
        {venues.length ? <div className="section"><VenueDirectory venues={venues} /></div> : <p className="muted section">{m.map.empty}</p>}
      </section>
      {discover.length ? (
        <section className="section" aria-labelledby="discover-title">
          <h2 id="discover-title" className="heading">{m.discover.title}</h2>
          <p className="muted">{m.discover.homeNote}</p>
          <div className="section"><VenueDirectory venues={discover} /></div>
        </section>
      ) : null}
    </main>
  );
}
