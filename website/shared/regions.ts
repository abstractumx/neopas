// Which region a coordinate belongs to. One ordered list of boxes, first match wins, and
// anything left over is Europe, so every coordinate has exactly one region. The same list is
// turned into SQL for the Discover filter (backend/services/discover.ts).
import type { MapRegion } from "./types";

export type Region = Exclude<MapRegion, "world">;

export const REGION_IDS: Region[] = ["europe", "americas", "africa-middle-east", "asia-pacific"];

/** west <= longitude < east and south <= latitude < north, in degrees. */
export interface RegionBox {
  region: Region;
  west: number;
  east: number;
  south: number;
  north: number;
}

const box = (region: Region, west: number, east: number, south: number, north: number): RegionBox => ({ region, west, east, south, north });
const below = (west: number, east: number, north: number) => box("africa-middle-east", west, east, -91, north);

export const REGION_BOXES: RegionBox[] = [
  // The Americas end in the mid-Atlantic: Greenland and Hawaii in, the Azores and Iceland out.
  box("americas", -181, -32, -91, 91),
  // Asia-Pacific starts at 60°E (the Urals, Pakistan, the Maldives) ...
  box("asia-pacific", 60, 181, -91, 91),
  // ... plus Central Asia east of the Caspian.
  box("asia-pacific", 50.5, 60, 37.6, 51),

  // Parts of European countries that lie south or east of the lines below.
  box("europe", -18.5, -13.3, 27.5, 33.3), // Canary Islands, Madeira
  box("europe", 32.2, 34.65, 34.5, 35.75), // Cyprus
  box("europe", 26, 27.36, 34, 36.93), // Karpathos, Kos, southern Dodecanese
  box("europe", 27.36, 28.3, 34, 36.5), // Rhodes
  box("europe", 26, 26.98, 36.93, 37.83), // Kalymnos, Leros, Patmos, Samos
  box("europe", 26, 26.17, 37.83, 38.62), // Chios
  box("europe", 26, 26.62, 38.95, 39.4), // Lesbos

  // Africa and the Middle East: everything south of a stepped line through the Strait of
  // Gibraltar and the Mediterranean, then north of Turkey and along the Greater Caucasus.
  below(-32, -1, 35.95), // Morocco, Ceuta; Tarifa and Gibraltar stay in Europe
  below(-1, 11.5, 37.5), // Algeria, Tunisia
  below(11.5, 19, 35.2), // Libya; Malta, Lampedusa and Sicily stay in Europe
  below(19, 26, 34), // Libya, Egypt; Crete stays in Europe
  below(26, 26.55, 40.7), // Turkey's Aegean coast and the Dardanelles
  below(26.55, 28.1, 42), // Turkish Thrace, Istanbul
  below(28.1, 39.9, 42.2), // Turkey, the Levant, Arabia, East Africa
  below(39.9, 43.5, 43.4), // Georgia
  below(43.5, 46.5, 42.75), // Georgia, Armenia
  below(46.5, 60, 41.9), // Azerbaijan, Iran, the Gulf
];

export function regionOf(latitude: number, longitude: number): Region {
  for (const b of REGION_BOXES) {
    if (longitude >= b.west && longitude < b.east && latitude >= b.south && latitude < b.north) return b.region;
  }
  return "europe";
}
