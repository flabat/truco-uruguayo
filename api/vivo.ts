import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { origenValido } from "./sesion.ts";
import { cierreLimiteVivo, motivoLimiteVivo, sinLimites, type Limites } from "./limites.ts";

const protocolo = "truco.v1";
const ruta = /^\/api\/mesas\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/vivo$/i;

interface ServiciosVivo {
  autenticar(req: IncomingMessage): Promise<string | null>;
  leerMesa(mesa: string, jugador: string): Promise<unknown>;
  ejecutar(mesa: string, jugador: string, operacion: "acciones" | "siguiente" | "indicaciones", datos: Record<string, unknown>): Promise<unknown>;
}

interface Comando {
  tipo: "accion" | "siguiente" | "indicacion";
  id: string;
  version: number;
  accion?: unknown;
  indicacion?: unknown;
}

function esComando(valor: unknown): valor is Comando {
  if (!valor || typeof valor !== "object") return false;
  const { tipo, id, version } = valor as Partial<Comando>;
  return (tipo === "accion" || tipo === "siguiente" || tipo === "indicacion") && typeof id === "string" && id.length <= 64
    && Number.isSafeInteger(version) && (tipo !== "accion" || "accion" in valor) && (tipo !== "indicacion" || "indicacion" in valor);
}

interface Conexion {
  ws: WebSocket;
  req: IncomingMessage;
  mesa: string;
  jugador: string;
  ip: string;
  respondePing: boolean;
}
function httpError(socket: Duplex, estado: number) {
  const motivos: Record<number, string> = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 503: "Service Unavailable" };
  socket.end("HTTP/1.1 " + estado + " " + (motivos[estado] ?? "Bad Request") + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
}

function fallo(error: unknown) {
  if (error instanceof Error && "status" in error && typeof error.status === "number"
    && error.status >= 400 && error.status < 500) {
    return { status: error.status, mensaje: error.message };
  }
  return { status: 503, mensaje: "El servicio de la mesa no está disponible." };
}

function enviar(ws: WebSocket, mensaje: object) {
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > 64 * 1024) ws.close(1013, "Volvé a conectar a la mesa.");
  else ws.send(JSON.stringify(mensaje));
}

