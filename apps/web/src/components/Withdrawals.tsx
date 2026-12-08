"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { api, type Withdrawal } from "@/lib/api";
import {
  kindLabel,
  outcomeLabel,
  ruleLabel,
  safeTxLabel,
  short,
  time,
  units,
  withdrawalLabel,
  won,
} from "@/lib/format";
import { ChainLink } from "./ChainLink";
import { CloseButton, Sigs, Stepper, type Step } from "./ui";

const filters = ["", "review", "queued", "cancelling", "done", "rejected", "cancelled"];

export const blocked = (w: Withdrawal) =>
  w.checks.filter((c) => c.outcome === "fail" || c.outcome === "flag").map((c) => ruleLabel[c.rule] ?? c.rule);

// Where a withdrawal stands, from request to execution on the Safe.
function steps(w: Withdrawal, threshold: number): Step[] {
  const failed = w.checks.filter((c) => c.outcome === "fail");
  const flagged = w.checks.some((c) => c.outcome === "flag");
  const out: Step[] = [{ label: "요청", state: "done", meta: time(w.createdAt) }];
  if (failed.length) {
    out.push({ label: "정책 검사", state: "failed", meta: failed.map((c) => ruleLabel[c.rule] ?? c.rule).join(", ") });
    return [...out, { label: "Safe 서명", state: "todo" }, { label: "실행", state: "todo" }];
  }
  out.push({ label: "정책 검사", state: "done", meta: `${w.checks.length}개 규칙` });
  if (flagged) {
    const state = w.status === "review" ? "current" : w.status === "rejected" ? "failed" : "done";
    out.push({ label: "운영자 검토", state, meta: state === "current" ? "대기" : (w.reason ?? undefined) });
  }
  if (w.status === "review" || w.status === "rejected")
    return [...out, { label: "Safe 서명", state: "todo" }, { label: "실행", state: "todo" }];
  if (w.status === "cancelling" || w.status === "cancelled")
    return [...out, { label: "취소", state: w.status === "cancelled" ? "done" : "current", meta: w.reason ?? undefined }];
  const t = w.safeTx;
  const sigs = `${t?.signatures.length ?? 0} / ${threshold}`;
  const signed = w.status === "done" || (t && t.status !== "signing");
  out.push({ label: "Safe 서명", state: signed ? "done" : "current", meta: sigs });
  out.push({
    label: "실행",
    state: w.status === "done" ? "done" : signed ? "current" : "todo",
    meta: w.status === "done" ? time(w.updatedAt) : t?.status === "sent" ? "전송됨" : undefined,
  });
  return out;
}

export function Withdrawals() {
  const list = useQuery({ queryKey: ["withdrawals"], queryFn: () => api.withdrawals() });
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<number>();
  const rows = (list.data?.withdrawals ?? []).filter((w) => !status || w.status === status);
  const current = list.data?.withdrawals.find((w) => w.id === selected);

  return (
    <div className={current ? "split" : "stack-v"}>
      <section className="panel">
        <div className="panel-head">
          <h2>출금</h2>
          <span className="count">{rows.length}</span>
        </div>
        <div className="chips">
          {filters.map((f) => (
            <button key={f} className={f === status ? "chip active" : "chip"} onClick={() => setStatus(f)}>
              {f ? withdrawalLabel[f] : "전체"}
            </button>
          ))}
        </div>
        <WithdrawalTable rows={rows} selected={selected} onSelect={setSelected} compact={!!current} />
      </section>
      {current && <WithdrawalDetail w={current} onClose={() => setSelected(undefined)} />}
    </div>
  );
}

