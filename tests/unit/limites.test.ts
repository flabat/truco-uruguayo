import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { WebSocket } from "ws";
import {
  cierreLimiteVivo, configuracionLimites, crearIpCliente, crearLimites, ErrorLimite, Limitador, motivoLimiteVivo,
  proxiesPredeterminados, textoDeEspera, type ConfiguracionLimites,
} from "../../api/limites.ts";
import { crearVivo } from "../../api/vivo.ts";

const pedido = (remota: string, reenviada?: string) =>
  ({ socket: { remoteAddress: remota }, headers: reenviada ? { "x-forwarded-for": reenviada } : {} }) as unknown as IncomingMessage;

test("el limitador deja pasar la capacidad seguida y recupera de a una ficha", () => {
  let ahora = 0;
  const limitador = new Limitador(3, 60_000, () => ahora);
  for (let i = 0; i < 3; i++) assert.equal(limitador.consumir("ana"), 0);
  // Cada ficha tarda 20 s en volver.
  assert.equal(limitador.consumir("ana"), 20_000);
  assert.equal(limitador.consumir("bruno"), 0, "otra clave tiene su propio balde");
  ahora = 15_000;
  assert.equal(limitador.consumir("ana"), 5_000);
  ahora = 20_000;
  assert.equal(limitador.consumir("ana"), 0);
  assert.equal(limitador.consumir("ana"), 20_000);
  // Nunca acumula más que la capacidad.
  ahora = 10 * 60_000;
  for (let i = 0; i < 3; i++) assert.equal(limitador.consumir("ana"), 0);
  assert.ok(limitador.consumir("ana") > 0);
});

test("el limitador olvida los baldes llenos y con capacidad 0 no limita", () => {
  let ahora = 0;
  const limitador = new Limitador(2, 1000, () => ahora);
  limitador.consumir("ana");
  limitador.consumir("bruno");
  limitador.consumir("bruno");
  // A los 500 ms Ana recuperó su ficha y Bruno todavía no las dos.
  ahora = 500;
  limitador.limpiar();
  assert.equal(limitador.claves, 1);
  ahora = 1000;
  limitador.limpiar();
  assert.equal(limitador.claves, 0);
  const libre = new Limitador(0, 1000);
  for (let i = 0; i < 100; i++) assert.equal(libre.consumir("ana"), 0);
});

test("los topes salen de las variables de entorno", () => {
  const predeterminada = configuracionLimites({});
  assert.deepEqual(predeterminada, {
    ingresoIp: 200, mesasJugador: 40, mesasIp: 300, reportesJugador: 30, reportesIp: 100, vivoJugador: 12, vivoIp: 200,
    proxies: proxiesPredeterminados,
  });
  const propia = configuracionLimites({ LIMITE_MESAS_JUGADOR: "5", LIMITE_VIVO_IP: "0", LIMITE_INGRESO_IP: "", PROXIES_CONFIABLES: "10.1.0.0/16, 10.2.0.1" });
  assert.equal(propia.mesasJugador, 5);
  assert.equal(propia.vivoIp, 0);
  assert.equal(propia.ingresoIp, 200);
  assert.deepEqual(propia.proxies, ["10.1.0.0/16", "10.2.0.1"]);
  assert.deepEqual(configuracionLimites({ PROXIES_CONFIABLES: "ninguno" }).proxies, []);
  for (const valor of ["-1", "1.5", "muchos", "99999999"]) {
    assert.throws(() => configuracionLimites({ LIMITE_REPORTES_IP: valor }), /LIMITE_REPORTES_IP/);
  }
  assert.throws(() => crearIpCliente(["10.0.0.0/33"]), /PROXIES_CONFIABLES/);
  assert.throws(() => crearIpCliente(["caddy"]), /PROXIES_CONFIABLES/);
});

test("la IP reenviada solo cuenta si llega desde un proxy confiable", () => {
  const ip = crearIpCliente(proxiesPredeterminados);
  assert.equal(ip(pedido("172.18.0.5", "203.0.113.7")), "203.0.113.7", "Caddy en la red de Compose");
  assert.equal(ip(pedido("::ffff:172.18.0.5", "203.0.113.7")), "203.0.113.7");
  assert.equal(ip(pedido("127.0.0.1", "198.51.100.1, 203.0.113.7")), "203.0.113.7", "se toma la entrada del último proxy");
  assert.equal(ip(pedido("172.18.0.5", "2001:db8::1")), "2001:db8::1");
  assert.equal(ip(pedido("203.0.113.9", "198.51.100.1")), "203.0.113.9", "un cliente directo no elige su IP");
  assert.equal(ip(pedido("::ffff:203.0.113.9")), "203.0.113.9");
  assert.equal(ip(pedido("172.18.0.5", "no es una ip")), "172.18.0.5");
  assert.equal(crearIpCliente([])(pedido("127.0.0.1", "203.0.113.7")), "127.0.0.1");
});

