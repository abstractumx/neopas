import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getDb } from "@backend/db";
import { getDiscover } from "@backend/services/discover";
import { DiscoverDetail } from "@frontend/components/events/Discover";
import { m } from "@frontend/messages";
import { isSlug } from "@shared/validation";

export const revalidate = 60;
export const generateStaticParams = async () => [];

const load = cache(async (slug: string) => (isSlug(slug) ? getDiscover(await getDb(), slug) : null));

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const listing = await load((await params).slug);
  return { title: listing ? listing.name : m.discover.notFoundTitle };
}

// An information page only: no buy widget, no pass mark, no price.
export default async function DiscoverListing({ params }: { params: Promise<{ slug: string }> }) {
  const listing = await load((await params).slug);
  if (!listing) notFound();
  return <DiscoverDetail listing={listing} />;
}
