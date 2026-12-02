import {
  generateUuid,
  generateVirtualMac,
  macToBytes,
  macToText,
  normalizeUuid,
  validateSourceMac,
} from "../nfp";
import type { BrowserAgentIdentity, IdentityStore } from "./types";

const NODE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export function validateNodeId(nodeId: string): string {
  if (
    typeof nodeId !== "string" ||
    nodeId.length < 1 ||
    nodeId.length > 64 ||
    !NODE_ID_PATTERN.test(nodeId)
  )
    throw new TypeError(
      "Node ID must be 1-64 characters using letters, digits, dot, underscore, or hyphen",
    );
  return nodeId;
}

export function createBrowserAgentIdentity(
  nodeId: string,
  virtualMac?: string,
): BrowserAgentIdentity {
  const mac = virtualMac
    ? macToText(validateSourceMac(macToBytes(virtualMac)))
    : macToText(generateVirtualMac());
  return Object.freeze({
    instanceId: generateUuid(),
    nodeId: validateNodeId(nodeId),
    virtualMac: mac,
  });
}

export function createEphemeralBrowserIdentity(
  prefix = "BROWSER",
): BrowserAgentIdentity {
  const safePrefix = validateNodeId(prefix);
  const suffix = generateUuid().replaceAll("-", "").slice(0, 12);
  const maximumPrefix = 64 - suffix.length - 1;
  return createBrowserAgentIdentity(
    `${safePrefix.slice(0, maximumPrefix)}-${suffix}`,
  );
}

export async function loadOrCreateBrowserIdentity(
  store: IdentityStore,
  factory: () => BrowserAgentIdentity = createEphemeralBrowserIdentity,
): Promise<BrowserAgentIdentity> {
  const stored = await store.load();
  if (stored) {
    return Object.freeze({
      instanceId: normalizeUuid(stored.instanceId),
      nodeId: validateNodeId(stored.nodeId),
      virtualMac: macToText(validateSourceMac(macToBytes(stored.virtualMac))),
    });
  }
  const created = factory();
  await store.save(created);
  return created;
}
