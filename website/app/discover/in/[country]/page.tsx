import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { m } from "@frontend/messages";
import { DiscoverPage } from "../../view";

export const revalidate = 60;
export const generateStaticParams = async () => [];
export const metadata: Metadata = { title: m.discover.title };

export default async function DiscoverCountry({ params }: { params: Promise<{ country: string }> }) {
  const { country } = await params;
  if (!/^[a-z]{2}$/i.test(country)) notFound();
  return <DiscoverPage country={country.toUpperCase()} />;
}
