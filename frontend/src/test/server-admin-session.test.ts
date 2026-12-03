import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { createServerAdmin } from "@/services/server-admin";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function setup() {
  const api = {
    verifyAdminSession: vi.fn().mockResolvedValue({ authenticated: true }),
    clearMacTable: vi.fn().mockResolvedValue({ cleared: 1 }),
    assignVlan: vi.fn().mockResolvedValue({}),
    createFault: vi.fn().mockResolvedValue({}),
    cancelFault: vi.fn().mockResolvedValue({ cancelled: true }),
    pauseLink: vi.fn().mockResolvedValue({ status: "paused" }),
    restoreLink: vi.fn().mockResolvedValue({ status: "restored" }),
    putCondition: vi.fn().mockResolvedValue({}),
    deleteCondition: vi.fn().mockResolvedValue({ deleted: 1 }),
  };
  const refresh = vi.fn().mockResolvedValue(undefined);
  const admin = createServerAdmin(api as never, refresh);
  return { admin, api, refresh };
}

describe("centralized administrator session", () => {
  it("normalizes whitespace and authenticates only after HTTP 200", async () => {
    const { admin, api } = setup();
    const verification = deferred<{ authenticated: true }>();
    api.verifyAdminSession.mockReturnValueOnce(verification.promise);

    const pending = admin.authenticate(" \n classroom-secret \t");
    expect(admin.getSnapshot().status).toBe("verifying");
    expect(admin.hasToken()).toBe(false);
    expect(api.verifyAdminSession).toHaveBeenCalledWith("classroom-secret");

    verification.resolve({ authenticated: true });
    await expect(pending).resolves.toBe(true);
    expect(admin.getSnapshot()).toEqual({
      status: "authenticated",
      error: null,
    });
  });

  it("rejects an absent credential without contacting the backend", async () => {
    const { admin, api } = setup();

    await expect(admin.authenticate(" \n\t ")).resolves.toBe(false);

    expect(api.verifyAdminSession).not.toHaveBeenCalled();
    expect(admin.getSnapshot().status).toBe("rejected");
  });

  it("reports an invalid credential returned as HTTP 403", async () => {
    const { admin, api } = setup();
    api.verifyAdminSession.mockRejectedValueOnce(
      new ApiError("forbidden", "/api/v1/admin/session", 403),
    );

    await expect(admin.authenticate("incorrect")).resolves.toBe(false);

    expect(admin.getSnapshot().status).toBe("rejected");
    expect(admin.getSnapshot().error).toMatch(/no es válida/i);
  });

  it("reports connectivity errors separately", async () => {
    const { admin, api } = setup();
    api.verifyAdminSession.mockRejectedValueOnce(
      new ApiError("offline", "/api/v1/admin/session", null),
    );

    await expect(admin.authenticate("secret")).resolves.toBe(false);

    expect(admin.getSnapshot().status).toBe("connection-error");
    expect(admin.getSnapshot().error).toMatch(/no está disponible/i);
  });

  it("reuses the validated credential for every protected operation", async () => {
    const { admin, api } = setup();
    await admin.authenticate("shared-secret");

    await admin.clearMacTable();
    await admin.assignVlan("node-a", 20);
    await admin.createFault({
      fault_type: "drop_ack",
      source_node_id: "node-a",
      destination_node_id: "node-b",
      frame_type: "DATA",
    });
    await admin.cancelFault("rule-1");
    await admin.pauseLink("node-a", "node-b");
    await admin.restoreLink("node-a", "node-b");
    await admin.putCondition({
      condition_id: "ui-node-a-node-b",
      source_node_id: "node-a",
      destination_node_id: "node-b",
      latency_ms: 10,
      jitter_ms: 1,
      packet_loss: 2,
      bit_error_rate: 0,
    });
    await admin.deleteCondition("ui-node-a-node-b");

    for (const call of [
      api.clearMacTable.mock.calls[0],
      api.assignVlan.mock.calls[0],
      api.createFault.mock.calls[0],
      api.cancelFault.mock.calls[0],
      api.pauseLink.mock.calls[0],
      api.restoreLink.mock.calls[0],
      api.putCondition.mock.calls[0],
      api.deleteCondition.mock.calls[0],
    ]) {
      expect(call).toContain("shared-secret");
    }
  });

  it("invalidates the current session after a protected HTTP 403", async () => {
    const { admin, api } = setup();
    await admin.authenticate("expired-secret");
    api.assignVlan.mockRejectedValueOnce(
      new ApiError("forbidden", "/api/v1/nodes/node-a/vlan", 403),
    );

    await expect(admin.assignVlan("node-a", 20)).rejects.toThrow(
      /autentícate nuevamente/i,
    );

    expect(admin.getSnapshot().status).toBe("rejected");
    expect(admin.hasToken()).toBe(false);
  });

  it("does not let an old 403 invalidate a newer session", async () => {
    const { admin, api } = setup();
    await admin.authenticate("old-secret");
    const oldRequest = deferred<never>();
    api.assignVlan.mockReturnValueOnce(oldRequest.promise);
    const oldOperation = admin.assignVlan("node-a", 20);

    await admin.authenticate("new-secret");
    oldRequest.reject(
      new ApiError("forbidden", "/api/v1/nodes/node-a/vlan", 403),
    );
    await expect(oldOperation).rejects.toBeInstanceOf(ApiError);

    expect(admin.getSnapshot().status).toBe("authenticated");
    await admin.pauseLink("node-a", "node-b");
    expect(api.pauseLink).toHaveBeenCalledWith(
      "node-a",
      "node-b",
      "new-secret",
    );
  });

  it("clears the in-memory credential on logout", async () => {
    const { admin, api } = setup();
    await admin.authenticate("temporary-secret");

    admin.logout();

    expect(admin.getSnapshot().status).toBe("unauthenticated");
    expect(admin.hasToken()).toBe(false);
    await expect(admin.clearMacTable()).rejects.toThrow(/inicia la sesión/i);
    expect(api.clearMacTable).not.toHaveBeenCalled();
  });
});
