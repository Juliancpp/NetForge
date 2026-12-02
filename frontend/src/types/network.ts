export type ConnectionState =
  "disconnected" | "connecting" | "connected" | "reconnecting" | "error";
export interface ConnectivityState {
  serverApi: ConnectionState;
  agentApi: ConnectionState;
  agentEvents: ConnectionState;
  serverError: string | null;
  agentError: string | null;
}
export interface Agent {
  id: string;
  hostname: string;
  ip: string;
  mac: string;
  vlan: number;
  status: "online" | "offline";
  heartbeat: string;
  duration: string;
  sessionId?: string;
  connectedMonotonic?: number;
  lastHeartbeatMonotonic?: number;
  clientType?: "browser" | "native" | "unknown";
}
export interface VLAN {
  id: number;
  name: string;
  tone: "cyan" | "violet" | "amber";
}
export type FrameType = "DATA" | "ACK" | "CONTROL";
export interface NetworkFrame {
  id: string;
  timestamp: string;
  source: string;
  destination: string;
  sourceMac: string;
  destinationMac: string;
  vlan: number;
  type: FrameType;
  sequence: number;
  length: number;
  payload: string;
  crc: "Valid" | "Error";
  expectedCrc: string;
  receivedCrc: string;
  decision: "FORWARD" | "FLOOD" | "VLAN_DROP";
  delivery: "Delivered" | "Dropped" | "Retransmitting";
  retry: number;
}
export interface MacTableEntry {
  mac: string;
  agent: string;
  vlan: number;
  lastSeen: string;
  age: string;
  status: "Learned" | "Static";
  sessionId?: string;
  portId?: string;
  lastSeenMonotonic?: number;
}
export interface NetworkEvent {
  id: string;
  timestamp: string;
  category: string;
  severity: "info" | "warning" | "error" | "success";
  message: string;
  source: string;
  destination: string;
  sequence: number;
  details: Record<string, unknown>;
}
export interface FaultRuleView {
  id: string;
  type: "drop_frame" | "drop_ack" | "corrupt_frame";
  status: "armed" | "triggered";
  source: string | null;
  destination: string | null;
  frameType: string | null;
}
export interface PausedLinkView {
  source: string | null;
  destination: string | null;
}
export interface NetworkConditionView {
  id: string;
  source: string | null;
  destination: string | null;
  latencyMs: number;
  jitterMs: number;
  packetLossPercent: number;
  bitErrorRate: number;
  active: boolean;
}
export interface ServerMetricDetails {
  filteredFrames: number;
  floodCopies: number;
  vlanDrops: number;
  schedulerCapacity: number;
  schedulerOverflow: number;
  schedulerActive: number | null;
  rejectedFrames: number;
  ackDrops: number;
  corruptedCopies: number;
  packetLossDrops: number;
}
export interface MetricPoint {
  time: string;
  observedAtMs?: number;
  rtt: number | null;
  throughput: number | null;
  fps: number | null;
  retransmissions: number | null;
  crc: number | null;
  loss: number | null;
  duration: number | null;
}
export interface NetworkMetrics {
  connectedAgents: number;
  onlineNodes: number;
  vlanMembers: number;
  learnedMacs: number;
  frames: number;
  forwarded: number;
  flooded: number;
  faultDrops: number;
  schedulerQueueDepth: number;
  agentTransmissions: number;
  agentNfpBytes: number;
  rtt: number | null;
  throughput: number | null;
  retransmissions: number;
  crcErrors: number;
  dropped: number;
  activeTransfers: number;
  history: MetricPoint[];
}
export interface FileTransfer {
  id: string;
  name: string;
  source: string;
  destination: string;
  size: string;
  progress: number;
  duration: string;
  throughput: string;
  frames: number;
  chunks: number;
  acknowledged: number;
  retransmissions: number;
  crcErrors: number;
  status: "Completed" | "Transferring" | "Failed";
  received: boolean;
  direction: "incoming" | "outgoing";
  rawStatus: string;
  totalBytes: number;
  confirmedBytes: number;
  totalChunks: number;
  completedChunks: number;
  failureReason: string | null;
  downloadAvailable: boolean;
  goodputBytesPerSecond: number | null;
  nfpBytesPerSecond: number | null;
}
export interface AgentPeer {
  nodeId: string;
  mac: string;
  vlan: number;
  status: "online" | "offline";
  sessionId: string;
}
export interface AgentMessage {
  id: string;
  direction: "incoming" | "outgoing";
  content: string | null;
  sourceMac: string;
  destinationMac: string;
  sequence: number;
  vlan: number;
  state: string;
  attempts: number;
  retransmissions: number;
  rttMs: number | null;
  deliveryDurationMs: number | null;
  failureReason: string | null;
  monotonicTime: number;
}
export interface AgentFrameView {
  id: string;
  timestamp: string;
  monotonicTime: number;
  direction: "sent" | "received";
  frameType: string;
  sourceMac: string;
  destinationMac: string;
  vlan: number;
  sequence: number;
  payloadLength: number;
  crc32: string;
  status: string;
  hexadecimal: string;
  originSessionId: string | null;
  acknowledgedFrameType: string | null;
}
export interface AgentMetricDetails {
  totalAttempts: number;
  successfulTransportSends: number;
  timeouts: number;
  acksSent: number;
  acksReceived: number;
  validAcks: number;
  rejectedAcks: number;
  duplicateFrames: number;
  deliveredTransmissions: number;
  failedTransmissions: number;
  payloadBytesTransmitted: number;
  payloadBytesReceived: number;
  nfpBytesTransmitted: number;
  nfpBytesReceived: number;
  lastRttMs: number | null;
  averageDeliveryDurationMs: number | null;
}
export interface PersistenceHealthView {
  enabled: boolean;
  available: boolean;
  queueDepth: number;
  queueCapacity: number;
  recordsWritten: number;
  recordsDropped: number;
  writeErrors: number;
  lastSuccessfulWrite: string | null;
}
export interface DistributedTelemetryView {
  nodeId: string;
  virtualMac: string;
  vlan: number;
  sessionId: string;
  processInstanceId: string | null;
  reportSequence: number | null;
  measurementTimestamp: string | null;
  receivedAt: string | null;
  ageSeconds: number | null;
  status: "AVAILABLE" | "STALE" | "OFFLINE" | "NOT_REPORTED";
  metrics: Record<string, number | null> | null;
}
export interface DistributedTransmissionView {
  id: string;
  reportingNodeId: string;
  reportingSessionId: string;
  telemetryStatus: string;
  originSessionId: string;
  sourceMac: string;
  destinationMac: string;
  vlan: number;
  sequence: number;
  frameType: string;
  state: string;
  attempts: number;
  retransmissions: number;
  rttMs: number | null;
  durationMs: number | null;
  failureReason: string | null;
}
export interface DistributedTransferView {
  id: string;
  reportingNodeId: string;
  reportingSessionId: string;
  telemetryStatus: string;
  direction: "incoming" | "outgoing";
  source: string;
  destination: string;
  vlan: number;
  status: string;
  totalBytes: number;
  confirmedBytes: number;
  totalChunks: number;
  completedChunks: number;
  retransmissions: number | null;
  durationMs: number | null;
  goodput: number | null;
  nfpRate: number | null;
  integrityVerified: boolean | null;
}
export type ExperimentAction =
  | "Drop Next ACK"
  | "Drop Next Frame"
  | "Corrupt Next Frame"
  | "Pause Link"
  | "Restore Link";
