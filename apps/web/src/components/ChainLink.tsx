import { explorer, short } from "@/lib/format";
import { Copy } from "./ui";

// A transaction hash or address, linked to the block explorer on public chains.
export function ChainLink(props: { kind: "tx" | "address"; value: string | null; n?: number; copy?: boolean }) {
  const { kind, value, n } = props;
  if (!value) return <>-</>;
  const text = n ? short(value, n) : value;
  const href = explorer(kind, value);
  const link = href ? (
    <a className="mono" href={href} target="_blank" rel="noreferrer">
      {text}
    </a>
  ) : (
    <span className="mono">{text}</span>
  );
  if (!props.copy) return link;
  return (
    <span className="addr">
      {link}
      <Copy value={value} />
    </span>
  );
}
