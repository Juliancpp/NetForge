import { useSyncExternalStore } from "react";
import { createMockService } from "./mock/adapter";
import { createApiService } from "./api/adapter";
import { getApiConfig } from "@/lib/api/config";
import type { NetworkCommand } from "@/types/network";
export const apiConfig = getApiConfig();
export const service =
  import.meta.env["VITE_USE_MOCK_DATA"] === "true"
    ? createMockService()
    : createApiService(apiConfig);
export function useNetwork() {
  return useSyncExternalStore(
    service.subscribe,
    service.getSnapshot,
    service.getSnapshot,
  );
}
export async function sendCommand(command: NetworkCommand) {
  return service.dispatch(command);
}
export function downloadData(name: string, data: unknown) {
  const blob = new Blob(
    [typeof data === "string" ? data : JSON.stringify(data, null, 2)],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
