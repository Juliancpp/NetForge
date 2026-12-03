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
  { slug: "", title: "Resumen general", icon: LayoutDashboard },
  { slug: "classroom", title: "Aula interactiva", icon: School },
  { slug: "topology", title: "Topología de red", icon: Network },
  { slug: "flow", title: "Flujo de comunicación", icon: GitBranch },
  { slug: "agents", title: "Agentes conectados", icon: Monitor },
  { slug: "mac-table", title: "Tabla MAC", icon: TableProperties },
  { slug: "vlans", title: "Gestor de VLAN", icon: Layers },
  { slug: "traffic", title: "Monitor de tráfico", icon: Activity },
  { slug: "flows", title: "Flujos NFP", icon: GitBranch },
  { slug: "fault-injection", title: "Simulación de fallos", icon: FlaskConical },
  { slug: "metrics", title: "Métricas de rendimiento", icon: ChartNoAxesCombined },
  { slug: "transfers", title: "Historial de transferencias", icon: Files },
  { slug: "history", title: "Historial persistente", icon: Database },
  { slug: "logs", title: "Registro de eventos", icon: Terminal },
  { slug: "settings", title: "Acceso administrativo", icon: Settings },
];
export const agentNavigation = [
  { slug: "", title: "Resumen general", icon: LayoutDashboard },
  { slug: "messages", title: "Mensajes", icon: MessageSquare },
  { slug: "transfers", title: "Transferencias de archivos", icon: Files },
  { slug: "frames", title: "Inspector de tramas", icon: ScanLine },
  { slug: "metrics", title: "Métricas del agente", icon: ChartNoAxesCombined },
  { slug: "connection", title: "Configuración de conexión", icon: Plug },
];
export function serverTitle(slug: string) {
  return serverNavigation.find((n) => n.slug === slug)?.title ?? "No disponible";
}
export function agentTitle(slug: string) {
  return agentNavigation.find((n) => n.slug === slug)?.title ?? "No disponible";
}
