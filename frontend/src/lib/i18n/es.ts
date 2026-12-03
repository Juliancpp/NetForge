export interface EventDictionaryEntry {
  readonly label: string;
  readonly description: string;
}

export const EVENT_DICTIONARY: Readonly<Record<string, EventDictionaryEntry>> =
  {
    // Eventos del Servidor (Switch lógico NFP, registro, VLAN, fallos y telemetría)
    NODE_ONLINE: {
      label: "Nodo en línea",
      description:
        "El agente completó el handshake HELLO / HELLO_ACK y registró su sesión.",
    },
    NODE_OFFLINE: {
      label: "Nodo desconectado",
      description:
        "La sesión se cerró por desconexión WebSocket o expiración del heartbeat.",
    },
    HEARTBEAT: {
      label: "Heartbeat recibido",
      description:
        "El servidor confirmó que el nodo sigue activo dentro del intervalo configurado.",
    },
    MAC_LEARNED: {
      label: "Dirección MAC aprendida",
      description:
        "El switch lógico NFP asoció la MAC de origen con su puerto lógico en la VLAN activa.",
    },
    MAC_REFRESHED: {
      label: "Dirección MAC actualizada",
      description:
        "El switch lógico NFP renovó la actividad reciente de una MAC ya aprendida.",
    },
    MAC_REMOVED: {
      label: "Entrada MAC eliminada",
      description:
        "Se invalidó la entrada en la tabla MAC al desconectarse el nodo o cambiar de VLAN.",
    },
    MAC_AGED_OUT: {
      label: "Entrada MAC expirada",
      description:
        "La entrada dinámica superó el tiempo de envejecimiento (aging) y fue retirada.",
    },
    MAC_TABLE_CLEARED: {
      label: "Tabla MAC vaciada",
      description:
        "Un administrador eliminó manualmente las entradas dinámicas de la tabla MAC.",
    },
    FRAME_RECEIVED: {
      label: "Trama recibida",
      description:
        "El switch lógico aceptó una trama NFP válida y calculó su decisión de reenvío.",
    },
    FRAME_FORWARDED: {
      label: "Trama reenviada",
      description:
        "La MAC destino era conocida en la misma VLAN: envío selectivo al puerto lógico.",
    },
    FRAME_FLOODED: {
      label: "Inundación de trama",
      description:
        "La MAC destino no estaba aprendida: difusión controlada al resto de la VLAN.",
    },
    FRAME_FILTERED: {
      label: "Trama filtrada",
      description:
        "La trama fue filtrada por regla de puerto de ingreso o coincidencia local.",
    },
    FRAME_REJECTED: {
      label: "Trama rechazada",
      description:
        "La trama incumplió formato NFP, CRC32, identidad registrada o sesión activa.",
    },
    VLAN_DROP: {
      label: "Trama descartada por aislamiento VLAN",
      description:
        "El destino pertenece a una VLAN distinta y no hay enrutamiento inter-VLAN.",
    },
    VLAN_CHANGED: {
      label: "VLAN reasignada",
      description:
        "El servidor actualizó la VLAN lógica del nodo y notificó el cambio.",
    },
    FAULT_ARMED: {
      label: "Fallo simulado armado",
      description:
        "Se configuró una regla de fallo de un solo disparo sobre el flujo seleccionado.",
    },
    FAULT_ACK_DROPPED: {
      label: "ACK descartado por fallo simulado",
      description:
        "El servidor interceptó el ACK coincidente para demostrar retransmisiones ARQ.",
    },
    FAULT_FRAME_DROPPED: {
      label: "Trama descartada por fallo simulado",
      description:
        "Una regla de fallo descartó la trama antes de reenviarla al receptor.",
    },
    FAULT_FRAME_CORRUPTED: {
      label: "Trama corrompida por fallo simulado",
      description:
        "Se alteró un bit del payload sin recalcular CRC32 para probar detección de errores.",
    },
    LINK_PAUSED: {
      label: "Flujo lógico pausado",
      description:
        "El enlace lógico dirigido está pausado; el WebSocket sigue abierto sin entregar tramas.",
    },
    LINK_RESTORED: {
      label: "Flujo lógico restaurado",
      description:
        "Se reanudó la entrega de tramas en el flujo lógico dirigido.",
    },
    PACKET_LOSS_DROP: {
      label: "Trama perdida por condición de red",
      description:
        "La pérdida probabilística configurada descartó la entrega programada.",
    },
    SCHEDULER_OVERFLOW: {
      label: "Cola de entrega saturada",
      description:
        "El planificador de entregas alcanzó su capacidad máxima configurada.",
    },
    TELEMETRY_ACCEPTED: {
      label: "Telemetría aceptada",
      description:
        "El servidor recibió métricas y estados del agente sin payloads privados.",
    },
    TELEMETRY_REJECTED: {
      label: "Telemetría rechazada",
      description:
        "El reporte de telemetría no superó la validación de sesión o esquema.",
    },

    // Eventos del Agente Nativo y Browser Agent
    CONNECTION_STARTED: {
      label: "Inicio de conexión",
      description: "El agente abrió la conexión WebSocket hacia el servidor.",
    },
    CONNECTION_ESTABLISHED: {
      label: "Sesión WebSocket establecida",
      description:
        "El servidor aceptó el registro y asignó un UUID de sesión.",
    },
    REGISTRATION_COMPLETED: {
      label: "Registro completado",
      description: "El servidor confirmó identidad y VLAN inicial del agente.",
    },
    CONNECTION_REJECTED: {
      label: "Registro rechazado",
      description:
        "El servidor rechazó el handshake HELLO o el ticket de admisión.",
    },
    CONNECTION_LOST: {
      label: "Conexión perdida",
      description: "Se interrumpió la sesión WebSocket con el servidor.",
    },
    DISCONNECTED: {
      label: "Agente desconectado",
      description: "La sesión NFP fue cerrada de forma voluntaria.",
    },
    RECONNECTING: {
      label: "Reconectando",
      description:
        "El agente inició un reintento de conexión tras perder la sesión.",
    },
    HEARTBEAT_SENT: {
      label: "Heartbeat enviado",
      description:
        "El agente notificó actividad al servidor para conservar su sesión activa.",
    },
    TELEMETRY_SENT: {
      label: "Telemetría enviada",
      description:
        "El agente reportó contadores agregados y transmisiones sin payloads privados.",
    },
    TELEMETRY_ERROR: {
      label: "Error de telemetría",
      description: "No se pudo enviar el reporte periódico de telemetría.",
    },
    NODE_LIST_UPDATED: {
      label: "Lista de pares actualizada",
      description:
        "Se consultó el directorio de nodos conectados en el servidor.",
    },
    FRAME_CREATED: {
      label: "Trama DATA construida",
      description:
        "Se encapsuló el mensaje en una trama NFP v1 con su código CRC32.",
    },
    FRAME_SENT: {
      label: "Trama enviada al servidor",
      description:
        "Los bytes salieron por WebSocket hacia el switch; la entrega espera ACK.",
    },
    WAITING_ACK: {
      label: "Esperando ACK",
      description:
        "Stop-and-Wait inició el temporizador de espera por confirmación.",
    },
    TIMEOUT: {
      label: "Tiempo de espera ACK agotado",
      description:
        "Venció el temporizador ARQ sin recibir un ACK válido del receptor.",
    },
    ACK_TIMEOUT: {
      label: "Tiempo de espera ACK agotado",
      description:
        "Venció el temporizador ARQ sin recibir un ACK válido del receptor.",
    },
    RETRANSMISSION: {
      label: "Retransmisión",
      description:
        "Stop-and-Wait reenvía exactamente los mismos bytes de la trama original.",
    },
    ACK_SENT: {
      label: "ACK enviado",
      description:
        "El receptor validó la trama recibida y envió un ACK NFP al emisor.",
    },
    ACK_RECEIVED: {
      label: "ACK recibido",
      description:
        "El emisor validó sesión, MAC, VLAN, secuencia y tipo dentro del ACK.",
    },
    ACK_REJECTED: {
      label: "ACK rechazado",
      description:
        "El ACK recibido no coincidió con la transmisión pendiente o sus metadatos.",
    },
    ACK_SEND_FAILED: {
      label: "Error al enviar ACK",
      description:
        "No se pudo escribir la confirmación ACK en el canal WebSocket.",
    },
    MESSAGE_DELIVERED: {
      label: "Entrega confirmada",
      description:
        "Stop-and-Wait finalizó la transmisión tras recibir un ACK válido.",
    },
    TRANSMISSION_DELIVERED: {
      label: "Entrega confirmada",
      description:
        "Stop-and-Wait finalizó la transmisión tras recibir un ACK válido.",
    },
    TRANSMISSION_FAILED: {
      label: "Transmisión fallida",
      description:
        "Se agotaron los reintentos ARQ o se interrumpió la sesión/VLAN.",
    },
    DUPLICATE_DETECTED: {
      label: "Duplicado suprimido",
      description:
        "El receptor detectó una retransmisión repetida, evitó duplicar datos y reenvió el ACK.",
    },
    CRC_ERROR: {
      label: "Error de integridad CRC",
      description:
        "El CRC32 calculado no coincidió con el recibido; la trama se descartó sin ACK.",
    },
    MESSAGE_RECEIVED: {
      label: "Mensaje recibido",
      description:
        "Se recibió y validó una trama DATA dirigida a este agente.",
    },
    MESSAGE_REJECTED: {
      label: "Mensaje rechazado",
      description:
        "Se descartó un mensaje entrante que no pudo procesarse por WebSocket.",
    },
    UNSUPPORTED_FILE_FRAME: {
      label: "Trama de archivo heredada no soportada",
      description:
        "Un cliente desactualizado descartó una trama de archivo; la edición actual sí admite transferencias.",
    },
    FILE_TRANSFER_PREPARING: {
      label: "Preparando transferencia",
      description: "El agente calcula metadatos e integridad antes de enviar el archivo.",
    },
    FILE_TRANSFER_RECEIVING: {
      label: "Recibiendo archivo",
      description: "Se aceptó FILE_START y comenzó el reensamblaje por fragmentos.",
    },
    FILE_CHUNK_RECEIVED: {
      label: "Fragmento de archivo recibido",
      description: "Un fragmento fue validado por NFP/CRC y agregado al reensamblaje.",
    },
    FILE_TRANSFER_PROGRESS: {
      label: "Progreso de transferencia",
      description: "Cambió el progreso agregado de una transferencia de archivo.",
    },
    FILE_TRANSFER_COMPLETED: {
      label: "Transferencia completada",
      description: "Todos los fragmentos fueron confirmados y la integridad SHA-256 fue validada.",
    },
    FILE_TRANSFER_FAILED: {
      label: "Transferencia fallida",
      description: "La transferencia terminó por timeout, error de transporte o integridad.",
    },
    FILE_TRANSFER_REJECTED: {
      label: "Transferencia rechazada",
      description: "El archivo incumplió límites o metadatos de reensamblaje.",
    },
    CONNECTING: {
      label: "Conectando",
      description: "Abriendo el WebSocket hacia el servidor NetForge.",
    },
    HANDSHAKING: {
      label: "Negociando registro",
      description:
        "Enviando mensaje HELLO con identidad efímera y ticket de admisión.",
    },
    CONNECTED: {
      label: "Conectado",
      description: "Sesión NFP activa y descubrimiento de pares iniciado.",
    },
    PEERS_UPDATED: {
      label: "Pares actualizados",
      description: "Se actualizó la lista de participantes activos vía REST.",
    },
    PEER_DISCOVERY_ERROR: {
      label: "Error al descubrir pares",
      description:
        "No se pudo consultar la lista de nodos conectados en el servidor.",
    },
    CONNECTION_ERROR: {
      label: "Error de conexión",
      description: "Error en el transporte WebSocket del navegador.",
    },
    RECONNECT_SCHEDULED: {
      label: "Reconexión programada",
      description: "Esperando intervalo de retroceso antes de reconectar.",
    },
    ADMISSION_EXPIRED: {
      label: "Ticket de admisión expirado",
      description: "El ticket caducó antes de completar el registro.",
    },
    ADMISSION_REFRESHED: {
      label: "Ticket renovado",
      description: "Se obtuvo un nuevo ticket de un solo uso para reconectar.",
    },
    ADMISSION_RETRY_SCHEDULED: {
      label: "Reintento de admisión programado",
      description: "Falló la renovación temporal del ticket; se reintentará.",
    },
    ADMISSION_FAILED: {
      label: "Admisión rechazada",
      description:
        "El servidor rechazó de forma definitiva el código o el ticket.",
    },
    NODE_LIST_IGNORED: {
      label: "NODE_LIST ignorado",
      description: "El descubrimiento REST es la fuente autoritativa.",
    },
    CONTROL_IGNORED: {
      label: "Control ignorado",
      description: "Mensaje de control no aplicable en este cliente.",
    },
    CONTROL_REJECTED: {
      label: "Control rechazado",
      description: "La instrucción de control no superó validación de sesión.",
    },
    TRANSFER_CREATED: {
      label: "Transferencia creada",
      description:
        "Se preparó una sesión de transferencia de archivo por fragmentos.",
    },
    TRANSFER_STARTED: {
      label: "Transferencia iniciada",
      description: "Comenzó la transmisión o recepción de fragmentos.",
    },
    TRANSFER_PROGRESS: {
      label: "Progreso de transferencia",
      description: "Se confirmó un fragmento adicional del archivo.",
    },
    TRANSFER_COMPLETED: {
      label: "Transferencia completada",
      description:
        "Archivo completado y verificado mediante resumen criptográfico SHA-256.",
    },
    TRANSFER_FAILED: {
      label: "Transferencia fallida",
      description: "La transferencia no pudo completarse.",
    },
    TRANSFER_CANCELLED: {
      label: "Transferencia cancelada",
      description: "La transferencia se canceló al cerrarse la sesión.",
    },
    CONDITIONS_UPDATED: {
      label: "Condiciones de red actualizadas",
      description: "Se actualizaron los parámetros de red simulada.",
    },
    EXPERIMENT_ARMED: {
      label: "Experimento armado",
      description: "Se registró un experimento de laboratorio.",
    },
    AGENT_CONNECTED: {
      label: "Agente conectado",
      description: "Se estableció la conexión del agente en modo demostración.",
    },
  };

