import type { NetworkSnapshot, NetworkEvent, NetworkFrame } from '@/types/network';
const agents: NetworkSnapshot['agents'] = [
 { id: 'NODE-A', hostname: 'julian-workstation', ip: '192.168.1.101', mac: '02:4E:46:00:00:01', vlan: 10, status: 'online', heartbeat: '1s ago', duration: '02:34:18' },
 { id: 'NODE-B', hostname: 'mateo-laptop', ip: '192.168.1.102', mac: '02:4E:46:00:00:02', vlan: 10, status: 'online', heartbeat: '2s ago', duration: '02:31:42' },
 { id: 'NODE-C', hostname: 'lab-station-03', ip: '192.168.1.103', mac: '02:4E:46:00:00:03', vlan: 20, status: 'online', heartbeat: '1s ago', duration: '01:48:05' },
];
const scenarios = [
 ['FRAME_RECEIVED', 'success', 'NODE-B received frame #1042 from NODE-A'],
 ['ACK_RECEIVED', 'success', 'Acknowledgment received · sequence 1042'],
 ['FORWARD', 'info', 'Known destination · frame forwarded to NODE-B'],
 ['MAC_LEARNED', 'info', 'Learned 02:4E:46:00:00:02 on NODE-B'],
 ['FLOOD', 'warning', 'Unknown destination · flooded within VLAN 10'],
 ['VLAN_DROP', 'warning', 'NODE-A → NODE-C blocked by VLAN isolation'],
 ['CRC_ERROR', 'error', 'CRC mismatch detected · frame #1037 discarded'],
 ['TIMEOUT', 'warning', 'ACK timeout · sequence 1036 · retry scheduled'],
 ['RETRANSMISSION', 'warning', 'Frame #1036 retransmitted · attempt 2'],
 ['DUPLICATE_DETECTED', 'info', 'Duplicate sequence 1036 detected at NODE-B'],
 ['CRC_OK', 'success', 'Frame integrity validated at receiver'],
 ['ACK_SENT', 'info', 'NODE-B acknowledged sequence 1035'],
 ['FRAME_SENT', 'info', 'NODE-A transmitted DATA frame to NODE-B'],
] as const;
const events: NetworkEvent[] = scenarios.map((s, i) => ({ id: `EVT-${1042-i}`, timestamp: `14:32:${String(48-i*2).padStart(2,'0')}.${String(128+i*17).padStart(3,'0')}`, category: s[0], severity: s[1], message: s[2], source: 'NODE-A', destination: s[0] === 'VLAN_DROP' ? 'NODE-C' : 'NODE-B', sequence: 1042-i, details: { session: 'LAB-2026-0042', vlan: 10, sequence: 1042-i, mode: 'mock fixture' } }));
const frames: NetworkFrame[] = Array.from({ length: 28 }, (_, i) => ({ id: `NFP-${1042-i}`, timestamp: `14:32:${String(48-i).padStart(2,'0')}.${128+i*11}`, source: i%3===0 ? 'NODE-B' : 'NODE-A', destination: i%7===0 ? 'NODE-C' : i%3===0 ? 'NODE-A' : 'NODE-B', sourceMac: i%3===0 ? agents[1]?.mac ?? '' : agents[0]?.mac ?? '', destinationMac: i%3===0 ? agents[0]?.mac ?? '' : agents[1]?.mac ?? '', vlan: 10, type: i%3===0 ? 'ACK' : 'DATA', sequence: 1042-i, length: i%3===0 ? 0 : 256+i*16, payload: 'NetForge laboratory — sample frame payload', crc: i===5 ? 'Error' : 'Valid', expectedCrc: '0xA3F8C921', receivedCrc: i===5 ? '0xA3F8C920' : '0xA3F8C921', decision: i%7===0 ? 'VLAN_DROP' : i%5===0 ? 'FLOOD' : 'FORWARD', delivery: i%7===0 ? 'Dropped' : i===8 ? 'Retransmitting' : 'Delivered', retry: i===8 ? 1 : 0 }));
export function createMockSnapshot(): NetworkSnapshot {
 return { agents: agents.map(a=>({...a})), vlans: [{id:10,name:'Engineering',tone:'cyan'},{id:20,name:'Research',tone:'violet'},{id:30,name:'Guest',tone:'amber'}], macTable: agents.map(a=>({mac:a.mac,agent:a.id,vlan:a.vlan,lastSeen:'14:32:48',age:'2s',status:'Learned'})), frames, events,
 metrics: { connectedAgents:3, frames:24839, rtt:12.4, throughput:2.84, retransmissions:18, crcErrors:3, dropped:7, activeTransfers:1, history:Array.from({length:32},(_,i)=>({time:`14:${String(1+i).padStart(2,'0')}`,rtt:12+Math.sin(i*1.7)*3+(i===20?7:0),throughput:2.1+Math.sin(i*.8)*.55+Math.cos(i*2.4)*.3,fps:142+Math.sin(i)*35,retransmissions:i%7===0?3:0,crc:i%13===0?1:0,loss:i%9===0?1.2:.2,duration:3.2+Math.sin(i)*.8})) },
 transfers: [{id:'TX-0084',name:'network-capture.pcap',source:'NODE-A',destination:'NODE-B',size:'4.8 MB',progress:68,duration:'00:12',throughput:'2.62 Mbps',frames:3264,chunks:4800,acknowledged:3264,retransmissions:4,crcErrors:0,status:'Transferring',received:false},{id:'TX-0083',name:'experiment-results.csv',source:'NODE-B',destination:'NODE-A',size:'128 KB',progress:100,duration:'00:02',throughput:'0.51 Mbps',frames:128,chunks:128,acknowledged:128,retransmissions:0,crcErrors:0,status:'Completed',received:true},{id:'TX-0082',name:'topology-config.json',source:'NODE-A',destination:'NODE-B',size:'8 KB',progress:100,duration:'00:01',throughput:'0.06 Mbps',frames:8,chunks:8,acknowledged:8,retransmissions:1,crcErrors:0,status:'Completed',received:false}],
 experiments:[],conditions:{latency:0,jitter:0,packetLoss:0,bitErrorRate:0},messages:[{id:'MSG-1',source:'NODE-B',destination:'NODE-A',text:'Ready for the reliable transmission experiment?',timestamp:'14:30',sequence:1038,status:'Delivered',crc:'Valid',rtt:11.8},{id:'MSG-2',source:'NODE-A',destination:'NODE-B',text:'Ready. Sending the test frames on VLAN 10.',timestamp:'14:31',sequence:1039,status:'Delivered',crc:'Valid',rtt:12.4}],connection:'disconnected',settings:{name:'NODE-A',address:'',port:'8000',apiUrl:'',wsUrl:'',heartbeat:5,ackTimeout:500,maxRetries:3,macAging:300},session:'LAB-2026-0042',version:'0.1.0-dev',uptime:'02:34:18',updatedAt:'14:32:48' };
}
