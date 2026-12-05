import { ownerCookie } from "@backend/services/devboard";
import { formRoute, seeOther } from "../../_auth";

// "Sign out" on /development: this browser forgets the owner's cookie.
export const POST = formRoute(
  async () => seeOther("/development", [ownerCookie(null, process.env.NODE_ENV === "production")]),
  () => "/development",
);
