import { z } from "zod";

import { NodeSchema } from "../api/types";
import type { BrowserAgentPeer, ResolvedBrowserAgentConfig } from "./types";

const NodesResponseSchema = z.object({ nodes: z.array(NodeSchema).max(1024) });

export type DiscoveryUpdate = (
  peers: readonly BrowserAgentPeer[],
  generation: number,
) => void;
export type DiscoveryError = (error: unknown, generation: number) => void;

function toPeer(node: z.infer<typeof NodeSchema>): BrowserAgentPeer {
  return Object.freeze({
    sessionId: node.session_id,
    nodeId: node.node_id,
    virtualMac: node.virtual_mac,
    vlanId: node.vlan_id,
    status: node.status,
  });
}

export class PeerDiscovery {
  #generation = 0;
  #timer: unknown = null;
  #abort: AbortController | null = null;
  #running = false;

  constructor(
    private readonly config: ResolvedBrowserAgentConfig,
    private readonly onUpdate: DiscoveryUpdate,
    private readonly onError: DiscoveryError,
  ) {}

  start(localSessionId: string): void {
    this.stop();
    this.#running = true;
    const generation = ++this.#generation;
    void this.#poll(generation, localSessionId);
  }

  stop(): void {
    this.#running = false;
    this.#generation += 1;
    if (this.#timer !== null) this.config.scheduler.clearTimeout(this.#timer);
    this.#timer = null;
    this.#abort?.abort("peer discovery stopped");
    this.#abort = null;
  }

  async refresh(localSessionId: string): Promise<readonly BrowserAgentPeer[]> {
    const generation = this.#generation;
    return this.#fetch(generation, localSessionId);
  }

  async #poll(generation: number, localSessionId: string): Promise<void> {
    try {
      const peers = await this.#fetch(generation, localSessionId);
      if (this.#running && generation === this.#generation)
        this.onUpdate(peers, generation);
    } catch (error) {
      if (this.#running && generation === this.#generation)
        this.onError(error, generation);
    } finally {
      if (this.#running && generation === this.#generation)
        this.#timer = this.config.scheduler.setTimeout(
          () => void this.#poll(generation, localSessionId),
          this.config.discoveryIntervalMs,
        );
    }
  }

  async #fetch(
    generation: number,
    localSessionId: string,
  ): Promise<readonly BrowserAgentPeer[]> {
    if (!this.config.serverRestUrl)
      throw new Error("Server REST URL is not configured");
    this.#abort?.abort("superseded peer discovery request");
    const abort = new AbortController();
    this.#abort = abort;
    const timeout = this.config.scheduler.setTimeout(
      () => abort.abort("peer discovery timeout"),
      this.config.discoveryTimeoutMs,
    );
    try {
      const response = await this.config.fetch(
        `${this.config.serverRestUrl}/nodes`,
        {
          headers: { Accept: "application/json" },
          signal: abort.signal,
        },
      );
      if (!response.ok)
        throw new Error(
          `Server node discovery returned HTTP ${response.status}`,
        );
      const result = NodesResponseSchema.safeParse(await response.json());
      if (!result.success)
        throw new Error(
          `Invalid Server /nodes response: ${result.error.message}`,
        );
      if (generation !== this.#generation)
        throw new DOMException("stale peer discovery response", "AbortError");
      return result.data.nodes
        .filter((node) => node.session_id !== localSessionId)
        .map(toPeer);
    } finally {
      this.config.scheduler.clearTimeout(timeout);
      if (this.#abort === abort) this.#abort = null;
    }
  }
}