export function WithdrawalTable(props: {
  rows: Withdrawal[];
  selected?: number;
  onSelect?: (id: number) => void;
  compact?: boolean;
}) {
  const wide = !props.compact;
  return (
    <>
      <table>
        <thead>
          <tr>
            <th className="num">ID</th>
            {wide && <th className="num">계정</th>}
            <th className="num">금액</th>
            {wide && <th className="num">원화</th>}
            <th>받는 주소</th>
            <th>상태</th>
            {wide && <th>걸린 규칙</th>}
            <th>시각</th>
          </tr>
        </thead>
        <tbody>
          {props.rows.map((w) => (
            <tr
              key={w.id}
              className={w.id === props.selected ? "row selected" : "row"}
              onClick={() => props.onSelect?.(w.id)}
            >
              <td className="num">{w.id}</td>
              {wide && <td className="num">{w.accountId}</td>}
              <td className="num">
                {units(w.amount, w.decimals)} {w.asset}
              </td>
              {wide && <td className="num">{won(w.krwValue)}</td>}
              <td className="mono">{short(w.to, 8)}</td>
              <td>
                <span className={`badge wd-${w.status}`}>{withdrawalLabel[w.status]}</span>
              </td>
              {wide && <td className="muted">{blocked(w).join(", ")}</td>}
              <td className="muted">{time(w.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {props.rows.length === 0 && <p className="empty">출금 없음</p>}
    </>
  );
}

function WithdrawalDetail({ w, onClose }: { w: Withdrawal; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const decide = useMutation({
    mutationFn: (action: "approve" | "reject" | "cancel") => api.decide(w.id, action, note.trim()),
    onSuccess: () => {
      setNote("");
      qc.invalidateQueries({ queryKey: ["withdrawals"] });
      qc.invalidateQueries({ queryKey: ["safe"] });
    },
  });
  const safe = useQuery({ queryKey: ["safe"], queryFn: api.safe });
  const threshold = safe.data?.threshold ?? 0;
  const t = w.safeTx;
  const cancellable =
    w.status === "review" || (w.status === "queued" && t && (t.status === "signing" || t.status === "ready"));

  return (
    <section className="panel">
      <div className="panel-head">
        <div className="panel-title">
          <h2>출금 {w.id}</h2>
          <span className={`badge wd-${w.status}`}>{withdrawalLabel[w.status]}</span>
        </div>
        <div className="actions">
          <span className="num">
            <b>
              {units(w.amount, w.decimals)} {w.asset}
            </b>{" "}
            <span className="muted">{won(w.krwValue)}</span>
          </span>
          <CloseButton onClick={onClose} />
        </div>
      </div>
      <Stepper steps={steps(w, threshold)} />
      <dl className="facts">
        <dt>계정</dt>
        <dd>{w.accountId}</dd>
        <dt>요청 ID</dt>
        <dd className="mono">{w.requestId}</dd>
        <dt>받는 주소</dt>
        <dd>
          <ChainLink kind="address" value={w.to} copy />
        </dd>
        <dt>정책 버전</dt>
        <dd>{w.policyVersion}</dd>
        {w.reason && (
          <>
            <dt>사유</dt>
            <dd>{w.reason}</dd>
          </>
        )}
      </dl>

      {w.travelRule && (
        <>
          <h3>트래블룰</h3>
          <dl className="facts">
            <dt>송신인</dt>
            <dd>{w.travelRule.originator}</dd>
            <dt>수취인</dt>
            <dd>{w.travelRule.beneficiaryName ?? "-"}</dd>
            <dt>지갑</dt>
            <dd>
              {w.travelRule.walletType === "vasp"
                ? `VASP · ${w.travelRule.vaspName}`
                : w.travelRule.walletType === "self_hosted"
                  ? "개인 지갑"
                  : "-"}
            </dd>
          </dl>
        </>
      )}

      <h3>정책 검사</h3>
      <table>
        <tbody>
          {w.checks.map((c) => (
            <tr key={c.rule}>
              <td>{ruleLabel[c.rule] ?? c.rule}</td>
              <td>
                <span className={`badge out-${c.outcome}`}>{outcomeLabel[c.outcome]}</span>
              </td>
              <td className="muted wrap">{c.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {t && (
        <>
          <h3>Safe 거래</h3>
          <dl className="facts">
            <dt>논스</dt>
            <dd>
              {t.nonce} · {kindLabel[t.kind]}
            </dd>
            <dt>상태</dt>
            <dd>
              <span className={`badge stx-${t.status}`}>{safeTxLabel[t.status]}</span>{" "}
              {(t.status === "signing" || t.status === "ready") && (
                <Link href="/safe" className="btn small secondary">
                  서명하러 가기
                </Link>
              )}
            </dd>
            <dt>서명</dt>
            <dd>
              <Sigs n={t.signatures.length} m={threshold} />
              <span className="mono muted">{t.signatures.map((s) => short(s.signer, 4)).join(", ")}</span>
            </dd>
            <dt>Safe 해시</dt>
            <dd className="mono">{short(t.safeTxHash, 10)}</dd>
            {t.execTx && (
              <>
                <dt>실행 거래</dt>
                <dd>
                  <ChainLink kind="tx" value={t.execTx} />
                </dd>
              </>
            )}
            {t.error && (
              <>
                <dt>오류</dt>
                <dd className="error-cell">{t.error}</dd>
              </>
            )}
          </dl>
        </>
      )}

      {(w.status === "review" || cancellable) && (
        <form className="decide" onSubmit={(e) => e.preventDefault()}>
          <input aria-label="메모" placeholder="메모" value={note} onChange={(e) => setNote(e.target.value)} />
          {w.status === "review" && (
            <>
              <button className="btn" disabled={!note.trim() || decide.isPending} onClick={() => decide.mutate("approve")}>
                승인
              </button>
              <button
                className="btn danger"
                disabled={!note.trim() || decide.isPending}
                onClick={() => decide.mutate("reject")}
              >
                거절
              </button>
            </>
          )}
          {cancellable && w.status !== "review" && (
            <button
              className="btn danger"
              disabled={!note.trim() || decide.isPending}
              onClick={() => decide.mutate("cancel")}
            >
              취소
            </button>
          )}
        </form>
      )}
      {decide.error && <p className="error-text">{decide.error.message}</p>}
    </section>
  );
}
