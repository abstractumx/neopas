"use client";
import { useAccount } from "../../hooks/useAccount";
import { AccountGate } from "../account/AccountGate";

/** Under the plans on /passes: what is missing before this visitor can buy one. */
export function PassBuyGate() {
  const { problem } = useAccount();
  return problem ? <AccountGate problem={problem} purpose="pass" returnTo="/passes" /> : null;
}
