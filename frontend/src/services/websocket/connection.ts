import type { ConnectionState, NetworkEvent } from '@/types/network';
export class NetworkSocket {
 private socket:WebSocket|null=null; private retry:ReturnType<typeof setTimeout>|null=null; private stopped=true;
 private events=new Set<(event:NetworkEvent)=>void>(); private states=new Set<(state:ConnectionState)=>void>();
 constructor(private readonly url:string){}
 onEvent(listener:(event:NetworkEvent)=>void){this.events.add(listener);return()=>this.events.delete(listener);}
 onState(listener:(state:ConnectionState)=>void){this.states.add(listener);return()=>this.states.delete(listener);}
 private state(value:ConnectionState){this.states.forEach(fn=>fn(value));}
 connect(){if(!this.url){this.state('error');return;}this.stopped=false;this.state('connecting');try{this.socket=new WebSocket(this.url);this.socket.onopen=()=>this.state('connected');this.socket.onmessage=event=>{try{const parsed:unknown=JSON.parse(String(event.data));if(typeof parsed==='object'&&parsed!==null&&'category'in parsed&&'id'in parsed)this.events.forEach(fn=>fn(parsed as NetworkEvent));}catch{this.state('error');}};this.socket.onerror=()=>this.state('error');this.socket.onclose=()=>{if(this.stopped)return;this.state('reconnecting');this.retry=setTimeout(()=>this.connect(),3000);};}catch{this.state('error');}}
 disconnect(){this.stopped=true;if(this.retry)clearTimeout(this.retry);this.retry=null;this.socket?.close();this.socket=null;this.state('disconnected');}
 dispose(){this.disconnect();this.events.clear();this.states.clear();}
}
