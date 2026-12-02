import {
  LayoutDashboard,
  Network,
  Monitor,
  TableProperties,
  Layers,
  Activity,
  GitBranch,
  FlaskConical,
  ChartNoAxesCombined,
  Files,
  Terminal,
  Settings,
  MessageSquare,
  ScanLine,
  Plug,
  Database,
  School,
} from "lucide-react";
export const serverNavigation = [
  { slug: "", title: "Overview", icon: LayoutDashboard },
  { slug: "classroom", title: "Classroom", icon: School },
  { slug: "topology", title: "Network Topology", icon: Network },
  { slug: "agents", title: "Connected Agents", icon: Monitor },
  { slug: "mac-table", title: "MAC Address Table", icon: TableProperties },
  { slug: "vlans", title: "VLAN Manager", icon: Layers },
  { slug: "traffic", title: "Traffic Monitor", icon: Activity },
  { slug: "flows", title: "Flow Inspector", icon: GitBranch },
  { slug: "fault-injection", title: "Fault Injection", icon: FlaskConical },
  { slug: "metrics", title: "Performance Metrics", icon: ChartNoAxesCombined },
  { slug: "transfers", title: "Transfer History", icon: Files },
  { slug: "history", title: "Historical Data", icon: Database },
  { slug: "logs", title: "Event Logs", icon: Terminal },
  { slug: "settings", title: "Settings", icon: Settings },
];
export const agentNavigation = [
  { slug: "", title: "Overview", icon: LayoutDashboard },
  { slug: "messages", title: "Messages", icon: MessageSquare },
  { slug: "transfers", title: "File Transfers", icon: Files },
  { slug: "frames", title: "Frame Inspector", icon: ScanLine },
  { slug: "metrics", title: "Agent Metrics", icon: ChartNoAxesCombined },
  { slug: "connection", title: "Connection Settings", icon: Plug },
];
export function serverTitle(slug: string) {
  return serverNavigation.find((n) => n.slug === slug)?.title ?? "Unavailable";
}
export function agentTitle(slug: string) {
  return agentNavigation.find((n) => n.slug === slug)?.title ?? "Unavailable";
}
