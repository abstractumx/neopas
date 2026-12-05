import type { Metadata } from "next";
import { LegalDraft } from "@frontend/components/layout/Legal";
import { m } from "@frontend/messages";

export const metadata: Metadata = { title: m.legal.termsTitle, robots: { index: false } };

export default function Terms() {
  return <LegalDraft title={m.legal.termsTitle} sections={m.legal.termsSections} />;
}
