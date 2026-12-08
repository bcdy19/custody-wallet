"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

export type Role = "safe" | "deposit" | "gas";
export const roleLabel: Record<Role, string> = { safe: "재무 Safe", deposit: "입금 주소", gas: "가스 지갑" };

// Which of the service's wallets a ledger account `wallet:<address>` is. Deposit addresses come from
// the accounts, so a wallet the API does not name (the gas wallet without the master key) is not
// counted as customer money.
export function useWalletRole() {
  const wallets = useQuery({ queryKey: ["wallets"], queryFn: api.wallets });
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: api.accounts });
  const deposits = new Set(accounts.data?.accounts.map((a) => a.depositAddress.toLowerCase()));
  return (account: string): Role => {
    const addr = account.slice("wallet:".length).toLowerCase();
    if (addr === wallets.data?.treasury?.toLowerCase()) return "safe";
    if (deposits.has(addr)) return "deposit";
    return "gas";
  };
}