export function translateEventCategory(category: string): string {
  return EVENT_DICTIONARY[category]?.label ?? category;
}

export function describeEventCategory(category: string): string {
  return (
    EVENT_DICTIONARY[category]?.description ??
    "Evento de protocolo registrado durante la sesión."
  );
}

export function translateConnectionState(state: string): string {
  switch (state.toLowerCase()) {
    case "connected":
    case "online":
      return "Conectado";
    case "connecting":
    case "registering":
      return "Conectando";
    case "handshaking":
      return "Registrando";
    case "reconnecting":
      return "Reconectando";
    case "disconnected":
    case "offline":
      return "Desconectado";
    case "error":
      return "Error";
    default:
      return state;
  }
}

export function translateNodeStatus(status: string): string {
  switch (status.toLowerCase()) {
    case "online":
      return "En línea";
    case "connected":
      return "Conectado";
    case "offline":
      return "Desconectado";
    default:
      return status;
  }
}

export function translateTransmissionState(state: string): string {
  switch (state.toUpperCase()) {
    case "SENDING":
      return "Enviando";
    case "WAITING_ACK":
      return "Esperando confirmación";
    case "RETRANSMITTING":
      return "Retransmitiendo";
    case "DELIVERED":
      return "Entregado";
    case "FAILED":
      return "Fallido";
    case "OBSERVED_AT_SERVER":
      return "Observado en servidor";
    default:
      return state;
  }
}

