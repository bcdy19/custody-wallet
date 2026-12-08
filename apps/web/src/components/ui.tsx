"use client";

import { useState } from "react";
import { Icon } from "./Icon";

export function Copy({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="복사"
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      <Icon name={done ? "check" : "copy"} size={14} />
    </button>
  );
}

// Signatures collected against the Safe threshold.
export function Sigs({ n, m }: { n: number; m: number }) {
  return (
    <span className="sigs" title={`${n} / ${m}`}>
      {Array.from({ length: Math.max(m, n) }, (_, i) => (
        <i key={i} className={i < n ? "on" : undefined} />
      ))}
      <span>
        {n}/{m}
      </span>
    </span>
  );
}

export interface Step {
  label: string;
  state: "done" | "current" | "failed" | "todo";
  meta?: string;
}

export function Stepper({ steps }: { steps: Step[] }) {
  return (
    <ol className="stepper">
      {steps.map((s) => (
        <li key={s.label} className={`step ${s.state}`}>
          <i />
          <b>{s.label}</b>
          {s.meta && <span>{s.meta}</span>}
        </li>
      ))}
    </ol>
  );
}

export function Kpi(props: { label: string; value: string; sub?: string; tone?: "warn" | "bad" | "ok" }) {
  return (
    <div className={props.tone ? `kpi ${props.tone}` : "kpi"}>
      <span>{props.label}</span>
      <b>{props.value}</b>
      {props.sub && <small>{props.sub}</small>}
    </div>
  );
}

export function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="icon-btn" aria-label="닫기" onClick={onClick}>
      <Icon name="close" size={14} />
    </button>
  );
}
