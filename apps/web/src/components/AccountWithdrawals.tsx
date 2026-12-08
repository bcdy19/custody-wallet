"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { parseUnits } from "viem";
import { api, type Account } from "@/lib/api";
import { short, withdrawalLabel } from "@/lib/format";
import { blocked, WithdrawalTable } from "./Withdrawals";

const walletTypeLabel: Record<string, string> = { vasp: "VASP", self_hosted: "개인 지갑" };

export function AddressBook({ account }: { account: Account }) {
  const qc = useQueryClient();
  const key = ["addresses", account.id];
  const list = useQuery({ queryKey: key, queryFn: () => api.addresses(account.id) });
  const empty = { address: "", label: "", beneficiaryName: "", walletType: "", vaspName: "" };
  const [form, setForm] = useState(empty);
  const add = useMutation({
    mutationFn: () =>
      api.addAddress(account.id, {
        address: form.address.trim(),
        label: form.label.trim(),
        beneficiaryName: form.beneficiaryName.trim() || undefined,
        walletType: form.walletType || undefined,
        vaspName: form.walletType === "vasp" ? form.vaspName.trim() : undefined,
      }),
    onSuccess: () => {
      setForm(empty);
      qc.invalidateQueries({ queryKey: key });
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.removeAddress(account.id, id),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <>
      <h3>출금 주소록</h3>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (form.address.trim() && form.label.trim()) add.mutate();
        }}
      >
        <label className="wide">
          <span>주소</span>
          <input value={form.address} onChange={set("address")} />
        </label>
        <label>
          <span>이름</span>
          <input value={form.label} onChange={set("label")} />
        </label>
        <label>
          <span>수취인</span>
          <input value={form.beneficiaryName} onChange={set("beneficiaryName")} />
        </label>
        <label>
          <span>지갑 유형</span>
          <select value={form.walletType} onChange={set("walletType")}>
            <option value="">-</option>
            <option value="vasp">VASP</option>
            <option value="self_hosted">개인 지갑</option>
          </select>
        </label>
        {form.walletType === "vasp" && (
          <label>
            <span>VASP 이름</span>
            <input value={form.vaspName} onChange={set("vaspName")} />
          </label>
        )}
        <div className="form-end">
          <button className="btn" disabled={add.isPending}>
            등록
          </button>
        </div>
      </form>
      {add.error && <p className="error-text">{add.error.message}</p>}
      <table>
        <thead>
          <tr>
            <th>이름</th>
            <th>주소</th>
            <th>수취인</th>
            <th>지갑</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.data?.addresses.map((a) => (
            <tr key={a.id}>
              <td>{a.label}</td>
              <td className="mono">{short(a.address, 8)}</td>
              <td>{a.beneficiaryName ?? "-"}</td>
              <td>{a.walletType ? walletTypeLabel[a.walletType] + (a.vaspName ? ` · ${a.vaspName}` : "") : "-"}</td>
              <td>
                <button className="btn small secondary" onClick={() => remove.mutate(a.id)}>
                  삭제
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.data?.addresses.length === 0 && <p className="empty">등록된 주소 없음</p>}
    </>
  );
}

export function WithdrawForm({ account }: { account: Account }) {
  const qc = useQueryClient();
  const assets = useQuery({ queryKey: ["assets"], queryFn: api.assets });
  const book = useQuery({ queryKey: ["addresses", account.id], queryFn: () => api.addresses(account.id) });
  const list = useQuery({
    queryKey: ["withdrawals", account.id],
    queryFn: () => api.withdrawals(account.id),
  });
  const [assetId, setAssetId] = useState("");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const asset = assets.data?.assets.find((a) => String(a.id) === assetId) ?? assets.data?.assets[0];

  const submit = useMutation({
    mutationFn: () =>
      api.withdraw({
        accountId: account.id,
        requestId: crypto.randomUUID(),
        assetId: asset!.id,
        to: to.trim(),
        amount: parseUnits(amount.trim(), asset!.decimals).toString(),
      }),
    onSuccess: () => {
      setAmount("");
      qc.invalidateQueries({ queryKey: ["withdrawals"] });
      qc.invalidateQueries({ queryKey: ["balances", account.id] });
    },
  });
  const result = submit.data;

  return (
    <>
      <h3>출금 요청</h3>
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          if (asset && to.trim() && amount.trim()) submit.mutate();
        }}
      >
        <label>
          <span>자산</span>
          <select value={asset ? String(asset.id) : ""} onChange={(e) => setAssetId(e.target.value)}>
            {assets.data?.assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.symbol}
              </option>
            ))}
          </select>
        </label>
        <label className="wide">
          <span>받는 주소</span>
          <input list={`book-${account.id}`} value={to} onChange={(e) => setTo(e.target.value)} />
          <datalist id={`book-${account.id}`}>
            {book.data?.addresses.map((a) => (
              <option key={a.id} value={a.address}>
                {a.label}
              </option>
            ))}
          </datalist>
        </label>
        <label>
          <span>금액</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <div className="form-end">
          <button className="btn" disabled={submit.isPending}>
            요청
          </button>
        </div>
      </form>
      {submit.error && <p className="error-text">{submit.error.message}</p>}
      {result && (
        <p className="result">
          <span className={`badge wd-${result.status}`}>{withdrawalLabel[result.status]}</span>{" "}
          {blocked(result).join(", ")}
        </p>
      )}
      <WithdrawalTable rows={list.data?.withdrawals ?? []} />
    </>
  );
}