export interface ExperimentRule {
  id: string;
  action: ExperimentAction;
  source: string;
  destination: string;
  state: "Ready" | "Armed" | "Triggered" | "Completed" | "Failed";
  timestamp: string;
}
export interface NetworkConditions {
  latency: number;
  jitter: number;
  packetLoss: number;
  bitErrorRate: number;
}
export interface CommandResult {
  success: boolean;
  message: string;
}
export interface Message {
  id: string;
  source: string;
  destination: string;
  text: string;
  timestamp: string;
  sequence: number;
  status:
    | "Pending"
    | "Sent"
    | "Awaiting ACK"
    | "Delivered"
    | "Retransmitting"
    | "Failed";
  crc: string;
  rtt: number | null;
}
export interface ConnectionSettings {
  name: string;
  address: string;
  port: string;
  apiUrl: string;
  wsUrl: string;
  heartbeat: number;
  ackTimeout: number;
  maxRetries: number;
  macAging: number;
}
export interface AgentIdentityView {
  nodeId: string;
  hostname: string;
  virtualMac: string;
  serverUrl: string;
  vlanId: number | null;
  peers: number;
  lastError: string | null;
}
export interface NetworkSnapshot {
  agents: Agent[];
  vlans: VLAN[];
  macTable: MacTableEntry[];
  frames: NetworkFrame[];
  events: NetworkEvent[];
  serverEvents: NetworkEvent[];
  agentEvents: NetworkEvent[];
  faultRules: FaultRuleView[];
  pausedLinks: PausedLinkView[];
  networkConditions: NetworkConditionView[];
  serverMetricDetails: ServerMetricDetails;
  metrics: NetworkMetrics;
  transfers: FileTransfer[];
  experiments: ExperimentRule[];
  conditions: NetworkConditions;
  messages: Message[];
  agentPeers: AgentPeer[];
  agentMessages: AgentMessage[];
  agentFrames: AgentFrameView[];
  agentMetricDetails: AgentMetricDetails;
  distributedTelemetry: DistributedTelemetryView[];
  distributedTransmissions: DistributedTransmissionView[];
  distributedTransfers: DistributedTransferView[];
  agentReportedMetrics: Record<string, number | null>;
  serverPersistence: PersistenceHealthView | null;
  agentPersistence: PersistenceHealthView | null;
  connection: ConnectionState;
  connectivity: ConnectivityState;
  agentIdentity: AgentIdentityView | null;
  settings: ConnectionSettings;
  session: string;
  version: string;
  uptime: string;
  updatedAt: string;
}
export type NetworkCommand =
  | { type: "change-vlan"; agentId: string; vlan: number }
  | { type: "create-vlan"; id: number; name: string }
  | { type: "rename-vlan"; id: number; name: string }
  | { type: "clear-mac" }
  | {
      type: "experiment";
      action: ExperimentAction;
      source: string;
      destination: string;
    }
  | { type: "conditions"; conditions: NetworkConditions }
  | { type: "connect"; settings: ConnectionSettings }
  | { type: "disconnect" }
  | { type: "settings"; settings: ConnectionSettings }
  | { type: "message"; destination: string; text: string }
  | { type: "file"; destination: string; name: string; size: number };
export interface NetworkService {
  getSnapshot: () => NetworkSnapshot;
  subscribe: (listener: () => void) => () => void;
  dispatch: (command: NetworkCommand) => Promise<CommandResult>;
  refresh: () => Promise<void>;
  isMock: boolean;
}
