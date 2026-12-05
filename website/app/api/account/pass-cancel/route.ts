import { revalidatePath } from "next/cache";
import { passCancelHours } from "@backend/env";
import { cancelPassReservation } from "@backend/services/pass-reservations";
import { formRoute, mustBeSignedIn, seeOther, withQuery } from "../../_auth";

// The "Cancel" buttons on /account (plain form posts).
export const POST = formRoute(
  async ({ db, who, field }) => {
    const { event } = await cancelPassReservation(db, mustBeSignedIn(who), field("event", 200), { cancelHours: passCancelHours() });
    revalidatePath(`/events/${event}`);
    return seeOther("/account?saved=reservation");
  },
  (code) => (code === "auth_required" ? "/login?next=%2Faccount" : withQuery("/account", { error: code })),
);
