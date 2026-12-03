import { BrowserAgentConnectionState } from "./types";
import type { BrowserAgentSession } from "./types";

export interface MutableSessionState {
  connectionState: BrowserAgentConnectionState;
  session: BrowserAgentSession | null;
  lastError: string | null;
}

export function createSessionState(): MutableSessionState {
  return {
    connectionState: BrowserAgentConnectionState.DISCONNECTED,
    session: null,
    lastError: null,
  };
}

export function clearSession(
  state: MutableSessionState,
  connectionState: BrowserAgentConnectionState,
  error: string | null = null,
): void {
  state.session = null;
  state.connectionState = connectionState;
  state.lastError = error;
}
