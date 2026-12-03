import { useSyncExternalStore } from "react";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { createServerApi } from "@/lib/api/server";
import { apiConfig, service } from "./network";

type ServerApi = ReturnType<typeof createServerApi>;

export type AdminSessionStatus =
  | "unauthenticated"
  | "verifying"
  | "authenticated"
  | "rejected"
  | "connection-error";

export interface AdminSessionSnapshot {
  readonly status: AdminSessionStatus;
  readonly error: string | null;
}

const initialSnapshot: AdminSessionSnapshot = {
  status: "unauthenticated",
  error: null,
};

export function createServerAdmin(
  api: ServerApi,
  refresh: () => Promise<unknown>,
) {
  let token = "";
  let generation = 0;
  let snapshot = initialSnapshot;
  const listeners = new Set<() => void>();

  function publish(next: AdminSessionSnapshot) {
    snapshot = next;
    listeners.forEach((listener) => listener());
  }

  function invalidateRejected() {
    token = "";
    publish({
      status: "rejected",
      error:
        "La sesión administrativa fue rechazada. Autentícate nuevamente.",
    });
  }

  async function authenticate(value: string) {
    const normalized = value.trim();
    const attempt = ++generation;
    token = "";
    if (!normalized) {
      publish({
        status: "rejected",
        error: "Ingresa una clave de acceso administrativo.",
      });
      return false;
    }
    publish({ status: "verifying", error: null });
    try {
      await api.verifyAdminSession(normalized);
      if (attempt !== generation) return false;
      token = normalized;
      publish({ status: "authenticated", error: null });
      return true;
    } catch (error) {
      if (attempt !== generation) return false;
      token = "";
      if (error instanceof ApiError && error.status === 403) {
        publish({
          status: "rejected",
          error: "La clave administrativa no es válida.",
        });
      } else {
        publish({
          status: "connection-error",
          error:
            "No se pudo verificar la clave porque el Servidor no está disponible.",
        });
      }
      return false;
    }
  }

  function logout() {
    generation += 1;
    token = "";
    publish(initialSnapshot);
  }

  function requireAuthenticatedToken() {
    if (snapshot.status !== "authenticated" || !token) {
      throw new Error(
        "Inicia la sesión administrativa una vez desde Acceso administrativo.",
      );
    }
    return { token, generation };
  }

  async function mutate<T>(operation: (adminToken: string) => Promise<T>) {
    const session = requireAuthenticatedToken();
    try {
      const result = await operation(session.token);
      await refresh();
      return result;
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 403 &&
        session.generation === generation &&
        session.token === token
      ) {
        generation += 1;
        invalidateRejected();
        throw new Error(
          "La sesión administrativa fue rechazada. Autentícate nuevamente.",
        );
      }
      throw error;
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    hasToken: () => snapshot.status === "authenticated",
    authenticate,
    clearToken: logout,
    logout,
    clearMacTable: () => mutate((value) => api.clearMacTable(value)),
    assignVlan: (nodeId: string, vlanId: number) =>
      mutate((value) => api.assignVlan(nodeId, vlanId, value)),
    createFault: (input: Parameters<ServerApi["createFault"]>[0]) =>
      mutate((value) => api.createFault(input, value)),
    cancelFault: (ruleId: string) =>
      mutate((value) => api.cancelFault(ruleId, value)),
    pauseLink: (source: string, destination: string) =>
      mutate((value) => api.pauseLink(source, destination, value)),
    restoreLink: (source: string, destination: string) =>
      mutate((value) => api.restoreLink(source, destination, value)),
    putCondition: (input: Parameters<ServerApi["putCondition"]>[0]) =>
      mutate((value) => api.putCondition(input, value)),
    deleteCondition: (conditionId: string) =>
      mutate((value) => api.deleteCondition(conditionId, value)),
  };
}

const api = createServerApi(
  createApiClient(apiConfig.serverRestUrl, apiConfig.requestTimeoutMs),
);

export const serverAdmin = createServerAdmin(api, () => service.refresh());

export function useAdminSession() {
  return useSyncExternalStore(
    serverAdmin.subscribe,
    serverAdmin.getSnapshot,
    serverAdmin.getSnapshot,
  );
}

export function useAdminToken() {
  return useAdminSession().status === "authenticated";
}