export function translateTransferStatus(status: string): string {
  switch (status.toUpperCase()) {
    case "PENDING":
      return "Pendiente";
    case "STARTING":
      return "Iniciando";
    case "TRANSFERRING":
      return "Transfiriendo";
    case "VERIFYING":
      return "Verificando";
    case "COMPLETED":
      return "Completado";
    case "FAILED":
      return "Fallido";
    case "CANCELLED":
      return "Cancelado";
    default:
      return status;
  }
}

export function translateDirection(direction: string): string {
  switch (direction.toLowerCase()) {
    case "incoming":
      return "Entrante";
    case "outgoing":
      return "Saliente";
    case "sent":
      return "Enviada";
    case "received":
      return "Recibida";
    default:
      return direction;
  }
}

export function translateClientType(clientType?: string | null): string {
  switch (clientType) {
    case "browser":
      return "Navegador";
    case "native":
      return "Nativo (Python)";
    default:
      return "Desconocido";
  }
}

export function translateTelemetryStatus(status: string): string {
  switch (status.toUpperCase()) {
    case "AVAILABLE":
      return "Disponible";
    case "STALE":
      return "Desactualizada";
    case "OFFLINE":
      return "Desconectado";
    case "NOT_REPORTED":
      return "Sin reporte";
    default:
      return status;
  }
}

