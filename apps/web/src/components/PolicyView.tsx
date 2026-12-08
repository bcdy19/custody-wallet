"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type Asset, type Policy } from "@/lib/api";
import { short, time } from "@/lib/format";

const fields: { key: keyof Policy; label: string }[] = [
  { key: "perTxLimitKrw", label: "1회 한도(원)" },
  { key: "dailyLimitKrw", label: "1일 한도(원)" },
  { key: "travelRuleKrw", label: "트래블룰 기준(원)" },
  { key: "cooldownSec", label: "등록 후 대기(초)" },
  { key: "structuringWindowSec", label: "분할 탐지 기간(초)" },
  { key: "structuringCount", label: "분할 탐지 건수" },
];
const NUMERIC = ["cooldownSec", "structuringWindowSec", "structuringCount"];

export function PolicyView() {
  return (
    <>
      <Limits />
      <Prices />
      <Sanctions />
    </>
  );
}

function Limits() {
  const policy = useQuery({ queryKey: ["policy"], queryFn: api.policy, refetchInterval: false });
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>출금 정책</h2>
        {policy.data && <span className="count">v{policy.data.version}</span>}
      </div>
      {policy.data && <LimitsForm key={policy.data.version} policy={policy.data} />}
    </section>
  );
}

function LimitsForm({ policy }: { policy: Policy }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, String(policy[f.key])])),
  );
  const save = useMutation({
    mutationFn: () =>
      api.updatePolicy(
        Object.fromEntries(
          fields
            .filter((f) => draft[f.key] !== String(policy[f.key]))
            .map((f) => [f.key, NUMERIC.includes(f.key) ? Number(draft[f.key]) : draft[f.key]]),
        ),
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["policy"] }),
  });
  return (
    <>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {fields.map((f) => (
          <label key={f.key}>
            <span>{f.label}</span>
            <input
              inputMode="numeric"
              value={draft[f.key] ?? ""}
              onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
            />
          </label>
        ))}
        <div className="form-end">
          <button className="btn" disabled={save.isPending}>
            저장
          </button>
        </div>
      </form>
      {save.error && <p className="error-text">{save.error.message}</p>}
    </>
  );
}

function Prices() {
  const assets = useQuery({ queryKey: ["assets"], queryFn: api.assets });
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>원화 시세</h2>
      </div>
      <table>
        <thead>
          <tr>
            <th>자산</th>
            <th>컨트랙트</th>
            <th>1단위 가격(원)</th>
          </tr>
        </thead>
        <tbody>
          {assets.data?.assets.map((a) => <PriceRow key={a.id} asset={a} />)}
        </tbody>
      </table>
    </section>
  );
}

function PriceRow({ asset }: { asset: Asset }) {
  const qc = useQueryClient();
  const [krw, setKrw] = useState(asset.krwPrice ?? "");
  const save = useMutation({
    mutationFn: () => api.setPrice(asset.id, krw.trim()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["assets"] }),
  });
  return (
    <tr>
      <td>{asset.symbol}</td>
      <td className="mono">{asset.contract ? short(asset.contract, 8) : "-"}</td>
      <td>
        <form
          className="inline-form tight"
          onSubmit={(e) => {
            e.preventDefault();
            if (krw.trim()) save.mutate();
          }}
        >
          <input aria-label={`${asset.symbol} 가격`} inputMode="numeric" value={krw} onChange={(e) => setKrw(e.target.value)} />
          <button className="btn small" disabled={save.isPending || krw === (asset.krwPrice ?? "")}>
            저장
          </button>
        </form>
        {save.error && <p className="error-text">{save.error.message}</p>}
      </td>
    </tr>
  );
}

function Sanctions() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["sanctions"], queryFn: api.sanctions });
  const [address, setAddress] = useState("");
  const [source, setSource] = useState("");
  const add = useMutation({
    mutationFn: () => api.addSanctions([address.trim()], source.trim() || "operator"),
    onSuccess: () => {
      setAddress("");
      qc.invalidateQueries({ queryKey: ["sanctions"] });
    },
  });
  const remove = useMutation({
    mutationFn: (a: string) => api.removeSanction(a),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sanctions"] }),
  });
  const rows = list.data?.addresses ?? [];
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>제재 목록</h2>
        <span className="count">{rows.length}</span>
      </div>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (address.trim()) add.mutate();
        }}
      >
        <input aria-label="주소" placeholder="주소" value={address} onChange={(e) => setAddress(e.target.value)} />
        <input aria-label="출처" placeholder="출처" className="narrow" value={source} onChange={(e) => setSource(e.target.value)} />
        <button className="btn" disabled={add.isPending}>
          추가
        </button>
      </form>
      {add.error && <p className="error-text">{add.error.message}</p>}
      <table>
        <thead>
          <tr>
            <th>주소</th>
            <th>출처</th>
            <th>추가</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.address}>
              <td className="mono">{r.address}</td>
              <td>{r.source}</td>
              <td className="muted">{time(r.addedAt)}</td>
              <td>
                <button className="btn small secondary" onClick={() => remove.mutate(r.address)}>
                  삭제
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="empty">목록 비어 있음</p>}
    </section>
  );
}
