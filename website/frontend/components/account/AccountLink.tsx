"use client";
import Link from "next/link";
import { useSignedIn } from "../../hooks/useSignedIn";
import { m } from "../../messages";

/** The only session-dependent piece of the header: a tiny client island, so pages stay cacheable. */
export function AccountLink() {
  const signedIn = useSignedIn();
  return (
    <Link href={signedIn ? "/account" : "/login"} prefetch={false} className="account-link">
      {signedIn ? m.account.nav : m.auth.signIn}
    </Link>
  );
}
