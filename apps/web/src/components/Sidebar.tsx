"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/lib/api";
import { short } from "@/lib/format";
import { navGroups } from "@/lib/nav";
import { Icon } from "./Icon";

export function Sidebar() {
  const path = usePathname();
  const withdrawals = useQuery({ queryKey: ["withdrawals"], queryFn: () => api.withdrawals() });
  const safe = useQuery({ queryKey: ["safe"], queryFn: api.safe });
  const counts = {
    review: withdrawals.data?.withdrawals.filter((w) => w.status === "review").length ?? 0,
    signing: safe.data?.queue.filter((t) => t.status === "signing").length ?? 0,
  };
  const info = safe.data;

  return (
    <aside className="sidebar">
      <Link href="/" className="brand">
        <BrandMark />
        <span>custody-wallet</span>
      </Link>
      <nav className="nav">
        {navGroups.map((g) => (
          <div key={g.label} className="nav-group">
            <div className="nav-label">{g.label}</div>
            {g.items.map((i) => {
              const n = i.count ? counts[i.count] : 0;
              return (
                <Link key={i.href} href={i.href} className={path === i.href ? "nav-item active" : "nav-item"}>
                  <Icon name={i.icon} />
                  <span>{i.label}</span>
                  {n > 0 && <em className="nav-count">{n}</em>}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      {info?.address && (
        <Link href="/safe" className="vault-card">
          <div className="vault-row">
            <span>재무 Safe</span>
            <b>{info.deployed ? `${info.threshold} / ${info.owners.length}` : "미배포"}</b>
          </div>
          <div className="mono">{short(info.address, 6)}</div>
        </Link>
      )}
    </aside>
  );
}

function BrandMark() {
  return (
    <svg className="brand-mark" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="7" fill="currentColor" />
      <circle cx="14" cy="14" r="6.5" fill="none" stroke="#fff" strokeWidth="1.6" />
      <circle cx="14" cy="14" r="1.8" fill="#fff" />
      <path d="M14 5.5v2.2M14 20.3v2.2M5.5 14h2.2M20.3 14h2.2" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
