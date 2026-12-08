"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ChainLink } from "./ChainLink";
import { api } from "@/lib/api";
import { depositLabel, short, time, units } from "@/lib/format";

const statuses = ["", "pending", "confirmed", "reorged", "reversed"] as const;

export function Deposits() {
  const [status, setStatus] = useState<string>("");
  const deposits = useQuery({
    queryKey: ["deposits", { status }],
    queryFn: () => api.deposits({ status: status || undefined }),
  });
  const list = deposits.data?.deposits ?? [];
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>입금</h2>
        <div className="chips">
          {statuses.map((s) => (
            <button
              key={s}
              className={s === status ? "chip active" : "chip"}
              onClick={() => setStatus(s)}
            >
              {s ? depositLabel[s] : "전체"}
            </button>
          ))}
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>계정</th>
            <th>입금 주소</th>
            <th>자산</th>
            <th className="num">금액</th>
            <th>상태</th>
            <th className="num">블록</th>
            <th>보낸 주소</th>
            <th>거래</th>
            <th>시각</th>
          </tr>
        </thead>
        <tbody>
          {list.map((d) => (
            <tr key={d.id}>
              <td className="num">{d.accountId}</td>
              <td className="mono">{short(d.address)}</td>
              <td>{d.asset}</td>
              <td className="num">{units(d.amount, d.decimals)}</td>
              <td>
                <span className={`badge dep-${d.status}`}>{depositLabel[d.status]}</span>
              </td>
              <td className="num">{d.blockNumber}</td>
              <td className="mono">{short(d.fromAddress)}</td>
              <td>
                <ChainLink kind="tx" value={d.txHash} n={8} />
              </td>
              <td className="muted">{time(d.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length === 0 && <p className="empty">입금 없음</p>}
    </section>
  );
}
