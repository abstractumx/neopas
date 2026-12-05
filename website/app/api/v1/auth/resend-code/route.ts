import { gone } from "@backend/http";

// Was "e-mail me a new code".
// E-mail accounts closed on 2026-12-05: the site sends no e-mail and signs people in with
// Apple or Google only. Kept because old app builds call it; every request gets 410
// email_accounts_closed.
export const POST = gone("POST /api/v1/auth/resend-code");
