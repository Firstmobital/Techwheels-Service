// Small shared UI kit for Techwheels AI OS screens.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Lock, X } from "lucide-react";

const TONES = {
  gray: "bg-slate-100 text-slate-700 ring-slate-200",
  green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  amber: "bg-amber-50 text-amber-800 ring-amber-200",
  red: "bg-red-50 text-red-700 ring-red-200",
  blue: "bg-sky-50 text-sky-700 ring-sky-200",
  violet: "bg-violet-50 text-violet-700 ring-violet-200",
};

export function Badge({ tone = "gray", children, title }) {
  return <span title={title} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone] || TONES.gray}`}>{children}</span>;
}

const STATUS_TONE = {
  idle: "gray", working: "blue", waiting: "amber", error: "red", paused: "violet",
  queued: "gray", running: "blue", awaiting_approval: "amber", completed: "green", failed: "red", cancelled: "gray",
  pending: "amber", approved: "green", rejected: "red", expired: "gray",
  online: "green", degraded: "amber", offline: "red", draining: "amber",
  ok: "green", unknown: "gray",
};
export function StatusBadge({ status, label }) {
  return <Badge tone={STATUS_TONE[status] || "gray"}>{label || String(status || "—").replace(/_/g, " ")}</Badge>;
}

export function Button({ variant = "secondary", className = "", ...props }) {
  const styles = {
    primary: "bg-slate-900 text-white hover:bg-slate-800",
    secondary: "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50",
    danger: "border border-red-300 bg-white text-red-700 hover:bg-red-50",
    success: "bg-emerald-600 text-white hover:bg-emerald-700",
    ghost: "text-slate-700 hover:bg-slate-100",
  };
  return <button type="button" {...props} className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 ${styles[variant]} ${className}`} />;
}

export function Card({ className = "", children, ...rest }) {
  return <section {...rest} className={`rounded-lg border border-slate-200 bg-white p-4 ${className}`}>{children}</section>;
}

export function SectionHeader({ title, subtitle, actions }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-xl font-semibold text-slate-900">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-slate-600">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function ErrorText({ children }) {
  if (!children) return null;
  return <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{children}</p>;
}

export function Empty({ children }) {
  return <p className="rounded-md border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{children}</p>;
}

export function Loading({ label = "Loading…" }) {
  return <p className="p-4 text-sm text-slate-500">{label}</p>;
}

export function Field({ label, hint, children, className = "" }) {
  return (
    <label className={`block text-sm ${className}`}>
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

const inputBase = "block rounded-md border border-slate-300 px-2.5 py-1.5 text-sm focus:border-slate-500 focus:outline-none disabled:bg-slate-50";
// Full width unless the caller sets its own width (w-40, w-56, …).
const inputCls = (extra = "") => `${inputBase} ${/(^|\s)w-/.test(extra) ? "" : "w-full"} ${extra}`;
export function Input(props) { return <input {...props} className={inputCls(props.className)} />; }
export function Textarea(props) { return <textarea {...props} className={inputCls(props.className)} />; }
// placeholder: adds an empty first option, so a null/"" value shows "Choose…"
// instead of silently displaying (but not selecting) the first real option.
export function Select({ options, placeholder, value, ...props }) {
  return (
    <select {...props} value={placeholder !== undefined ? (value ?? "") : value} className={inputCls(props.className)}>
      {placeholder !== undefined && <option value="" disabled>{placeholder}</option>}
      {options.map((o) => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o} value={o}>{o}</option>))}
    </select>
  );
}

export function Toggle({ checked, onChange, label, disabled }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
      <input type="checkbox" className="h-4 w-4" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

// Multi-select as a list of checkboxes.
export function CheckList({ options, value = [], onChange, disabled, columns = 2 }) {
  const set = new Set(value);
  return (
    <div className={`grid gap-1.5 ${columns === 1 ? "" : "sm:grid-cols-2"}`}>
      {options.map(([key, label, hint]) => (
        <label key={key} className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4" disabled={disabled} checked={set.has(key)}
            onChange={(e) => { const next = new Set(set); if (e.target.checked) next.add(key); else next.delete(key); onChange([...next]); }} />
          <span>{label}{hint && <span className="block text-xs text-slate-500">{hint}</span>}</span>
        </label>
      ))}
    </div>
  );
}

// JSON editor that only reports valid objects upward. The text is re-synced from
// `value` only when the value changes from outside (not when it is the echo of
// what was just typed), so typing is never reformatted under the caret.
export function JsonField({ value, onChange, rows = 6, disabled }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? {}, null, 2));
  const [bad, setBad] = useState("");
  const reported = useRef(JSON.stringify(value ?? {}));
  useEffect(() => {
    const incoming = JSON.stringify(value ?? {});
    if (incoming === reported.current) return;
    reported.current = incoming;
    setText(JSON.stringify(value ?? {}, null, 2));
    setBad("");
  }, [value]);
  return (
    <div>
      <Textarea rows={rows} disabled={disabled} className="font-mono text-xs" value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            const v = JSON.parse(e.target.value || "{}");
            if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Must be a JSON object");
            setBad("");
            reported.current = JSON.stringify(v);
            onChange(v);
          } catch (err) { setBad(err.message); }
        }} />
      {bad && <span className="text-xs text-red-600">{bad}</span>}
    </div>
  );
}

// Comma-separated list input. Keeps the raw text while typing (a trailing comma
// stays) and reports the parsed list upward.
export function ListInput({ value, onChange, parse = defaultParseList, ...props }) {
  const [text, setText] = useState(() => (value || []).join(", "));
  const reported = useRef(JSON.stringify(value || []));
  useEffect(() => {
    const incoming = JSON.stringify(value || []);
    if (incoming === reported.current) return;
    reported.current = incoming;
    setText((value || []).join(", "));
  }, [value]);
  return <Input {...props} value={text} onChange={(e) => {
    setText(e.target.value);
    const list = parse(e.target.value);
    reported.current = JSON.stringify(list);
    onChange(list);
  }} />;
}
function defaultParseList(text) { return String(text).split(",").map((x) => x.trim()).filter(Boolean); }

// Small locked chip for values that cannot be changed here (e.g. mandatory approvals).
export function LockedChip({ children, title }) {
  return <span title={title} className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700"><Lock size={11} aria-hidden="true" />{children}</span>;
}

export function Drawer({ open, title, onClose, children, footer, wide = false }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[1200] flex justify-end bg-slate-900/30" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`flex h-full w-full flex-col bg-white shadow-xl ${wide ? "max-w-4xl" : "max-w-2xl"}`}>
        <div className="flex items-center justify-between border-b px-5 py-3">
          <h3 className="text-lg font-semibold">{title}</h3>
          <Button variant="ghost" onClick={onClose} aria-label="Close"><X size={18} /></Button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="flex flex-wrap gap-1 border-b border-slate-200">
      {tabs.map(([key, label]) => (
        <button key={key} type="button" onClick={() => onChange(key)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${value === key ? "border-slate-900 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function Kpi({ label, value, hint, tone }) {
  const color = tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-700" : tone === "green" ? "text-emerald-700" : "text-slate-900";
  return (
    <Card className="p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${color}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </Card>
  );
}

// Runs an async action with busy/error state.
// eslint-disable-next-line react-refresh/only-export-components -- small shared hook kept with the kit
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(fn) {
    setBusy(true); setError("");
    try { return await fn(); }
    catch (err) { setError(err.message || "Something went wrong"); return undefined; }
    finally { setBusy(false); }
  }
  return { busy, error, setError, run };
}
