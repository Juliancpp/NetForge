import { Database } from "lucide-react";
import { Badge, Section } from "@/components/shared/ui";
import type { PersistenceHealthView } from "@/types/network";

export function PersistenceHealth({
  value,
  scope,
  testScope,
}: {
  value: PersistenceHealthView | null;
  scope: string;
  testScope?: "server" | "agent";
}) {
  const health = !value
    ? "Desconocido"
    : !value.enabled
      ? "Deshabilitada"
      : !value.available
        ? "No disponible"
        : value.writeErrors || value.recordsDropped
          ? "Degradada"
          : "Saludable";
  const warning = health === "Degradada" || health === "No disponible";
  const dataTestScope =
    testScope ?? (scope.toLowerCase().includes("serv") ? "server" : "agent");
  return (
    <Section title={`Persistencia SQLite · ${scope}`} icon={<Database />}>
      <div
        className="p-5"
        data-testid={`${dataTestScope}-persistence-health`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge
            tone={
              health === "Saludable"
                ? "success"
                : warning
                  ? "warning"
                  : "muted"
            }
          >
            {health}
          </Badge>
          <span className="text-xs text-muted-foreground">
            Escritura histórica en disco SQLite (separada de la tabla MAC en
            memoria)
          </span>
        </div>
        {value ? (
          <dl className="detail-list mt-4">
            <div>
              <dt>Habilitada / disponible</dt>
              <dd>
                {value.enabled ? "Sí" : "No"} /{" "}
                {value.available ? "Sí" : "No"}
              </dd>
            </div>
            <div>
              <dt>Cola de escritura</dt>
              <dd>
                {value.queueDepth} / {value.queueCapacity}
              </dd>
            </div>
            <div>
              <dt>Escritos / descartados</dt>
              <dd>
                {value.recordsWritten} / {value.recordsDropped}
              </dd>
            </div>
            <div>
              <dt>Errores de escritura</dt>
              <dd>{value.writeErrors}</dd>
            </div>
            <div>
              <dt>Última escritura exitosa</dt>
              <dd>{value.lastSuccessfulWrite ?? "No disponible"}</dd>
            </div>
          </dl>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">
            Las métricas de persistencia en disco no están disponibles.
          </p>
        )}
        {warning && (
          <p role="alert" className="notice mt-4">
            El almacenamiento histórico en disco está degradado o inaccesible.
            Los datos en vivo y la tabla MAC en memoria continúan operando.
          </p>
        )}
      </div>
    </Section>
  );
}
