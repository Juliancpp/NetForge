import {
  BrowserAgentEngine,
  createBrowserAgentIdentity,
  type BrowserAgentSnapshot,
} from "./lib/browser-agent";

interface HarnessCreateOptions {
  readonly name: string;
  readonly nodeId: string;
  readonly virtualMac: string;
  readonly serverWebSocketUrl: string;
  readonly serverRestUrl: string;
}

interface HarnessMessage {
  readonly sourceMac: string;
  readonly destinationMac: string;
  readonly sequenceNumber: number;
  readonly text: string | null;
  readonly payload: readonly number[];
}

type HarnessSnapshot = Omit<BrowserAgentSnapshot, "receivedMessages"> & {
  readonly receivedMessages: readonly HarnessMessage[];
};

interface BrowserAgentHarnessApi {
  create(options: HarnessCreateOptions): HarnessSnapshot;
  connect(name: string): Promise<HarnessSnapshot>;
  disconnect(name: string): Promise<HarnessSnapshot>;
  send(name: string, destinationMac: string, content: string): HarnessSnapshot;
  snapshot(name: string): HarnessSnapshot;
  names(): readonly string[];
  dispose(name?: string): Promise<void>;
}

declare global {
  interface Window {
    netforgeBrowserHarness: BrowserAgentHarnessApi;
  }
}

const engines = new Map<string, BrowserAgentEngine>();
const subscriptions = new Map<string, () => void>();
const stateElement = document.querySelector<HTMLPreElement>(
  "#browser-agent-state",
);

function requireEngine(name: string): BrowserAgentEngine {
  const engine = engines.get(name);
  if (!engine)
    throw new Error(`unknown Browser Agent harness instance: ${name}`);
  return engine;
}

function publicSnapshot(snapshot: BrowserAgentSnapshot): HarnessSnapshot {
  return {
    ...snapshot,
    receivedMessages: snapshot.receivedMessages.map((message) => ({
      sourceMac: message.sourceMac,
      destinationMac: message.destinationMac,
      sequenceNumber: message.sequenceNumber,
      text: message.text,
      payload: Array.from(message.payload),
    })),
  };
}

function render(): void {
  if (!stateElement) return;
  const state = Object.fromEntries(
    [...engines].map(([name, engine]) => [
      name,
      publicSnapshot(engine.getSnapshot()),
    ]),
  );
  stateElement.textContent = JSON.stringify(state, null, 2);
}

async function disposeOne(name: string): Promise<void> {
  subscriptions.get(name)?.();
  subscriptions.delete(name);
  const engine = engines.get(name);
  engines.delete(name);
  if (engine) await engine.dispose();
}

window.netforgeBrowserHarness = {
  create(options) {
    if (engines.has(options.name))
      throw new Error(
        `Browser Agent harness name already exists: ${options.name}`,
      );
    const engine = new BrowserAgentEngine(
      createBrowserAgentIdentity(options.nodeId, options.virtualMac),
      {
        serverWebSocketUrl: options.serverWebSocketUrl,
        serverRestUrl: options.serverRestUrl,
      },
    );
    engines.set(options.name, engine);
    subscriptions.set(options.name, engine.subscribe(render));
    render();
    return publicSnapshot(engine.getSnapshot());
  },
  async connect(name) {
    await requireEngine(name).connect();
    render();
    return publicSnapshot(requireEngine(name).getSnapshot());
  },
  async disconnect(name) {
    await requireEngine(name).disconnect();
    render();
    return publicSnapshot(requireEngine(name).getSnapshot());
  },
  send(name, destinationMac, content) {
    const engine = requireEngine(name);
    engine.sendMessage(destinationMac, content);
    render();
    return publicSnapshot(engine.getSnapshot());
  },
  snapshot(name) {
    return publicSnapshot(requireEngine(name).getSnapshot());
  },
  names() {
    return [...engines.keys()];
  },
  async dispose(name) {
    if (name) await disposeOne(name);
    else await Promise.all([...engines.keys()].map(disposeOne));
    render();
  },
};

window.addEventListener("pagehide", () => {
  void window.netforgeBrowserHarness.dispose();
});
render();
