import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api/client";
import { createServerApi } from "@/lib/api/server";

describe("Server administration API client", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sends the administrator token only in the required header", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ cleared: 2 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const api = createServerApi(createApiClient("http://127.0.0.1:8000", 1000));
    await expect(api.clearMacTable("session-secret")).resolves.toEqual({
      cleared: 2,
    });
    const [url, request] = fetchMock.mock.calls[0]!;
    expect(String(url)).not.toContain("session-secret");
    expect(new Headers(request?.headers).get("X-NetForge-Admin-Token")).toBe(
      "session-secret",
    );
    expect(request?.body).toBeUndefined();
  });

  it("uses the real VLAN mutation contract", async () => {
    const node = {
      session_id: "818ba172-886a-4ed2-b92a-e6f59918d98a",
      node_id: "f09-agent-b",
      virtual_mac: "02:00:00:00:00:02",
      vlan_id: 20,
      remote_ip: "127.0.0.1",
      status: "online",
      connected_monotonic: 1,
      last_heartbeat_monotonic: 2,
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ node, removed_mac_entries: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const api = createServerApi(createApiClient("http://127.0.0.1:8000", 1000));
    await api.assignVlan("f09-agent-b", 20, "admin");
    const [url, request] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:8000/api/v1/nodes/f09-agent-b/vlan");
    expect(request?.method).toBe("PUT");
    expect(request?.body).toBe(JSON.stringify({ vlan_id: 20 }));
  });
});
