// Topes de pedidos por cliente (#520). La API corre en un solo proceso detrás de Caddy: los contadores
// viven en memoria y se pierden al reiniciar, lo que solo le da a cada cliente un tope nuevo.
import type { IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";
import { ErrorPeticion } from "./http.ts";

/**
 * Balde de fichas por clave: hasta `capacidad` pedidos seguidos, y se recupera de a uno hasta volver a
 * la capacidad completa en `ventanaMs`. `consumir` devuelve 0 si hay ficha, o cuántos ms faltan para la próxima.
 */
export class Limitador {
  readonly capacidad: number;
  readonly ventanaMs: number;
  private readonly ahora: () => number;
  private readonly baldes = new Map<string, { fichas: number; al: number }>();
  private pedidos = 0;

  constructor(capacidad: number, ventanaMs: number, ahora: () => number = Date.now) {
    this.capacidad = capacidad;
    this.ventanaMs = ventanaMs;
    this.ahora = ahora;
  }

  private fichas(balde: { fichas: number; al: number }, ahora: number) {
    return Math.min(this.capacidad, balde.fichas + (ahora - balde.al) * this.capacidad / this.ventanaMs);
  }

  consumir(clave: string): number {
    if (this.capacidad <= 0) return 0;
    const ahora = this.ahora();
    if (++this.pedidos % 1000 === 0) this.limpiar(ahora);
    const balde = this.baldes.get(clave);
    const fichas = balde ? this.fichas(balde, ahora) : this.capacidad;
    if (fichas < 1) return Math.ceil((1 - fichas) * this.ventanaMs / this.capacidad);
    this.baldes.set(clave, { fichas: fichas - 1, al: ahora });
    return 0;
  }

  /** Olvida los baldes llenos: valen lo mismo que una clave nueva. */
  limpiar(ahora = this.ahora()) {
    for (const [clave, balde] of this.baldes) if (this.fichas(balde, ahora) >= this.capacidad) this.baldes.delete(clave);
  }

  get claves() {
    return this.baldes.size;
  }
}

export type TipoLimite = "ingreso" | "mesas" | "reportes";

export interface ConfiguracionLimites {
  ingresoIp: number;
  mesasJugador: number;
  mesasIp: number;
  reportesJugador: number;
  reportesIp: number;
  vivoJugador: number;
  vivoIp: number;
  proxies: string[];
}

/** Ventana en la que se recupera cada tope por completo. */
export const ventanasLimite: Record<TipoLimite, number> = { ingreso: 10 * 60_000, mesas: 10 * 60_000, reportes: 10 * 60_000 };

const variables: Record<Exclude<keyof ConfiguracionLimites, "proxies">, [string, number]> = {
  ingresoIp: ["LIMITE_INGRESO_IP", 200],
  mesasJugador: ["LIMITE_MESAS_JUGADOR", 40],
  mesasIp: ["LIMITE_MESAS_IP", 300],
  reportesJugador: ["LIMITE_REPORTES_JUGADOR", 30],
  reportesIp: ["LIMITE_REPORTES_IP", 100],
  vivoJugador: ["LIMITE_VIVO_JUGADOR", 12],
  vivoIp: ["LIMITE_VIVO_IP", 200],
};

/** Loopback y redes privadas: la API de producción solo es accesible desde la red de Compose, donde está Caddy. */
export const proxiesPredeterminados = ["127.0.0.0/8", "::1/128", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"];

/**
 * Lee los topes de las variables `LIMITE_*`. Vacía usa el valor predeterminado y 0 desactiva ese tope.
 * `PROXIES_CONFIABLES` es una lista de redes (CIDR) separadas por comas; `ninguno` no confía en ninguna.
 */
export function configuracionLimites(env: Record<string, string | undefined>): ConfiguracionLimites {
  const config = {} as ConfiguracionLimites;
  for (const [campo, [nombre, predeterminado]] of Object.entries(variables)) {
    const texto = env[nombre]?.trim();
    if (texto && !/^(0|[1-9]\d{0,6})$/.test(texto)) throw new Error(`${nombre} debe ser un entero entre 0 y 9999999.`);
    config[campo as keyof typeof variables] = texto ? Number(texto) : predeterminado;
  }
  const proxies = env.PROXIES_CONFIABLES?.trim();
  config.proxies = !proxies ? proxiesPredeterminados : proxies === "ninguno" ? [] : proxies.split(",").map(p => p.trim()).filter(Boolean);
  return config;
}

function listaDeProxies(redes: string[]) {
  const lista = new BlockList();
  for (const red of redes) {
    const [direccion, prefijo] = red.split("/");
    const familia = isIP(direccion);
    const bits = prefijo === undefined ? (familia === 6 ? 128 : 32) : Number(prefijo);
    if (!familia || !Number.isInteger(bits) || bits < 0 || bits > (familia === 6 ? 128 : 32)) {
      throw new Error(`PROXIES_CONFIABLES tiene una red inválida: ${red}`);
    }
    lista.addSubnet(direccion, bits, familia === 6 ? "ipv6" : "ipv4");
  }
  return lista;
}

const sinMapeo = (direccion: string) => direccion.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");

/**
 * La IP del cliente. Caddy reemplaza `X-Forwarded-For` por la dirección que ve: solo se lee si el pedido
 * llega desde un proxy confiable, y se toma la última entrada, la que agregó ese proxy.
 */
export function crearIpCliente(redes: string[]) {
  const confiables = listaDeProxies(redes);
  const confiable = (direccion: string) => {
    const familia = isIP(direccion);
    return familia !== 0 && confiables.check(direccion, familia === 6 ? "ipv6" : "ipv4");
  };
  return function ipCliente(req: IncomingMessage): string {
    const remota = sinMapeo(req.socket.remoteAddress ?? "");
    const reenviada = req.headers["x-forwarded-for"];
    if (!reenviada || !confiable(remota)) return remota || "desconocida";
    const ultima = sinMapeo((Array.isArray(reenviada) ? reenviada.join(",") : reenviada).split(",").at(-1)!.trim());
    return isIP(ultima) ? ultima : remota;
  };
}

export function textoDeEspera(ms: number) {
  const segundos = Math.max(1, Math.ceil(ms / 1000));
  if (segundos < 60) return segundos === 1 ? "un segundo" : `${segundos} segundos`;
  const minutos = Math.ceil(segundos / 60);
  return minutos === 1 ? "un minuto" : `${minutos} minutos`;
}

const motivos: Record<TipoLimite, { jugador: string; ip: string }> = {
  ingreso: { jugador: "Hubo demasiados intentos de ingreso seguidos.", ip: "Hubo demasiados intentos de ingreso desde tu conexión." },
  mesas: { jugador: "Creaste demasiadas mesas seguidas.", ip: "Se crearon demasiadas mesas desde tu conexión." },
  reportes: { jugador: "Enviaste demasiados reportes seguidos.", ip: "Se enviaron demasiados reportes desde tu conexión." },
};

/** Un pedido que superó su tope: 429 con `Retry-After` en segundos. */
export class ErrorLimite extends ErrorPeticion {
  readonly espera: number;
  constructor(tipo: TipoLimite, por: "jugador" | "ip", ms: number) {
    super(429, `${motivos[tipo][por]} Probá de nuevo en ${textoDeEspera(ms)}.`);
    this.espera = Math.max(1, Math.ceil(ms / 1000));
  }
}

/** El cierre de una conexión en vivo que supera su tope. 4429 imita al 429 de HTTP, que el navegador no deja leer. */
export const cierreLimiteVivo = 4429;
export const motivoLimiteVivo = {
  jugador: "Tenés demasiadas mesas abiertas a la vez. Cerrá alguna y volvé a intentar.",
  ip: "Hay demasiadas mesas abiertas desde tu conexión. Cerrá alguna y volvé a intentar.",
};

export function crearLimites(config: ConfiguracionLimites, ahora: () => number = Date.now) {
  const ipCliente = crearIpCliente(config.proxies);
  const limitadores: Record<TipoLimite, { jugador?: Limitador; ip: Limitador }> = {
    ingreso: { ip: new Limitador(config.ingresoIp, ventanasLimite.ingreso, ahora) },
    mesas: { jugador: new Limitador(config.mesasJugador, ventanasLimite.mesas, ahora), ip: new Limitador(config.mesasIp, ventanasLimite.mesas, ahora) },
    reportes: { jugador: new Limitador(config.reportesJugador, ventanasLimite.reportes, ahora), ip: new Limitador(config.reportesIp, ventanasLimite.reportes, ahora) },
  };

  /** Cuenta un pedido de la IP y, si se conoce, del jugador. Lanza `ErrorLimite` al superar un tope. */
  function controlar(tipo: TipoLimite, req: IncomingMessage, jugador?: string) {
    const ip = ipCliente(req);
    const porIp = limitadores[tipo].ip.consumir(ip);
    if (porIp) {
      console.warn(`Tope de ${tipo} por IP superado: ${ip}.`);
      throw new ErrorLimite(tipo, "ip", porIp);
    }
    const porJugador = jugador ? limitadores[tipo].jugador?.consumir(jugador) ?? 0 : 0;
    if (porJugador) {
      console.warn(`Tope de ${tipo} por jugador superado: ${jugador}.`);
      throw new ErrorLimite(tipo, "jugador", porJugador);
    }
  }

  return { controlar, ipCliente, vivo: { porJugador: config.vivoJugador, porIp: config.vivoIp } };
}

export type Limites = ReturnType<typeof crearLimites>;

/** Sin topes: para las pruebas y los usos que no pasan por la red. */
export const sinLimites: Limites = crearLimites({
  ingresoIp: 0, mesasJugador: 0, mesasIp: 0, reportesJugador: 0, reportesIp: 0, vivoJugador: 0, vivoIp: 0, proxies: [],
});