test("el aviso dice cuánto esperar", () => {
  assert.equal(textoDeEspera(200), "un segundo");
  assert.equal(textoDeEspera(42_100), "43 segundos");
  assert.equal(textoDeEspera(60_000), "un minuto");
  assert.equal(textoDeEspera(61_000), "2 minutos");
  const error = new ErrorLimite("mesas", "jugador", 29_500);
  assert.equal(error.status, 429);
  assert.equal(error.espera, 30);
  assert.equal(error.message, "Creaste demasiadas mesas seguidas. Probá de nuevo en 30 segundos.");
});

const config: ConfiguracionLimites = {
  ingresoIp: 2, mesasJugador: 2, mesasIp: 3, reportesJugador: 1, reportesIp: 5, vivoJugador: 2, vivoIp: 3, proxies: proxiesPredeterminados,
};

test("el tope de un jugador no frena a otro, y el de la IP frena a todos los que comparten la conexión", (t) => {
  t.mock.method(console, "warn", () => {});
  const limites = crearLimites(config, () => 0);
  const casa = pedido("172.18.0.5", "203.0.113.7");
  limites.controlar("mesas", casa, "ana");
  limites.controlar("mesas", casa, "ana");
  assert.throws(() => limites.controlar("mesas", casa, "ana"),
    (e: unknown) => e instanceof ErrorLimite && e.status === 429 && e.message.startsWith("Creaste demasiadas mesas"));
  // El rechazo de Ana gastó la tercera ficha de la IP: Bruno, en la misma casa, ya no puede.
  assert.throws(() => limites.controlar("mesas", casa, "bruno"), /desde tu conexión/);
  limites.controlar("mesas", pedido("172.18.0.5", "198.51.100.4"), "bruno");
  // Cada tipo tiene sus propios topes.
  limites.controlar("reportes", casa, "ana");
  assert.throws(() => limites.controlar("reportes", casa, "ana"), /demasiados reportes/);
  limites.controlar("ingreso", casa);
  limites.controlar("ingreso", casa);
  assert.throws(() => limites.controlar("ingreso", casa), /intentos de ingreso desde tu conexión/);
});

test("la mesa en vivo cierra con 4429 la conexión que supera el tope y no afecta a otro jugador", async (t) => {
  t.mock.method(console, "warn", () => {});
  const server = createServer();
  const web = new URL("http://juego.test");
  const vivo = crearVivo(server, web, {
    autenticar: async req => String(req.headers.authorization ?? "") || null,
    leerMesa: async () => ({}),
    ejecutar: async () => ({}),
  }, crearLimites(config));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { vivo.cerrar(); server.close(); });
  const { port } = server.address() as AddressInfo;
  const mesa = "00000000-0000-4000-8000-000000000001";
  const abrir = (jugador: string, ip: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/mesas/${mesa}/vivo`, "truco.v1",
      { headers: { Origin: web.origin, Authorization: jugador, "X-Forwarded-For": ip } });
    const cierre = once(ws, "close").then(([codigo, motivo]) => ({ codigo, motivo: String(motivo) }));
    return { ws, cierre, abierta: once(ws, "open") };
  };
  const ana = [abrir("ana", "203.0.113.7"), abrir("ana", "203.0.113.7")];
  await Promise.all(ana.map(c => c.abierta));
  const tercera = abrir("ana", "203.0.113.7");
  assert.deepEqual(await tercera.cierre, { codigo: cierreLimiteVivo, motivo: motivoLimiteVivo.jugador });
  const bruno = abrir("bruno", "203.0.113.7");
  await bruno.abierta;
  // La casa ya tiene tres conexiones: otra más se rechaza por IP, aun de un jugador nuevo.
  const clara = abrir("clara", "203.0.113.7");
  assert.deepEqual(await clara.cierre, { codigo: cierreLimiteVivo, motivo: motivoLimiteVivo.ip });
  // Al cerrar una, Ana vuelve a tener lugar.
  ana[0].ws.close();
  await ana[0].cierre;
  const otra = abrir("ana", "203.0.113.7");
  await otra.abierta;
  for (const c of [ana[1], bruno, otra]) c.ws.close();
  await Promise.all([ana[1], bruno, otra].map(c => c.cierre));
});
