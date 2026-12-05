import { notFound } from "next/navigation";
import { ListingPage } from "../../listing";
import { parseBrowsePath } from "@shared/browse";

// Each filter combination is its own cached page, rendered on first visit.
export const revalidate = 60;
export const generateStaticParams = async () => [];

export default async function Browse({ params }: { params: Promise<{ f: string[] }> }) {
  const state = parseBrowsePath((await params).f);
  if (!state) notFound();
  return <ListingPage state={state} />;
}