export function translateSeverity(severity: string): string {
  switch (severity.toLowerCase()) {
    case "info":
      return "Informativo";
    case "success":
      return "Éxito";
    case "warning":
      return "Advertencia";
    case "error":
      return "Error";
    default:
      return severity;
  }
}

export function translateFaultType(type: string): string {
  switch (type) {
    case "drop_ack":
      return "Descartar siguiente ACK";
    case "drop_frame":
      return "Descartar siguiente trama";
    case "corrupt_frame":
      return "Corromper siguiente trama";
    default:
      return type;
  }
}

export function translateFaultStatus(status: string): string {
  switch (status) {
    case "armed":
      return "Armada";
    case "triggered":
      return "Disparada";
    default:
      return status;
  }
}

export function translateFrameStatus(status: string): string {
  switch (status.toLowerCase()) {
    case "created":
      return "Creada";
    case "sent_to_server":
      return "Enviada al servidor";
    case "received":
      return "Recibida";
    case "failed":
      return "Fallida";
    default:
      return status;
  }
}

export function translateForwardingDecision(decision: string): string {
  switch (decision.toUpperCase()) {
    case "FORWARD":
      return "Reenvío selectivo (FORWARD)";
    case "FLOOD":
      return "Inundación en VLAN (FLOOD)";
    case "FILTER":
      return "Filtrado (FILTER)";
    case "DROP":
      return "Descarte (DROP)";
    case "VLAN_DROP":
      return "Descarte por VLAN (VLAN_DROP)";
    default:
      return decision;
  }
}

