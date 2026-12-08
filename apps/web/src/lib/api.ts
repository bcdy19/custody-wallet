export interface Health {
  chainId: number;
  block: string;
  db: "ok";
}

export interface Account {
  id: number;
  externalId: string;
  depositAddress: string;
  hdIndex: number;
  createdAt: string;
}

export interface Balance {
  asset: string;
  decimals: number;
  amount: string;
}

export type DepositStatus = "pending" | "confirmed" | "reorged" | "reversed";

export interface Deposit {
  id: number;
  accountId: number;
  address: string;
  asset: string;
  amount: string;
  decimals: number;
  status: DepositStatus;
  txHash: string;
  blockNumber: string;
  fromAddress: string;
  createdAt: string;
}

export interface Sweep {
  id: number;
  address: string;
  accountId: number;
  asset: string;
  decimals: number;
  amount: string;
  status: "topup_sent" | "sweep_sent" | "done" | "failed";
  topupTx: string | null;
  sweepTx: string | null;
  error: string | null;
  updatedAt: string;
}

export interface Wallets {
  gas: string | null;
  treasury: string | null;
  sweeping: boolean;
}

export interface ReconRow {
  account: string;
  asset: string;
  ledger: string;
  chain: string;
  diff: string;
}

export interface Asset {
  id: number;
  symbol: string;
  decimals: number;
  contract: string | null;
  krwPrice: string | null;
}

export type Outcome = "pass" | "fail" | "flag" | "skip";

export interface Check {
  rule: string;
  outcome: Outcome;
  detail: string;
}

export type SafeTxStatus = "signing" | "ready" | "sent" | "executed" | "replaced";

export interface SafeTx {
  id: number;
  nonce: number;
  kind: "withdrawal" | "cancel";
  withdrawalId: number | null;
  to: string;
  value: string;
  data: string;
  safeTxHash: string;
  status: SafeTxStatus;
  execTx: string | null;
  error: string | null;
  signatures: { signer: string; createdAt: string }[];
  createdAt: string;
}

export type WithdrawalStatus = "rejected" | "review" | "queued" | "cancelling" | "cancelled" | "done";

export interface Withdrawal {
  id: number;
  accountId: number;
  requestId: string;
  asset: string;
  decimals: number;
  to: string;
  amount: string;
  krwValue: string | null;
  status: WithdrawalStatus;
  checks: Check[];
  travelRule: {
    originator: string;
    beneficiaryName: string | null;
    walletType: "vasp" | "self_hosted" | null;
    vaspName: string | null;
  } | null;
  policyVersion: number;
  reason: string | null;
  safeTx: SafeTx | null;
  createdAt: string;
  updatedAt: string;
}

export interface SafeInfo {
  address: string | null;
  deployed: boolean;
  owners: string[];
  threshold: number;
  nonce: number | null;
  queue: SafeTx[];
}

export interface TypedSafeTx extends SafeTx {
  typedData: {
    domain: { chainId: number; verifyingContract: `0x${string}` };
    types: Record<string, { name: string; type: string }[]>;
    primaryType: "SafeTx";
    message: Record<string, string | number>;
  };
}

export interface AddressEntry {
  id: number;
  address: string;
  label: string;
  beneficiaryName: string | null;
  walletType: "vasp" | "self_hosted" | null;
  vaspName: string | null;
  createdAt: string;
}

export interface Policy {
  perTxLimitKrw: string;
  dailyLimitKrw: string;
  travelRuleKrw: string;
  cooldownSec: number;
  structuringWindowSec: number;
  structuringCount: number;
  version: number;
  updatedAt: string;
}

export interface Sanction {
  address: string;
  source: string;
  addedAt: string;
}

async function call<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const json = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message ?? `${res.status} ${res.statusText}`);
  return json as T;
}

export const api = {
  health: () => call<Health>("/healthz"),
  accounts: () => call<{ accounts: Account[] }>("/v1/accounts"),
  createAccount: (externalId: string) => call<Account>("/v1/accounts", { externalId }),
  balances: (id: number) => call<{ balances: Balance[] }>(`/v1/accounts/${id}/balances`),
  deposits: (q: { accountId?: number; status?: string } = {}) => {
    const p = new URLSearchParams();
    if (q.accountId) p.set("accountId", String(q.accountId));
    if (q.status) p.set("status", q.status);
    return call<{ deposits: Deposit[] }>(`/v1/deposits${p.size ? `?${p}` : ""}`);
  },
  sweeps: () => call<{ sweeps: Sweep[] }>("/v1/sweeps"),
  wallets: () => call<Wallets>("/v1/wallets"),
  recordGasFunding: (txHash: string) =>
    call<{ amount: string; created: boolean }>("/v1/wallets/gas/fundings", { txHash }),
  reconciliation: () => call<{ wallets: ReconRow[] }>("/v1/reconciliation"),
  assets: () => call<{ assets: Asset[] }>("/v1/assets"),
  setPrice: (id: number, krw: string) => call<Asset>(`/v1/assets/${id}/price`, { krw }, "PUT"),
  withdrawals: (accountId?: number) =>
    call<{ withdrawals: Withdrawal[] }>(`/v1/withdrawals${accountId ? `?accountId=${accountId}` : ""}`),
  withdraw: (body: { accountId: number; requestId: string; assetId: number; to: string; amount: string }) =>
    call<Withdrawal>("/v1/withdrawals", body),
  decide: (id: number, action: "approve" | "reject" | "cancel", note: string) =>
    call<Withdrawal>(`/v1/withdrawals/${id}/${action}`, { note }),
  addresses: (accountId: number) => call<{ addresses: AddressEntry[] }>(`/v1/accounts/${accountId}/addresses`),
  addAddress: (
    accountId: number,
    body: { address: string; label: string; beneficiaryName?: string; walletType?: string; vaspName?: string },
  ) => call<AddressEntry>(`/v1/accounts/${accountId}/addresses`, body),
  removeAddress: (accountId: number, id: number) =>
    call<void>(`/v1/accounts/${accountId}/addresses/${id}`, undefined, "DELETE"),
  safe: () => call<SafeInfo>("/v1/safe"),
  safeTx: (id: number) => call<TypedSafeTx>(`/v1/safe/txs/${id}`),
  addSignature: (id: number, signature: string) => call<SafeTx>(`/v1/safe/txs/${id}/signatures`, { signature }),
  policy: () => call<Policy>("/v1/policy"),
  updatePolicy: (change: Partial<Policy>) => call<Policy>("/v1/policy", change, "PUT"),
  sanctions: () => call<{ addresses: Sanction[] }>("/v1/sanctions"),
  addSanctions: (addresses: string[], source: string) => call<{ added: number }>("/v1/sanctions", { addresses, source }),
  removeSanction: (address: string) => call<void>(`/v1/sanctions/${address}`, undefined, "DELETE"),
};
