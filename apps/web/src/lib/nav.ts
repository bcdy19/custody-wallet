import type { IconName } from "@/components/Icon";

export interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  count?: "review" | "signing";
}

export const navGroups: { label: string; items: NavItem[] }[] = [
  {
    label: "운영",
    items: [
      { href: "/", label: "개요", icon: "overview" },
      { href: "/accounts", label: "계정", icon: "accounts" },
      { href: "/deposits", label: "입금", icon: "deposit" },
      { href: "/sweeps", label: "스윕", icon: "sweep" },
      { href: "/withdrawals", label: "출금", icon: "withdraw", count: "review" },
    ],
  },
  {
    label: "재무",
    items: [
      { href: "/safe", label: "재무 Safe", icon: "safe", count: "signing" },
      { href: "/wallets", label: "지갑·대사", icon: "wallet" },
    ],
  },
  {
    label: "통제",
    items: [{ href: "/policy", label: "출금 정책", icon: "policy" }],
  },
];

export function findNav(path: string) {
  for (const g of navGroups) {
    const item = g.items.find((i) => i.href === path);
    if (item) return { group: g.label, item };
  }
  return undefined;
}
