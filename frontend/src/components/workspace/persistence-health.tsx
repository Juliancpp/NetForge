import { Database } from "lucide-react";
import { Badge, Section } from "@/components/shared/ui";
import type { PersistenceHealthView } from "@/types/network";

export function PersistenceHealth({
  value,
  scope,
}: {
  value: PersistenceHealthView | null;
  scope: string;
}) {
  const state = !value
    ? "Unknown"
    : !value.enabled
      ? "Disabled"
      : !value.available
        ? "Unavailable"
        : value.writeErrors || value.recordsDropped
          ? "Degraded"
          : "Healthy";
  const warning = state === "Degraded" || state === "Unavailable";
  return (
    <Section title={`${scope} persistence`} icon={<Database />}>
      <div
        className="p-5"
        data-testid={`${scope.toLowerCase()}-persistence-health`}
      >
        <Badge
          tone={state === "Healthy" ? "success" : warning ? "warning" : "muted"}
        >
          {state}
        </Badge>
        {value ? (
          <dl className="detail-list mt-4">
            <div>
              <dt>Enabled / available</dt>
              <dd>
                {String(value.enabled)} / {String(value.available)}
              </dd>
            </div>
            <div>
              <dt>Queue</dt>
              <dd>
                {value.queueDepth} / {value.queueCapacity}
              </dd>
            </div>
            <div>
              <dt>Written / dropped</dt>
              <dd>
                {value.recordsWritten} / {value.recordsDropped}
              </dd>
            </div>
            <div>
              <dt>Write errors</dt>
              <dd>{value.writeErrors}</dd>
            </div>
            <div>
              <dt>Last successful write</dt>
              <dd>{value.lastSuccessfulWrite ?? "Unavailable"}</dd>
            </div>
          </dl>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">
            Persistence metrics are unavailable.
          </p>
        )}
        {warning && (
          <p role="alert" className="notice mt-4">
            Historical storage is degraded. Live data remains available.
          </p>
        )}
      </div>
    </Section>
  );
}
