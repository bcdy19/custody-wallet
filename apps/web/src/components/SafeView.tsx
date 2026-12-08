"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Address } from "viem";
import { useConnect, useConnection, useConnectors, useDisconnect, useSignTypedData } from "wagmi";
import { api, type SafeTx } from "@/lib/api";
import { kindLabel, safeTxLabel, time } from "@/lib/format";
import { ChainLink } from "./ChainLink";
import { Sigs } from "./ui";

const UINTS = ["value", "safeTxGas", "baseGas", "gasPrice", "nonce"];

export function SafeView() {
  const qc = useQueryClient();
  const safe = useQuery({ queryKey: ["safe"], queryFn: api.safe });
  const conn = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const signTyped = useSignTypedData();
  const [chosen, setChosen] = useState<Address>();

  const signer = conn.addresses?.includes(chosen as Address) ? chosen : conn.address;
  const owners = (safe.data?.owners ?? []).map((o) => o.toLowerCase());
  const isOwner = !!signer && owners.includes(signer.toLowerCase());

  const sign = useMutation({
    mutationFn: async (id: number) => {
      const t = await api.safeTx(id);
      const message = Object.fromEntries(
        Object.entries(t.typedData.message).map(([k, v]) => [k, UINTS.includes(k) ? BigInt(v) : v]),
      );
      const signature = await signTyped.mutateAsync({
        account: signer,
        domain: t.typedData.domain,
        types: t.typedData.types,
        primaryType: "SafeTx",
        message,
      });
      return api.addSignature(id, signature);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["safe"] }),
  });

  const info = safe.data;
  const queue = info?.queue ?? [];
  const open = queue.filter((t) => t.status !== "executed" && t.status !== "replaced");

  return (
    <>
      <div className="split side">
        <section className="panel">
          <div className="panel-head">
            <div className="panel-title">
              <h2>재무 Safe</h2>
              {info && (
                <span className={info.deployed ? "badge sw-done" : "badge sw-failed"}>
                  {info.deployed ? "배포됨" : "배포 안 됨"}
                </span>
              )}
            </div>
          </div>
          {info?.deployed && (
            <div className="balances">
              <div className="balance">
                <span>서명 기준</span>
                <b>
                  {info.threshold} / {info.owners.length}
                </b>
              </div>
              <div className="balance">
                <span>논스</span>
                <b>{info.nonce}</b>
              </div>
              <div className="balance">
                <span>서명 대기</span>
                <b>{open.length}</b>
              </div>
            </div>
          )}
          <h3>구성</h3>
          <dl className="facts">
            <dt>주소</dt>
            <dd>
              <ChainLink kind="address" value={info?.address ?? null} copy />
            </dd>
            <dt>소유자</dt>
            <dd className="owners">
              {info?.owners.map((o) => (
                <span key={o} className="owner">
                  <ChainLink kind="address" value={o} copy />
                  {signer?.toLowerCase() === o.toLowerCase() && <span className="tag">연결됨</span>}
                </span>
              ))}
            </dd>
          </dl>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>서명 지갑</h2>
            {conn.isConnected && (
              <button className="btn secondary" onClick={() => disconnect.mutate()}>
                연결 해제
              </button>
            )}
          </div>
          {!conn.isConnected && (
            <div className="actions">
              {connectors.map((c) => (
                <button
                  key={c.uid}
                  className={c.type === "mock" ? "btn secondary" : "btn"}
                  onClick={() => connect.mutate({ connector: c })}
                >
                  {c.type === "mock" ? "Anvil 개발 계정" : "브라우저 지갑"}
                </button>
              ))}
            </div>
          )}
          {conn.isConnected && (
            <div className="actions">
              {(conn.addresses?.length ?? 0) > 1 ? (
                <select aria-label="서명 계정" value={signer} onChange={(e) => setChosen(e.target.value as Address)}>
                  {conn.addresses!.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="mono">{signer}</span>
              )}
              {!isOwner && <span className="badge sw-failed">소유자 아님</span>}
            </div>
          )}
          {connect.error && <p className="error-text">{connect.error.message.split("\n")[0]}</p>}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2>대기열</h2>
          <span className="count">{open.length}</span>
        </div>
        {sign.error && <p className="error-text">{sign.error.message.split("\n")[0]}</p>}
        <table>
          <thead>
            <tr>
              <th className="num">논스</th>
              <th>종류</th>
              <th className="num">출금</th>
              <th>상태</th>
              <th>서명</th>
              <th>실행 거래</th>
              <th>오류</th>
              <th>생성</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {queue.map((t) => (
              <QueueRow
                key={t.id}
                t={t}
                threshold={info?.threshold ?? 0}
                canSign={
                  isOwner &&
                  (t.status === "signing" || t.status === "ready") &&
                  !t.signatures.some((s) => s.signer === signer?.toLowerCase())
                }
                signing={sign.isPending && sign.variables === t.id}
                onSign={() => sign.mutate(t.id)}
              />
            ))}
          </tbody>
        </table>
        {queue.length === 0 && <p className="empty">거래 없음</p>}
      </section>
    </>
  );
}

function QueueRow(props: {
  t: SafeTx;
  threshold: number;
  canSign: boolean;
  signing: boolean;
  onSign: () => void;
}) {
  const { t } = props;
  return (
    <tr className={t.status === "replaced" ? "faded" : undefined}>
      <td className="num">{t.nonce}</td>
      <td>{kindLabel[t.kind]}</td>
      <td className="num">{t.withdrawalId ?? "-"}</td>
      <td>
        <span className={`badge stx-${t.status}`}>{safeTxLabel[t.status]}</span>
      </td>
      <td title={t.signatures.map((s) => s.signer).join("\n")}>
        <Sigs n={t.signatures.length} m={props.threshold} />
      </td>
      <td>
        <ChainLink kind="tx" value={t.execTx} n={8} />
      </td>
      <td className="error-cell">{t.error ?? ""}</td>
      <td className="muted">{time(t.createdAt)}</td>
      <td>
        {props.canSign && (
          <button className="btn small" disabled={props.signing} onClick={props.onSign}>
            서명
          </button>
        )}
      </td>
    </tr>
  );
}
