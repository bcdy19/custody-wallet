"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { units } from "@/lib/format";
import { roleLabel, useWalletRole } from "@/lib/roles";
import { ChainLink } from "./ChainLink";

export function WalletsView() {
  const wallets = useQuery({ queryKey: ["wallets"], queryFn: api.wallets });
  const recon = useQuery({ queryKey: ["reconciliation"], queryFn: api.reconciliation });
  const assets = useQuery({ queryKey: ["assets"], queryFn: api.assets });
  const decimals = new Map(assets.data?.assets.map((a) => [a.symbol, a.decimals]));
  const roleOf = useWalletRole();
  const role = (account: string) => roleLabel[roleOf(account)];
  const order = [roleLabel.safe, roleLabel.gas, roleLabel.deposit];
  const rows = [...(recon.data?.wallets ?? [])].sort(
    (a, b) => order.indexOf(role(a.account)) - order.indexOf(role(b.account)),
  );
  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <h2>운영 지갑</h2>
          {wallets.data && !wallets.data.sweeping && <span className="badge sw-failed">스윕 꺼짐</span>}
        </div>
        <dl className="facts">
          <dt>재무 Safe</dt>
          <dd>
            <ChainLink kind="address" value={wallets.data?.treasury ?? null} copy />
          </dd>
          <dt>가스 지갑</dt>
          <dd>
            <ChainLink kind="address" value={wallets.data?.gas ?? null} copy />
          </dd>
        </dl>
        <GasFunding />
      </section>
      <section className="panel">
        <div className="panel-head">
          <h2>원장과 체인 잔고</h2>
          <span className={rows.some((r) => r.diff !== "0") ? "badge sw-failed" : "badge sw-done"}>
            불일치 {rows.filter((r) => r.diff !== "0").length}
          </span>
        </div>
        <table>
          <thead>
            <tr>
              <th>지갑</th>
              <th>주소</th>
              <th>자산</th>
              <th className="num">원장</th>
              <th className="num">체인</th>
              <th className="num">차이</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const d = decimals.get(r.asset) ?? 18;
              return (
                <tr key={`${r.account}-${r.asset}`} className={r.diff !== "0" ? "row off" : "row"}>
                  <td>{role(r.account)}</td>
                  <td className="mono">{r.account.slice("wallet:".length)}</td>
                  <td>{r.asset}</td>
                  <td className="num">{units(r.ledger, d)}</td>
                  <td className="num">{units(r.chain, d)}</td>
                  <td className="num">{r.diff === "0" ? "0" : units(r.diff, d)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="empty">원장에 지갑 없음</p>}
      </section>
    </>
  );
}

function GasFunding() {
  const qc = useQueryClient();
  const [txHash, setTxHash] = useState("");
  const record = useMutation({
    mutationFn: () => api.recordGasFunding(txHash.trim()),
    onSuccess: () => {
      setTxHash("");
      qc.invalidateQueries({ queryKey: ["reconciliation"] });
    },
  });
  return (
    <>
      <h3>가스 충전 기록</h3>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (txHash.trim()) record.mutate();
        }}
      >
        <input aria-label="충전 거래 해시" placeholder="거래 해시" value={txHash} onChange={(e) => setTxHash(e.target.value)} />
        <button className="btn" disabled={record.isPending}>
          기록
        </button>
      </form>
      {record.error && <p className="error-text">{record.error.message}</p>}
      {record.data && <p className="result">{units(record.data.amount, 18)} ETH</p>}
    </>
  );
}
