import { AppError, notConfigured } from "../errors";
import { safeEqual } from "../security";

/** Checks `Authorization: Bearer <ADMIN_TOKEN>` in constant time. */
export function requireAdmin(authorization: string | null, adminToken: string | undefined): void {
  if (!adminToken) throw notConfigured("ADMIN_TOKEN", "Admin sync");
  const m = /^Bearer\s+(.+)$/i.exec(authorization ?? "");
  if (!m || !safeEqual(m[1].trim(), adminToken)) throw new AppError(401, "unauthorized", "Missing or wrong admin token.");
}
