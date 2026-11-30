import { createAgentApi } from "@/lib/api/agent";
import { createApiClient } from "@/lib/api/client";
import { getApiConfig } from "@/lib/api/config";
import { service } from "@/services/network";

const config = getApiConfig();
const api = createAgentApi(
  createApiClient(config.agentRestUrl, config.requestTimeoutMs),
);

async function refresh<T>(operation: Promise<T>) {
  const result = await operation;
  await service.refresh();
  return result;
}

export const agentActions = {
  connect: (serverUrl: string) => refresh(api.connect(serverUrl)),
  disconnect: () => refresh(api.disconnect()),
  sendMessage: (destinationMac: string, content: string) =>
    refresh(api.sendMessage(destinationMac, content)),
  upload: (file: File, destinationMac: string) =>
    refresh(api.upload(file, destinationMac)),
  async download(transferId: string, fallbackName: string) {
    const result = await api.download(transferId);
    const url = URL.createObjectURL(result.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = result.filename ?? fallbackName;
    link.click();
    URL.revokeObjectURL(url);
  },
};
