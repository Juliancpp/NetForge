export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
export interface Agent { id: string; hostname: string; ip: string; mac: string; vlan: number; status: 'online' | 'offline'; heartbeat: string; duration: string }
export interface VLAN { id: number; name: string; tone: 'cyan' | 'violet' | 'amber' }
export type FrameType = 'DATA' | 'ACK' | 'CONTROL';
export interface NetworkFrame { id: string; timestamp: string; source: string; destination: string; sourceMac: string; destinationMac: string; vlan: number; type: FrameType; sequence: number; length: number; payload: string; crc: 'Valid' | 'Error'; expectedCrc: string; receivedCrc: string; decision: 'FORWARD' | 'FLOOD' | 'VLAN_DROP'; delivery: 'Delivered' | 'Dropped' | 'Retransmitting'; retry: number }
export interface MacTableEntry { mac: string; agent: string; vlan: number; lastSeen: string; age: string; status: 'Learned' | 'Static' }
export interface NetworkEvent { id: string; timestamp: string; category: string; severity: 'info' | 'warning' | 'error' | 'success'; message: string; source: string; destination: string; sequence: number; details: Record<string, string | number> }
export interface MetricPoint { time: string; rtt: number | null; throughput: number | null; fps: number | null; retransmissions: number | null; crc: number | null; loss: number | null; duration: number | null }
export interface NetworkMetrics { connectedAgents: number; frames: number; rtt: number | null; throughput: number | null; retransmissions: number; crcErrors: number; dropped: number; activeTransfers: number; history: MetricPoint[] }
export interface FileTransfer { id: string; name: string; source: string; destination: string; size: string; progress: number; duration: string; throughput: string; frames: number; chunks: number; acknowledged: number; retransmissions: number; crcErrors: number; status: 'Completed' | 'Transferring' | 'Failed'; received: boolean }
export type ExperimentAction = 'Drop Next ACK' | 'Drop Next Frame' | 'Corrupt Next Frame' | 'Pause Link' | 'Restore Link';
export interface ExperimentRule { id: string; action: ExperimentAction; source: string; destination: string; state: 'Ready' | 'Armed' | 'Triggered' | 'Completed' | 'Failed'; timestamp: string }
export interface NetworkConditions { latency: number; jitter: number; packetLoss: number; bitErrorRate: number }
export interface CommandResult { success: boolean; message: string }
export interface Message { id: string; source: string; destination: string; text: string; timestamp: string; sequence: number; status: 'Pending' | 'Sent' | 'Awaiting ACK' | 'Delivered' | 'Retransmitting' | 'Failed'; crc: string; rtt: number | null }
export interface ConnectionSettings { name: string; address: string; port: string; apiUrl: string; wsUrl: string; heartbeat: number; ackTimeout: number; maxRetries: number; macAging: number }
export interface NetworkSnapshot { agents: Agent[]; vlans: VLAN[]; macTable: MacTableEntry[]; frames: NetworkFrame[]; events: NetworkEvent[]; metrics: NetworkMetrics; transfers: FileTransfer[]; experiments: ExperimentRule[]; conditions: NetworkConditions; messages: Message[]; connection: ConnectionState; settings: ConnectionSettings; session: string; version: string; uptime: string; updatedAt: string }
export type NetworkCommand =
 | { type: 'change-vlan'; agentId: string; vlan: number }
 | { type: 'create-vlan'; id: number; name: string }
 | { type: 'rename-vlan'; id: number; name: string }
 | { type: 'clear-mac' }
 | { type: 'experiment'; action: ExperimentAction; source: string; destination: string }
 | { type: 'conditions'; conditions: NetworkConditions }
 | { type: 'connect'; settings: ConnectionSettings }
 | { type: 'disconnect' }
 | { type: 'settings'; settings: ConnectionSettings }
 | { type: 'message'; destination: string; text: string }
 | { type: 'file'; destination: string; name: string; size: number };
export interface NetworkService { getSnapshot: () => NetworkSnapshot; subscribe: (listener: () => void) => () => void; dispatch: (command: NetworkCommand) => Promise<CommandResult>; refresh: () => Promise<void>; isMock: boolean }
