import {
  AckValidationError,
  validateAckFrame,
  type DecodedNfpFrame,
  type NfpFrame,
} from "../nfp";
import type {
  BrowserTransmission,
  TimerScheduler,
  TransmissionState,
} from "./types";

interface MutableTransmission {
  transmissionId: string;
  originSessionId: string;
  destinationSessionId: string;
  sourceMac: string;
  destinationMac: string;
  vlanId: number;
  sequenceNumber: number;
  frameType: NfpFrame["frameType"];
  payloadBytes: number;
  createdAt: number;
  createdWallClockAt: number;
  applicationLabel: string | null;
  attemptCount: number;
  retryCount: number;
  state: TransmissionState;
  completionReason: string | null;
  rttMs: number | null;
  deliveryDurationMs: number | null;
  lastAttemptAt: number;
  raw: Uint8Array;
  frame: NfpFrame;
}

export interface ReliabilityCallbacks {
  sendExactBytes(raw: Uint8Array): void;
  onAttempt(transmission: BrowserTransmission, retransmission: boolean): void;
  onTimeout(transmission: BrowserTransmission): void;
  onTerminal(transmission: BrowserTransmission): void;
}

export interface StartTransmission {
  transmissionId: string;
  originSessionId: string;
  destinationSessionId: string;
  sourceMac: string;
  destinationMac: string;
  frame: NfpFrame;
  raw: Uint8Array;
  applicationLabel?: string | null;
}

function publicTransmission(value: MutableTransmission): BrowserTransmission {
  return Object.freeze({
    transmissionId: value.transmissionId,
    originSessionId: value.originSessionId,
    destinationSessionId: value.destinationSessionId,
    sourceMac: value.sourceMac,
    destinationMac: value.destinationMac,
    vlanId: value.vlanId,
    sequenceNumber: value.sequenceNumber,
    frameType: value.frameType,
    payloadBytes: value.payloadBytes,
    createdAt: value.createdAt,
    createdWallClockAt: value.createdWallClockAt,
    applicationLabel: value.applicationLabel,
    attemptCount: value.attemptCount,
    retryCount: value.retryCount,
    state: value.state,
    completionReason: value.completionReason,
    rttMs: value.rttMs,
    deliveryDurationMs: value.deliveryDurationMs,
  });
}

export class StopAndWaitController {
  #pending: MutableTransmission | null = null;
  #timeout: unknown = null;
  #timeoutGeneration = 0;

  constructor(
    private readonly scheduler: TimerScheduler,
    private readonly ackTimeoutMs: number,
    private readonly maxRetransmissions: number,
    private readonly callbacks: ReliabilityCallbacks,
  ) {}

  pending(): BrowserTransmission | null {
    return this.#pending ? publicTransmission(this.#pending) : null;
  }

  begin(input: StartTransmission): BrowserTransmission {
    if (this.#pending)
      throw new Error("Stop-and-Wait already has one pending transmission");
    const now = this.scheduler.now();
    const pending: MutableTransmission = {
      transmissionId: input.transmissionId,
      originSessionId: input.originSessionId,
      destinationSessionId: input.destinationSessionId,
      sourceMac: input.sourceMac,
      destinationMac: input.destinationMac,
      vlanId: input.frame.vlanId,
      sequenceNumber: input.frame.sequenceNumber,
      frameType: input.frame.frameType,
      payloadBytes: input.frame.payload.length,
      createdAt: now,
      createdWallClockAt: Date.now(),
      applicationLabel: input.applicationLabel ?? null,
      attemptCount: 1,
      retryCount: 0,
      state: "WAITING_ACK",
      completionReason: null,
      rttMs: null,
      deliveryDurationMs: null,
      lastAttemptAt: now,
      raw: input.raw.slice(),
      frame: input.frame,
    };
    this.#pending = pending;
    try {
      this.callbacks.sendExactBytes(pending.raw);
      this.callbacks.onAttempt(publicTransmission(pending), false);
      this.#scheduleTimeout(pending);
      return publicTransmission(pending);
    } catch (error) {
      this.#finish(
        pending,
        "FAILED",
        `transport write failed: ${String(error)}`,
      );
      throw error;
    }
  }

  acceptAck(
    ackFrame: DecodedNfpFrame,
    envelopeOriginSessionId: string,
  ): BrowserTransmission {
    const pending = this.#pending;
    if (!pending) throw new AckValidationError("no pending transmission");
    if (envelopeOriginSessionId !== pending.destinationSessionId)
      throw new AckValidationError(
        "ACK envelope origin does not match destination session",
      );
    validateAckFrame(ackFrame, {
      acknowledgingSessionId: pending.originSessionId,
      sentFrame: pending.frame,
    });
    const now = this.scheduler.now();
    pending.deliveryDurationMs = Math.max(0, now - pending.createdAt);
    pending.rttMs =
      pending.retryCount === 0 ? pending.deliveryDurationMs : null;
    pending.completionReason = "validated ACK";
    return this.#finish(pending, "DELIVERED", pending.completionReason);
  }

  fail(reason: string): BrowserTransmission | null {
    const pending = this.#pending;
    if (!pending) return null;
    return this.#finish(pending, "FAILED", reason);
  }

  dispose(): void {
    this.fail("engine disposed");
    this.#clearTimeout();
  }

  #scheduleTimeout(pending: MutableTransmission): void {
    this.#clearTimeout();
    const generation = ++this.#timeoutGeneration;
    this.#timeout = this.scheduler.setTimeout(() => {
      if (
        generation !== this.#timeoutGeneration ||
        this.#pending !== pending ||
        pending.state !== "WAITING_ACK"
      )
        return;
      this.#onTimeout(pending);
    }, this.ackTimeoutMs);
  }

  #onTimeout(pending: MutableTransmission): void {
    if (this.#pending !== pending) return;
    if (pending.retryCount >= this.maxRetransmissions) {
      this.#finish(pending, "FAILED", "ACK retry limit reached");
      return;
    }
    this.callbacks.onTimeout(publicTransmission(pending));
    pending.state = "RETRANSMITTING";
    pending.retryCount += 1;
    pending.attemptCount += 1;
    pending.lastAttemptAt = this.scheduler.now();
    try {
      this.callbacks.sendExactBytes(pending.raw);
      this.callbacks.onAttempt(publicTransmission(pending), true);
      pending.state = "WAITING_ACK";
      this.#scheduleTimeout(pending);
    } catch (error) {
      this.#finish(
        pending,
        "FAILED",
        `transport write failed: ${String(error)}`,
      );
    }
  }

  #finish(
    pending: MutableTransmission,
    state: Extract<TransmissionState, "DELIVERED" | "FAILED">,
    reason: string,
  ): BrowserTransmission {
    if (this.#pending !== pending) return publicTransmission(pending);
    this.#pending = null;
    this.#clearTimeout();
    pending.state = state;
    pending.completionReason = reason;
    if (state === "FAILED") {
      pending.rttMs = null;
      pending.deliveryDurationMs = null;
    }
    const terminal = publicTransmission(pending);
    this.callbacks.onTerminal(terminal);
    return terminal;
  }

  #clearTimeout(): void {
    this.#timeoutGeneration += 1;
    if (this.#timeout !== null) this.scheduler.clearTimeout(this.#timeout);
    this.#timeout = null;
  }
}
