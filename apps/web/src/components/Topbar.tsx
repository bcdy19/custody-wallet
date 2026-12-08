"use client";

import { useQuery } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { api } from "@/lib/api";
import { findNav } from "@/lib/nav";

const chains: Record<number, { name: string; env: string }> = {
  31337: { name: "Anvil", env: "로컬" },
  11155111: { name: "Sepolia", env: "테스트넷" },
};

export function Topbar() {
  const path = usePathname();
  const nav = findNav(path);
  const health = useQuery({ queryKey: ["health"], queryFn: api.health });
  const chain = health.data ? chains[health.data.chainId] : undefined;

  return (
    <header className="topbar">
      <div className="crumbs">
        {nav && <span className="muted">{nav.group}</span>}
        {nav && <span className="crumb-sep">/</span>}
        <h1>{nav?.item.label ?? ""}</h1>
      </div>
      <div className="status">
        {health.data && !health.error && (
          <>
            <span className="env">
              <i className="dot warn" />
              {chain?.name ?? `체인 ${health.data.chainId}`}
              {chain && <span className="muted">{chain.env}</span>}
            </span>
            <span className="stat">
              <span className="muted">블록</span>
              <b>{BigInt(health.data.block).toLocaleString("en-US")}</b>
            </span>
            <span className="stat">
              <i className="dot ok live" />
              <span className="muted">API</span>
            </span>
          </>
        )}
        {health.error && (
          <span className="stat" title={health.error.message}>
            <i className="dot bad" />
            API 연결 끊김
          </span>
        )}
      </div>
    </header>
  );
}
