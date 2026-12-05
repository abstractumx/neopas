import type { Metadata } from "next";
import { LegalDraft } from "@frontend/components/layout/Legal";
import { m } from "@frontend/messages";

export const metadata: Metadata = { title: m.legal.privacyTitle, robots: { index: false } };

export default function Privacy() {
  return <LegalDraft title={m.legal.privacyTitle} sections={m.legal.privacySections} />;
}
