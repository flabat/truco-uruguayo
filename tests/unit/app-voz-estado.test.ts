import assert from "node:assert/strict";
import test from "node:test";
import { ErrorMesa } from "@eltruco/cliente/cliente.ts";
import { errorDeVoz, reducirVoz, volumenDeMesa, vozApagada, type EstadoVoz, type EventoVoz } from "../../app/src/voz/estado.ts";
import { plataformaDeNavegador, silenciaSonidosEnVoz } from "../../app/src/voz/eco.ts";
import { asientoDeIdentidad } from "../../app/src/voz/identidad.ts";

const seguir = (inicio: EstadoVoz, ...eventos: EventoVoz[]) => eventos.reduce(reducirVoz, inicio);

test("entrar pasa por conectando y conectada", () => {
  const conectando = reducirVoz(vozApagada, { tipo: "entrar" });
  assert.equal(conectando.fase, "conectando");
  const conectada = reducirVoz(conectando, { tipo: "conectada" });
  assert.equal(conectada.fase, "conectada");
  assert.equal(conectada.aviso, "");
});

test("el permiso negado deja la voz en error con su texto", () => {
  const e = reducirVoz({ ...vozApagada, fase: "conectando" }, { tipo: "error", causa: "permiso" });
  assert.equal(e.fase, "error");
  assert.equal(e.aviso, "Sin permiso para el micrófono. Activalo en Ajustes.");
});

test("una falla del servidor avisa que el juego sigue", () => {
  const e = seguir(vozApagada, { tipo: "entrar" }, { tipo: "error", causa: "servidor" });
  assert.equal(e.fase, "error");
  assert.equal(e.aviso, "La voz no está disponible. El juego sigue.");
});

test("la sobremesa y los demás rechazos muestran el mensaje de la API", () => {
  const sobremesa = seguir(vozApagada, { tipo: "entrar" },
    { tipo: "error", causa: "sobremesa", mensaje: "Terminó la sobremesa de voz de esta partida." });
  assert.equal(sobremesa.aviso, "Terminó la sobremesa de voz de esta partida.");
  const espera = seguir(vozApagada, { tipo: "entrar" }, { tipo: "error", causa: "otra", mensaje: "Esperá 7 s para volver a pedir la voz." });
  assert.equal(espera.aviso, "Esperá 7 s para volver a pedir la voz.");
  const sinMensaje = seguir(vozApagada, { tipo: "entrar" }, { tipo: "error", causa: "otra" });
  assert.equal(sinMensaje.aviso, "La voz no está disponible. El juego sigue.");
});

test("reconectando muestra su aviso", () => {
  const e = seguir(vozApagada, { tipo: "entrar" }, { tipo: "conectada" }, { tipo: "reconectando" });
  assert.equal(e.fase, "reconectando");
  assert.equal(e.aviso, "Reconectando la voz…");
  const vuelta = reducirVoz(e, { tipo: "conectada" });
  assert.equal(vuelta.fase, "conectada");
  assert.equal(vuelta.aviso, "");
});

test("otro dispositivo apaga la voz con su aviso y sin reintento", () => {
  const e = seguir(vozApagada, { tipo: "entrar" }, { tipo: "conectada" }, { tipo: "otro-dispositivo" });
  assert.equal(e.fase, "apagada");
  assert.equal(e.aviso, "Entraste a la voz desde otro dispositivo.");
  // Un aviso tardío de la conexión vieja no la vuelve a encender.
  assert.equal(reducirVoz(e, { tipo: "conectada" }).fase, "apagada");
  assert.equal(reducirVoz(e, { tipo: "reconectando" }).fase, "apagada");
});

test("perder el asiento apaga la voz", () => {
  const e = seguir(vozApagada, { tipo: "entrar" }, { tipo: "conectada" }, { tipo: "hablando", asientos: [1] }, { tipo: "sin-asiento" });
  assert.deepEqual(e, vozApagada);
});

test("salir apaga la voz y descarta los avisos tardíos", () => {
  const e = seguir(vozApagada, { tipo: "entrar" }, { tipo: "conectada" }, { tipo: "silenciar", si: true }, { tipo: "salir" });
  assert.deepEqual(e, vozApagada);
  assert.deepEqual(reducirVoz(e, { tipo: "error", causa: "servidor" }), vozApagada);
  assert.deepEqual(reducirVoz(e, { tipo: "hablando", asientos: [2] }), vozApagada);
});

test("silenciar para mí no toca el micrófono propio", () => {
  const conectada = seguir(vozApagada, { tipo: "entrar" }, { tipo: "conectada" });
  const e = reducirVoz(conectada, { tipo: "silenciar-para-mi", asiento: 2, si: true });
  assert.deepEqual(e.silenciadosParaMi, [2]);
  assert.equal(e.silenciado, false);
  assert.deepEqual(reducirVoz(reducirVoz(e, { tipo: "silenciar-para-mi", asiento: 2, si: true }),
    { tipo: "silenciar-para-mi", asiento: 0, si: true }).silenciadosParaMi, [0, 2]);
  assert.deepEqual(reducirVoz(e, { tipo: "silenciar-para-mi", asiento: 2, si: false }).silenciadosParaMi, []);
  const muda = reducirVoz(e, { tipo: "silenciar", si: true });
  assert.equal(muda.silenciado, true);
  assert.deepEqual(muda.silenciadosParaMi, [2]);
});

