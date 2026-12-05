import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isMapRegion } from "@backend/services/map";
import { m } from "@frontend/messages";
import { DiscoverPage } from "../../view";

export const revalidate = 60;
export const generateStaticParams = async () => [];
export const metadata: Metadata = { title: m.discover.title };

export default async function DiscoverRegion({ params }: { params: Promise<{ region: string }> }) {
  const { region } = await params;
  if (!isMapRegion(region) || region === "world") notFound();
  return <DiscoverPage region={region} />;
}
