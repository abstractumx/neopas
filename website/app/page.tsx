import { ListingPage } from "./listing";

// Statically rendered, refreshed at most every 60 s, and on demand by admin sync / the webhook.
export const revalidate = 60;

export default function Home() {
  return <ListingPage state={{}} />;
}
