"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api, type Asset } from "@/lib/api";
import { depositLabel, short, time, units, withdrawalLabel, won } from "@/lib/format";
import { roleLabel, useWalletRole, type Role } from "@/lib/roles";
import { Kpi } from "./ui";

const roles = (["safe", "deposit", "gas"] as const).map((key) => ({ key, label: roleLabel[key] }));

const ZERO = BigInt(0);
const TEN = BigInt(10);

// Ledger balance in won, floored; null when the asset has no price.
const krw = (amount: bigint, a: Asset | undefined) =>
  a?.krwPrice ? (amount * BigInt(a.krwPrice)) / TEN ** BigInt(a.decimals) : null;

const pct = (part: bigint, whole: bigint) =>
  whole > ZERO ? `${(Number((part * BigInt(1000)) / whole) / 10).toFixed(1)}%` : "-";

export function Overview() {
  const recon = useQuery({ queryKey: ["reconciliation"], queryFn: api.reconciliation });
  const assets = useQuery({ queryKey: ["assets"], queryFn: api.assets });
  const withdrawals = useQuery({ queryKey: ["withdrawals"], queryFn: () => api.withdrawals() });
  const deposits = useQuery({ queryKey: ["deposits", {}], queryFn: () => api.deposits() });
  const safe = useQuery({ queryKey: ["safe"], queryFn: api.safe });

  const bySymbol = new Map(assets.data?.assets.map((a) => [a.symbol, a]));
  const roleOf = useWalletRole();

  // Ledger balances per asset and wallet role.
  const dist = new Map<string, Record<Role, bigint>>();
  for (const r of recon.data?.wallets ?? []) {
    const row = dist.get(r.asset) ?? { safe: ZERO, deposit: ZERO, gas: ZERO };
    row[roleOf(r.account)] += BigInt(r.ledger);
    dist.set(r.asset, row);
  }
  let custodyKrw = ZERO;
  let safeKrw = ZERO;
  let priced = false;
  for (const [symbol, row] of dist) {
    const a = bySymbol.get(symbol);
    const c = krw(row.safe + row.deposit, a);
    if (c === null) continue;
    priced = true;
    custodyKrw += c;
    safeKrw += krw(row.safe, a)!;
  }

  const wds = withdrawals.data?.withdrawals ?? [];
  const review = wds.filter((w) => w.status === "review");
  const reviewKrw = review.reduce((s, w) => s + BigInt(w.krwValue ?? 0), ZERO);
  const queue = safe.data?.queue ?? [];
  const signing = queue.filter((t) => t.status === "signing").length;
  const ready = queue.filter((t) => t.status === "ready" || t.status === "sent").length;
  const off = (recon.data?.wallets ?? []).filter((r) => r.diff !== "0");

  return (
    <>
      <div className="kpis">
        <Kpi
          label="보관 자산"
          value={priced ? won(custodyKrw.toString()) : "-"}
          sub={[...dist]
            .map(([s, r]) => `${units((r.safe + r.deposit).toString(), bySymbol.get(s)?.decimals ?? 18)} ${s}`)
            .join(" · ")}
        />
        <Kpi label="Safe 보관 비율" value={pct(safeKrw, custodyKrw)} sub={`입금 주소 ${pct(custodyKrw - safeKrw, custodyKrw)}`} />
        <Kpi
          label="승인 대기"
          value={String(review.length)}
          sub={review.length ? won(reviewKrw.toString()) : undefined}
          tone={review.length ? "warn" : undefined}
        />
        <Kpi
          label="서명 대기"
          value={String(signing + ready)}
          sub={`서명 중 ${signing} · 실행 대기 ${ready}`}
          tone={signing ? "warn" : undefined}
        />
        <Kpi
          label="대사 불일치"
          value={String(off.length)}
          sub={`지갑 ${new Set((recon.data?.wallets ?? []).map((r) => r.account)).size}개`}
          tone={off.length ? "bad" : "ok"}
        />
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2>자산 분포</h2>
          <div className="legend">
            {roles.map((r) => (
              <span key={r.key}>
                <i className={`swatch ${r.key}`} />
                {r.label}
              </span>
            ))}
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>자산</th>
              <th className="bar-col" />
              {roles.map((r) => (
                <th key={r.key} className="num">
                  {r.label}
                </th>
              ))}
              <th className="num">원화</th>
            </tr>
          </thead>
          <tbody>
            {[...dist].map(([symbol, row]) => {
              const a = bySymbol.get(symbol);
              const d = a?.decimals ?? 18;
              const total = row.safe + row.deposit + row.gas;
              return (
                <tr key={symbol}>
                  <td>
                    <b>{symbol}</b>
                  </td>
                  <td className="bar-col">
                    <div className="stack">
                      {roles.map((r) =>
                        row[r.key] > ZERO ? (
                          <i
                            key={r.key}
                            className={`swatch ${r.key}`}
                            style={{ width: `${Number((row[r.key] * BigInt(10000)) / (total || BigInt(1))) / 100}%` }}
                          />
                        ) : null,
                      )}
                    </div>
                  </td>
                  {roles.map((r) => (
                    <td key={r.key} className="num">
                      {units(row[r.key].toString(), d)}
                    </td>
                  ))}
                  <td className="num">{won(krw(row.safe + row.deposit, a)?.toString() ?? null)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {dist.size === 0 && <p className="empty">원장에 지갑 없음</p>}
      </section>

      <div className="split even">
        <section className="panel">
          <div className="panel-head">
            <h2>최근 입금</h2>
            <Link href="/deposits" className="link">
              전체
            </Link>
          </div>
          <table>
            <tbody>
              {deposits.data?.deposits.slice(0, 6).map((d) => (
                <tr key={d.id}>
                  <td className="mono">{short(d.address)}</td>
                  <td className="num">
                    {units(d.amount, d.decimals)} {d.asset}
                  </td>
                  <td>
                    <span className={`badge dep-${d.status}`}>{depositLabel[d.status]}</span>
                  </td>
                  <td className="muted num">{time(d.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {deposits.data?.deposits.length === 0 && <p className="empty">입금 없음</p>}
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>최근 출금</h2>
            <Link href="/withdrawals" className="link">
              전체
            </Link>
          </div>
          <table>
            <tbody>
              {wds.slice(0, 6).map((w) => (
                <tr key={w.id}>
                  <td className="mono">{short(w.to)}</td>
                  <td className="num">
                    {units(w.amount, w.decimals)} {w.asset}
                  </td>
                  <td>
                    <span className={`badge wd-${w.status}`}>{withdrawalLabel[w.status]}</span>
                  </td>
                  <td className="muted num">{time(w.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {wds.length === 0 && <p className="empty">출금 없음</p>}
        </section>
      </div>
    </>
  );
}
