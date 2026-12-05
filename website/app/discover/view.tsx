// Shared by /discover, /discover/region/<region> and /discover/in/<country>.
import { getDb } from "@backend/db";
import { discoverCountries, listDiscover } from "@backend/services/discover";
import { DiscoverFilters, DiscoverList } from "@frontend/components/events/Discover";
import { m } from "@frontend/messages";
import type { MapRegion } from "@shared/types";

export async function DiscoverPage({ region, country }: { region?: Exclude<MapRegion, "world">; country?: string }) {
  const db = await getDb();
  const now = new Date();
  const [{ listings }, countries] = await Promise.all([listDiscover(db, { region, country, limit: 200, now }), discoverCountries(db, now)]);
  return (
    <main id="main" className="page">
      <header className="hero">
        <h1 className="title">{m.discover.title}</h1>
        <p className="muted">{m.discover.intro}</p>
      </header>
      <DiscoverFilters region={region} country={country} countries={countries} />
      <DiscoverList listings={listings} />
    </main>
  );
}
