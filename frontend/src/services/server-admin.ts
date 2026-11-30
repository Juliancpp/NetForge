import { useSyncExternalStore } from "react";
import { createApiClient } from "@/lib/api/client";
import { getApiConfig } from "@/lib/api/config";
import { createServerApi } from "@/lib/api/server";
import { service } from "./network";

let token = "";
const listeners = new Set<() => void>();
const config = getApiConfig();
const api = createServerApi(
  createApiClient(config.serverRestUrl, config.requestTimeoutMs),
);

function setToken(value: string) {
  token = value;
  listeners.forEach((listener) => listener());
}

function requireToken() {
  if (!token)
    throw new Error("Enter the administrator token before continuing.");
  return token;
}

async function mutate<T>(operation: (adminToken: string) => Promise<T>) {
  const result = await operation(requireToken());
  await service.refresh();
  return result;
}

export const serverAdmin = {
  hasToken: () => token.length > 0,
  setToken,
  clearToken: () => setToken(""),
  clearMacTable: () => mutate((value) => api.clearMacTable(value)),
  assignVlan: (nodeId: string, vlanId: number) =>
    mutate((value) => api.assignVlan(nodeId, vlanId, value)),
  createFault: (input: Parameters<typeof api.createFault>[0]) =>
    mutate((value) => api.createFault(input, value)),
  cancelFault: (ruleId: string) =>
    mutate((value) => api.cancelFault(ruleId, value)),
  pauseLink: (source: string, destination: string) =>
    mutate((value) => api.pauseLink(source, destination, value)),
  restoreLink: (source: string, destination: string) =>
    mutate((value) => api.restoreLink(source, destination, value)),
  putCondition: (input: Parameters<typeof api.putCondition>[0]) =>
    mutate((value) => api.putCondition(input, value)),
  deleteCondition: (conditionId: string) =>
    mutate((value) => api.deleteCondition(conditionId, value)),
};

export function useAdminToken() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    serverAdmin.hasToken,
    serverAdmin.hasToken,
  );
}