test("volver a entrar después de un error limpia el aviso", () => {
  const e = seguir(vozApagada, { tipo: "entrar" }, { tipo: "error", causa: "servidor" }, { tipo: "entrar" });
  assert.equal(e.fase, "conectando");
  assert.equal(e.aviso, "");
});

test("quién habla y quién se silenció solo cuentan con la voz conectada", () => {
  const conectada = seguir(vozApagada, { tipo: "entrar" }, { tipo: "conectada" });
  assert.deepEqual(reducirVoz(conectada, { tipo: "hablando", asientos: [3, 1, 3] }).hablando, [1, 3]);
  assert.deepEqual(reducirVoz(conectada, { tipo: "se-silenciaron", asientos: [2] }).seSilenciaron, [2]);
  assert.deepEqual(reducirVoz({ ...vozApagada, fase: "conectando" }, { tipo: "hablando", asientos: [1] }).hablando, []);
});

test("los errores de la API se traducen a la causa de la voz", () => {
  assert.deepEqual(errorDeVoz(new ErrorMesa(503, "La voz no está disponible. El juego sigue.")), { tipo: "error", causa: "servidor" });
  assert.deepEqual(errorDeVoz(new ErrorMesa(410, "Terminó la sobremesa de voz de esta partida.")),
    { tipo: "error", causa: "sobremesa", mensaje: "Terminó la sobremesa de voz de esta partida." });
  assert.deepEqual(errorDeVoz(new ErrorMesa(429, "Esperá 7 s para volver a pedir la voz.")),
    { tipo: "error", causa: "otra", mensaje: "Esperá 7 s para volver a pedir la voz." });
  assert.deepEqual(errorDeVoz(new TypeError("Failed to fetch")), { tipo: "error", causa: "servidor" });
  const negado = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
  assert.deepEqual(errorDeVoz(negado), { tipo: "error", causa: "permiso" });
});

test("la identidad de LiveKit se traduce al número de asiento", () => {
  assert.equal(asientoDeIdentidad("asiento-0"), 0);
  assert.equal(asientoDeIdentidad("asiento-5"), 5);
  assert.equal(asientoDeIdentidad("asiento-x"), null);
  assert.equal(asientoDeIdentidad("otro-2"), null);
});

test("solo silencian los sonidos las plataformas con eco", () => {
  // Hasta medir el eco en cada plataforma (#512), ninguna arriesga que la mesa oiga los cantos dos veces.
  for (const p of ["ios", "android", "chrome", "safari", "firefox", "otra"] as const) assert.equal(silenciaSonidosEnVoz(p), true, p);
});

test("el navegador se reconoce por su agente", () => {
  assert.equal(plataformaDeNavegador("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"), "chrome");
  assert.equal(plataformaDeNavegador("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0"), "chrome");
  assert.equal(plataformaDeNavegador("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15"), "safari");
  assert.equal(plataformaDeNavegador("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0"), "firefox");
  assert.equal(plataformaDeNavegador("Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0 Mobile/15E148 Safari/604.1"), "safari");
  assert.equal(plataformaDeNavegador(""), "otra");
});

test("el volumen de la mesa sigue la voz: mitad si otro habla, nada donde hay eco", () => {
  const conectada = seguir(vozApagada, { tipo: "entrar" }, { tipo: "conectada" });
  assert.equal(volumenDeMesa(vozApagada, 0, true), 1);
  assert.equal(volumenDeMesa({ ...vozApagada, fase: "error", aviso: "x" }, 0, true), 1);
  assert.equal(volumenDeMesa(conectada, 0, true), 0);
  assert.equal(volumenDeMesa({ ...vozApagada, fase: "conectando" }, 0, true), 0);
  assert.equal(volumenDeMesa(conectada, 0, false), 1);
  // La voz propia no baja los cantos: solo cuenta que hable otro asiento.
  assert.equal(volumenDeMesa(reducirVoz(conectada, { tipo: "hablando", asientos: [0] }), 0, false), 1);
  assert.equal(volumenDeMesa(reducirVoz(conectada, { tipo: "hablando", asientos: [0, 2] }), 0, false), 0.5);
});

test("quién silenció su micrófono ya cuenta mientras la voz conecta", () => {
  const conectando = reducirVoz(vozApagada, { tipo: "entrar" });
  assert.deepEqual(reducirVoz(conectando, { tipo: "se-silenciaron", asientos: [2] }).seSilenciaron, [2]);
});
