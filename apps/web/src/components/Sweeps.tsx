"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ChainLink } from "./ChainLink";
import { short, sweepLabel, time, units } from "@/lib/format";

export function Sweeps() {
  const sweeps = useQuery({ queryKey: ["sweeps"], queryFn: api.sweeps });
  const list = sweeps.data?.sweeps ?? [];
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>스윕</h2>
        <span className="count">{list.length}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>ID</th>
            <th>입금 주소</th>
            <th>자산</th>
            <th className="num">금액</th>
            <th>상태</th>
            <th>가스 충전</th>
            <th>모으기</th>
            <th>갱신</th>
          </tr>
        </thead>
        <tbody>
          {list.map((s) => (
            <tr key={s.id}>
              <td className="num">{s.id}</td>
              <td className="mono">{short(s.address)}</td>
              <td>{s.asset}</td>
              <td className="num">{units(s.amount, s.decimals)}</td>
              <td>
                <span className={`badge sw-${s.status}`} title={s.error ?? undefined}>
                  {sweepLabel[s.status]}
                </span>
              </td>
              <td>
                <ChainLink kind="tx" value={s.topupTx} n={8} />
              </td>
              <td>
                <ChainLink kind="tx" value={s.sweepTx} n={8} />
              </td>
              <td className="muted">{time(s.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length === 0 && <p className="empty">스윕 없음</p>}
    </section>
  );
}
