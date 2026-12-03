import { useEffect, useRef, type ReactNode } from "react";
import { X, Search, AlertTriangle, CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { service, sendCommand } from "@/services/network";
import { toast } from "sonner";
import type { NetworkCommand } from "@/types/network";
export function Badge({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: "cyan" | "success" | "warning" | "error" | "violet" | "muted";
}) {
  const cls = {
    cyan: "text-primary",
    success: "text-success",
    warning: "text-warning",
    error: "text-destructive",
    violet: "text-violet",
    muted: "text-muted-foreground",
  };
  return (
    <span className={`status-chip ${cls[tone]}`}>
      <span className="dot" />
      {children}
    </span>
  );
}
export function DemoBadge() {
  return service.isMock ? (
    <span className="demo-badge">
      <span className="dot" />
      MODO DEMO
    </span>
  ) : (
    <Badge tone="success">API REAL</Badge>
  );
}
export function Section({
  title,
  icon,
  action,
  children,
  className = "",
}: {
  title: string;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`section ${className}`}>
      <div className="section-heading">
        <h2>
          {icon}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}
export function PageHeading({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}
export function SearchBox({
  value,
  onChange,
  placeholder = "Buscar…",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="search">
      <Search />
      <input
        aria-label={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="notice">
      <AlertTriangle />
      {children}
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty">
      <CircleHelp size={25} />
      {children}
    </div>
  );
}
export function Drawer({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prior = document.activeElement;
    ref.current?.focus();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && ref.current) {
        const items = ref.current.querySelectorAll<HTMLElement>(
          "button,input,select,textarea,a[href]",
        );
        const first = items[0],
          last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    return () => {
      document.removeEventListener("keydown", handler);
      if (prior instanceof HTMLElement) prior.focus();
    };
  }, [onClose]);
  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="detail-drawer"
      >
        <div className="flex items-center justify-between gap-4">
          <h2>{title}</h2>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Cerrar detalles"
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
        {children}
      </div>
    </>
  );
}
export function Details({
  items,
}: {
  items: Record<string, string | number | null>;
}) {
  return (
    <dl className="detail-list">
      {Object.entries(items).map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value ?? "No disponible"}</dd>
        </div>
      ))}
    </dl>
  );
}
export async function command(input: NetworkCommand) {
  const result = await sendCommand(input);
  if (result.success) toast.success(result.message);
  else toast.error(result.message);
  return result;
}
export function Progress({ value }: { value: number }) {
  return (
    <div className="flex items-center gap-3">
      <progress
        aria-label="Progreso de transferencia"
        className="progress-track"
        max={100}
        value={value}
      />
      <span className="mono text-primary">{value}%</span>
    </div>
  );
}
export function valueWithUnit(value: number | null, unit: string) {
  return value === null ? "No disponible" : `${value.toFixed(1)} ${unit}`;
}