export function translateCompletionReason(reason: string | null): string {
  if (!reason) return "Sin detalle";
  switch (reason) {
    case "validated ACK":
      return "ACK validado";
    case "session lost":
      return "Sesión perdida";
    case "session closed":
      return "Sesión cerrada";
    case "ACK retry limit reached":
      return "Límite de reintentos ACK alcanzado";
    case "VLAN changed during transmission":
      return "La VLAN cambió durante la transmisión";
    case "engine disposed":
      return "Motor cerrado";
    case "admission rejected":
      return "Admisión rechazada";
    case "admission ticket expired":
      return "Ticket de admisión expirado";
    default:
      return reason;
  }
}

export function translateBackendError(message: string): string {
  if (message === "Backend unavailable.") return "Backend no disponible.";
  if (message === "Backend request timed out.") {
    return "Tiempo de espera agotado al consultar el backend.";
  }
  if (message === "The backend returned an unexpected response.") {
    return "El backend devolvió una respuesta inesperada.";
  }
  if (message === "Enter the administrator token before continuing.") {
    return "Ingresa el token de administrador antes de continuar.";
  }
  const httpMatch = /^Backend returned HTTP (\d+)\.$/.exec(message);
  if (httpMatch?.[1]) {
    return `El backend respondió HTTP ${httpMatch[1]}.`;
  }
  if (message === "invalid classroom admission code") {
    return "Código de admisión de aula incorrecto.";
  }
  if (message === "maximum concurrent session limit reached") {
    return "Se alcanzó el límite máximo de sesiones concurrentes.";
  }
  if (message === "classroom participation is disabled") {
    return "La participación en el aula está deshabilitada.";
  }
  return message;
}
