"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type Account } from "@/lib/api";
import { depositLabel, short, time, units } from "@/lib/format";
import { AddressBook, WithdrawForm } from "./AccountWithdrawals";
import { ChainLink } from "./ChainLink";
import { CloseButton } from "./ui";

export function Accounts() {
  const qc = useQueryClient();
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: api.accounts });
  const [selected, setSelected] = useState<number>();
  const [externalId, setExternalId] = useState("");
  const create = useMutation({
    mutationFn: () => api.createAccount(externalId.trim()),
    onSuccess: (a) => {
      setExternalId("");
      setSelected(a.id);
      qc.invalidateQueries({ queryKey: ["accounts"] });
    },
  });

  const list = accounts.data?.accounts ?? [];
  const current = list.find((a) => a.id === selected);

  return (
    <div className={current ? "split" : "stack-v"}>
      <section className="panel">
        <div className="panel-head">
          <h2>계정</h2>
          <span className="count">{list.length}</span>
        </div>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (externalId.trim()) create.mutate();
          }}
        >
          <input
            aria-label="외부 ID"
            placeholder="외부 ID"
            value={externalId}
            onChange={(e) => setExternalId(e.target.value)}
          />
          <button className="btn" disabled={create.isPending}>
            계정 만들기
          </button>
        </form>
        {create.error && <p className="error-text">{create.error.message}</p>}
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>외부 ID</th>
              <th>입금 주소</th>
              <th className="num">HD</th>
            </tr>
          </thead>
          <tbody>
            {list.map((a) => (
              <tr
                key={a.id}
                className={a.id === selected ? "row selected" : "row"}
                onClick={() => setSelected(a.id)}
              >
                <td className="num">{a.id}</td>
                <td>{a.externalId}</td>
                <td className="mono">{short(a.depositAddress, 8)}</td>
                <td className="num">{a.hdIndex}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <p className="empty">계정 없음</p>}
      </section>
      {current && <AccountDetail account={current} onClose={() => setSelected(undefined)} />}
    </div>
  );
}

function AccountDetail({ account, onClose }: { account: Account; onClose: () => void }) {
  const balances = useQuery({
    queryKey: ["balances", account.id],
    queryFn: () => api.balances(account.id),
  });
  const deposits = useQuery({
    queryKey: ["deposits", { accountId: account.id }],
    queryFn: () => api.deposits({ accountId: account.id }),
  });
  return (
    <section className="panel">
      <div className="panel-head">
        <div className="panel-title">
          <h2>{account.externalId}</h2>
          <span className="count">HD {account.hdIndex}</span>
        </div>
        <CloseButton onClick={onClose} />
      </div>
      <dl className="facts">
        <dt>입금 주소</dt>
        <dd>
          <ChainLink kind="address" value={account.depositAddress} copy />
        </dd>
      </dl>
      <h3>잔고</h3>
      <div className="balances">
        {balances.data?.balances.map((b) => (
          <div key={b.asset} className="balance">
            <span>{b.asset}</span>
            <b>{units(b.amount, b.decimals)}</b>
          </div>
        ))}
      </div>
      {balances.data?.balances.length === 0 && <p className="empty">잔고 없음</p>}
      <h3>입금</h3>
      <table>
        <thead>
          <tr>
            <th>자산</th>
            <th className="num">금액</th>
            <th>상태</th>
            <th className="num">블록</th>
            <th>거래</th>
            <th>시각</th>
          </tr>
        </thead>
        <tbody>
          {deposits.data?.deposits.map((d) => (
            <tr key={d.id}>
              <td>{d.asset}</td>
              <td className="num">{units(d.amount, d.decimals)}</td>
              <td>
                <span className={`badge dep-${d.status}`}>{depositLabel[d.status]}</span>
              </td>
              <td className="num">{d.blockNumber}</td>
              <td>
                <ChainLink kind="tx" value={d.txHash} n={8} />
              </td>
              <td className="muted">{time(d.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {deposits.data?.deposits.length === 0 && <p className="empty">입금 없음</p>}
      <AddressBook account={account} />
      <WithdrawForm account={account} />
    </section>
  );
}
