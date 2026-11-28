import assert from "node:assert/strict";
import test from "node:test";
import { abrirSonido, precargarVoces, registrarSonido, sonidoDelReparto } from "../../app/src/mesa/sonido.ts";
import { crearEventos } from "../../app/src/mesa/eventos.ts";

test("sin servicio no suenan las acciones o repartos y se puede precargar", async () => {
  registrarSonido(null);
  const eventos = crearEventos();
  const audio = abrirSonido(eventos);
  audio.reproducirEfecto("ficha");
  audio.reproducirVoz(0, { tipo: "canto", canto: "truco" });
  sonidoDelReparto(eventos, [0, 100])();
  audio.cerrar();
  await precargarVoces([0, 1]);
});

test("el reparto usa el canal de la misma mesa que su carta y su voz", async () => {
  const llamadas: string[] = [];
  registrarSonido({
    abrirMesa: () => ({
      reproducirVoz: (a, f) => { llamadas.push(`voz:${a}:${JSON.stringify(f)}`); },
      reproducirEfecto: (n, o) => { llamadas.push("efecto:" + n + "@" + o?.volumen); },
      programarReparto: salidas => { llamadas.push("reparto:" + salidas.join(",")); return () => {}; },
      cerrar: () => { llamadas.push("cerrar"); },
    }),
    precargar: async asientos => { llamadas.push("precargar:" + asientos.join(",")); },
  });
  const eventos = crearEventos();
  const audio = abrirSonido(eventos);
  audio.reproducirEfecto("naipe", { volumen: 0.5 });
  audio.reproducirVoz(2, { tipo: "pie", frase: "veni" });
  sonidoDelReparto(crearEventos(), [80]);
  sonidoDelReparto(eventos, [0, 95]);
  await precargarVoces([0, 1, 2]);
  audio.cerrar();
  registrarSonido(null);
  assert.deepEqual(llamadas, ["efecto:naipe@0.5", 'voz:2:{"tipo":"pie","frase":"veni"}', "reparto:0,95", "precargar:0,1,2", "cerrar"]);
});

test("una precarga que falla no rompe la mesa", async () => {
  registrarSonido({ abrirMesa: () => { throw Error(); }, precargar: () => Promise.reject(new Error("sin red")) });
  await precargarVoces([0]);
  registrarSonido(null);
});

test("un oyente que lanza no corta a los demás", () => {
  const eventos = crearEventos();
  const vistos: string[] = [];
  const aviso = console.warn;
  console.warn = () => {};
  try {
    eventos.escuchar(() => { throw new Error("falla"); });
    eventos.escuchar(e => vistos.push(e.tipo));
    eventos.emitir({ tipo: "chico", nuestro: true });
  } finally {
    console.warn = aviso;
  }
  assert.deepEqual(vistos, ["chico"]);
});
