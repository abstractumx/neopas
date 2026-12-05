import type { Metadata } from "next";
import { getDb } from "@backend/db";
import { passCancelHours } from "@backend/env";
import { getPassOffer } from "@backend/services/passes";
import { PassPlans } from "@frontend/components/passes/Passes";
import { m } from "@frontend/messages";

// Static like the listing: refreshed every 60 s and on every admin sync.
export const revalidate = 60;
export const metadata: Metadata = { title: m.passes.title, description: m.passes.intro };

export default async function PassesPage() {
  const offer = await getPassOffer(await getDb(), { cancelHours: passCancelHours() });
  return (
    <main id="main" className="page">
      <header className="hero">
        <h1 className="title">{m.passes.title}</h1>
        <p className="muted">{m.passes.intro}</p>
      </header>
      <PassPlans offer={offer} />
    </main>
  );
}
