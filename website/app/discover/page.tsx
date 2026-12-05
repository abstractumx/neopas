import type { Metadata } from "next";
import { m } from "@frontend/messages";
import { DiscoverPage } from "./view";

// Same caching as the listing: static, refreshed every 60 s and by admin sync.
export const revalidate = 60;
export const metadata: Metadata = { title: m.discover.title, description: m.discover.intro };

export default function Discover() {
  return <DiscoverPage />;
}
