import { formatUnits } from "viem";

const explorers: Record<number, string> = { 11155111: "https://sepolia.etherscan.io" };
const chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? "31337");

// Etherscan link for a transaction or address on public chains; none on Anvil.
export const explorer = (kind: "tx" | "address", value: string) =>
  explorers[chainId] ? `${explorers[chainId]}/${kind}/${value}` : undefined;

export const short = (hex: string | null | undefined, n = 6) =>
  hex ? `${hex.slice(0, n + 2)}…${hex.slice(-4)}` : "-";

// An amount in the asset's smallest unit, shown in whole units without trailing zeros.
export function units(amount: string, decimals: number): string {
  const [whole, frac = ""] = formatUnits(BigInt(amount), decimals).split(".");
  const trimmed = frac.slice(0, 6).replace(/0+$/, "");
  return `${BigInt(whole).toLocaleString("en-US")}${trimmed ? `.${trimmed}` : ""}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

// HH:MM:SS today, MM.DD HH:MM before that.
export function time(iso: string): string {
  const d = new Date(iso);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString()
    ? `${hm}:${pad(d.getSeconds())}`
    : `${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${hm}`;
}

export const depositLabel: Record<string, string> = {
  pending: "확인 중",
  confirmed: "입금 확정",
  reorged: "블록 교체로 제외",
  reversed: "확정 후 취소",
};

export const withdrawalLabel: Record<string, string> = {
  rejected: "거절",
  review: "검토 대기",
  queued: "Safe 대기",
  cancelling: "취소 중",
  cancelled: "취소됨",
  done: "완료",
};

export const safeTxLabel: Record<string, string> = {
  signing: "서명 중",
  ready: "실행 대기",
  sent: "실행 중",
  executed: "실행됨",
  replaced: "대체됨",
};

export const kindLabel: Record<string, string> = { withdrawal: "출금", cancel: "취소" };

export const ruleLabel: Record<string, string> = {
  price: "원화 시세",
  balance: "잔고",
  internal: "내부 주소",
  address_book: "주소록",
  cooldown: "등록 후 대기",
  sanctions: "제재 목록",
  per_tx_limit: "1회 한도",
  daily_limit: "1일 한도",
  travel_rule: "트래블룰",
  structuring: "분할 출금",
};

export const outcomeLabel: Record<string, string> = {
  pass: "통과",
  fail: "실패",
  flag: "검토",
  skip: "건너뜀",
};

export const won = (v: string | null) => (v === null ? "-" : `${BigInt(v).toLocaleString("en-US")}원`);

export const sweepLabel: Record<string, string> = {
  topup_sent: "가스 충전 중",
  sweep_sent: "모으는 중",
  done: "완료",
  failed: "실패",
};