export function crearVivo(server: Server, web: URL, servicios: ServiciosVivo, limites: Pick<Limites, "ipCliente" | "vivo"> = sinLimites) {
  const wss = new WebSocketServer({
    noServer: true, maxPayload: 8192, clientTracking: false, handleProtocols: protocolos => protocolos.has(protocolo) && protocolo,
  });
  const mesas = new Map<string, Set<Conexion>>();
  // Conexiones abiertas por jugador y por IP, para el tope de conexiones simultáneas (#520).
  const porJugador = new Map<string, number>();
  const porIp = new Map<string, number>();
  let cerrado = false;

  const sumar = (cuenta: Map<string, number>, clave: string, cambio: number) => {
    const total = (cuenta.get(clave) ?? 0) + cambio;
    if (total > 0) cuenta.set(clave, total);
    else cuenta.delete(clave);
  };
  function excede(jugador: string, ip: string): keyof typeof motivoLimiteVivo | null {
    const { porJugador: maxJugador, porIp: maxIp } = limites.vivo;
    if (maxIp > 0 && (porIp.get(ip) ?? 0) >= maxIp) return "ip";
    if (maxJugador > 0 && (porJugador.get(jugador) ?? 0) >= maxJugador) return "jugador";
    return null;
  }

  async function sigueEnLaMesa(conexion: Conexion) {
    const jugador = await servicios.autenticar(conexion.req);
    if (jugador !== conexion.jugador || !await servicios.leerMesa(conexion.mesa, jugador)) {
      conexion.ws.close(1008, "Ingresá nuevamente a la mesa.");
      return false;
    }
    return true;
  }

  async function comando(conexion: Conexion, datos: Comando) {
    const { ws, mesa, jugador } = conexion;
    try {
      if (!await sigueEnLaMesa(conexion)) return;
      // HTTP y WebSocket pasan por la misma clave idempotente y el mismo control de versión.
      const { tipo, ...solicitud } = datos;
      const partida = await servicios.ejecutar(mesa, jugador, tipo === "indicacion" ? "indicaciones" : tipo === "accion" ? "acciones" : "siguiente", solicitud);
      if (await sigueEnLaMesa(conexion)) enviar(ws, { tipo: "confirmacion", id: datos.id, partida });
    } catch (error) {
      const { status, mensaje } = fallo(error);
      if (status === 401 || status === 403 || status === 404) ws.close(1008, "Ingresá nuevamente a la mesa.");
      else enviar(ws, { tipo: "error", id: datos.id, mensaje });
    }
  }

  function conectar(ws: WebSocket, req: IncomingMessage, mesa: string, jugador: string) {
    ws.on("error", () => ws.terminate());
    const ip = limites.ipCliente(req);
    // El cliente lee el código y el motivo del cierre: el navegador no deja leer un 429 durante el upgrade.
    const exceso = excede(jugador, ip);
    if (exceso) {
      console.warn(`Tope de conexiones en vivo por ${exceso === "ip" ? "IP" : "jugador"} superado: ${exceso === "ip" ? ip : jugador}.`);
      return ws.close(cierreLimiteVivo, motivoLimiteVivo[exceso]);
    }
    const c: Conexion = { ws, req, mesa, jugador, ip, respondePing: true };
    const grupo = mesas.get(mesa) ?? new Set<Conexion>();
    mesas.set(mesa, grupo);
    grupo.add(c);
    sumar(porJugador, jugador, 1);
    sumar(porIp, ip, 1);
    ws.on("pong", () => { c.respondePing = true; });
    ws.on("close", () => {
      sumar(porJugador, jugador, -1);
      sumar(porIp, ip, -1);
      grupo.delete(c);
      if (!grupo.size) mesas.delete(mesa);
      // Sin otra conexión del jugador, la mesa puede quedar esperándolo: el resto relee su vista.
      if (![...grupo].some(otra => otra.jugador === jugador)) alCambiar(mesa);
    });
    let enCurso = false;
    ws.on("message", (buffer, binario) => {
      if (binario) return ws.close(1003, "Usá mensajes JSON de texto.");
      let datos: unknown;
      try { datos = JSON.parse(buffer.toString()); } catch { return ws.close(1007, "JSON inválido."); }
      if (!esComando(datos)) return enviar(ws, { tipo: "error", id: null, mensaje: "Comando de mesa inválido." });
      if (enCurso) return enviar(ws, { tipo: "error", id: datos.id, mensaje: "Esperá la respuesta a tu jugada anterior." });
      enCurso = true;
      void comando(c, datos).finally(() => { enCurso = false; });
    });
    // La vista inicial se recupera también si hubo un cambio durante el upgrade. El resto de la mesa
    // relee porque el jugador conectado ya no la traba.
    alCambiar(mesa);
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const destruir = () => socket.destroy();
    socket.on("error", destruir);
    const mesa = ruta.exec(req.url ?? "")?.[1].toLowerCase();
    if (!mesa) return httpError(socket, 404);
    if (!origenValido(req, web)) return httpError(socket, 403);
    if (!req.headers["sec-websocket-protocol"]?.split(",").some(p => p.trim() === protocolo)) return httpError(socket, 400);
    void (async () => {
      const jugador = await servicios.autenticar(req);
      if (!jugador) return httpError(socket, 401);
      if (!await servicios.leerMesa(mesa, jugador)) return httpError(socket, 404);
      if (cerrado || socket.destroyed) return socket.destroy();
      socket.removeListener("error", destruir);
      wss.handleUpgrade(req, socket, head, ws => conectar(ws, req, mesa, jugador));
    })().catch(error => httpError(socket, fallo(error).status));
  }

  server.on("upgrade", upgrade);
  const latidos = setInterval(() => {
    for (const grupo of mesas.values()) for (const conexion of grupo) {
      if (!conexion.respondePing) conexion.ws.terminate();
      else if (conexion.ws.readyState === WebSocket.OPEN) {
        conexion.respondePing = false;
        conexion.ws.ping();
      }
    }
  }, 30_000);
  latidos.unref();

  function alCambiar(mesa: string) {
    // El aviso no incluye datos de la mesa. Cada cliente relee su vista autenticada.
    for (const { ws } of mesas.get(mesa.toLowerCase()) ?? []) enviar(ws, { tipo: "actualizar" });
  }

  /** Cierra todas las conexiones de un jugador, por ejemplo al cerrar sesión o pedir la baja. */
  function cerrarJugador(jugador: string) {
    for (const grupo of mesas.values()) for (const conexion of grupo) {
      if (conexion.jugador === jugador) conexion.ws.close(1008, "La sesión se cerró.");
    }
  }

  function cerrar() {
    cerrado = true;
    clearInterval(latidos);
    server.off("upgrade", upgrade);
    for (const grupo of mesas.values()) for (const { ws } of grupo) ws.terminate();
    wss.close();
  }

  function jugadoresConectados() {
    const porMesa = new Map<string, Set<string>>();
    for (const [mesa, grupo] of mesas) {
      const jugadores = new Set<string>();
      for (const { jugador, ws } of grupo) {
        if (ws.readyState === WebSocket.OPEN) jugadores.add(jugador);
      }
      if (jugadores.size) porMesa.set(mesa, jugadores);
    }
    return porMesa;
  }
  return { alCambiar, cerrar, cerrarJugador, jugadoresConectados };
}
