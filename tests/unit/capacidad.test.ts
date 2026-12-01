import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resumir } from "../../scripts/resumir-capacidad.mjs";

function corrida(archivos: Record<string, string>) {
  const carpeta = mkdtempSync(join(tmpdir(), "truco-capacidad-"));
  for (const [nombre, texto] of Object.entries(archivos)) writeFileSync(join(carpeta, nombre), texto);
  return carpeta;
}

const lat = (p95: number) => ({ n: 100, p50: Math.round(p95 / 3), p95, p99: p95 + 10, max: p95 + 20 });
const cliente = (cambios: Record<string, unknown> = {}) => JSON.stringify({
  modo: "humanos", mesas: 200, espectadoresPorMesa: 1, pensarMs: [1500, 4000], segundos: 600, mesasActivas: 200,
  jugadas: 30000, repartos: 3000, indicaciones: 100, chicos: 40, mesasCreadas: 240, lecturas: 60000, consultasEspectador: 50000,
  noModificadas: 30000, desconexiones: 0, jugadasPorSegundo: 50,
  latenciasMs: { jugada: lat(120), esperaComputadora: lat(900), lectura: lat(80), espectador: lat(60), conexion: lat(40) },
  errores: {}, ...cambios,
});
const base = {
  "stats.tsv": [
    "1\ttruco-capacidad-api-1\t300MiB / 3.8GiB\t40.5%",
    "6\ttruco-capacidad-api-1\t350MiB / 3.8GiB\t60.5%",
    "1\ttruco-capacidad-identidad-1\t700MiB / 1.172GiB\t1.0%",
  ].join("\n"),
  "vm.txt": "1 MemTotal: 4000000 kB MemAvailable: 2000000 kB \n6 MemTotal: 4000000 kB MemAvailable: 1500000 kB \n",
  "inferencias.tsv": "1v1\t5000\t3.1\t9.5\t20.0\t80.0\t0\t\n2v2\t9000\t1.0\t2.0\t4.0\t9.0\t0\t\n",
  "reinicios.txt": "/truco-capacidad-api-1 reinicios=0 oom=false\n",
  "activaciones.txt": "duel 5ddfce0cc19f\n",
};

test("una corrida dentro de los umbrales aguanta y resume memoria e inferencia", () => {
  const texto = resumir(corrida({ ...base, "cliente.json": cliente() }), "2 CPU");
  assert.match(texto, /200 mesas, modo humanos, 10\.0 min: \*\*aguanta\*\*/);
  assert.match(texto, /\| api \| 325 \| 350 \| 3891 \| 51 % \| 61 % \|/);
  assert.match(texto, /mínimo de 1465 MiB disponibles de 3906 MiB/);
  assert.match(texto, /Inferencia 1v1 \(juego\.inferencias, 5000\) \| — \| 3\.1 \/ 9\.5 \/ 20 \/ 80/);
  assert.match(texto, /Modelos activos: duel 5ddfce0cc19f/);
});

test("la latencia, el respaldo, los errores y los reinicios hacen que no aguante", () => {
  const texto = resumir(corrida({
    ...base,
    "inferencias.tsv": "1v1\t1000\t3\t250\t300\t400\t50\ttimeout\n",
    "reinicios.txt": "/truco-capacidad-api-1 reinicios=1 oom=true\n",
    "cliente.json": cliente({
      latenciasMs: { jugada: lat(1800), esperaComputadora: lat(9000), espectador: lat(1500) },
      errores: { "HTTP 503 GET /api/mesas/:id/partida": 900 },
    }),
  }));
  assert.match(texto, /\*\*no aguanta\*\*/);
  for (const motivo of [/p95 de la jugada 1800 ms/, /espera de la computadora 9000 ms/, /p95 del espectador 1500 ms/,
    /respaldo en 5\.00 %/, /900 errores/, /reiniciados o sin memoria/, /1v1: timeout/]) assert.match(texto, motivo);
});

test("el veredicto usa el régimen estable y deja la rampa de altas a la vista", () => {
  const texto = resumir(corrida({ ...base, "cliente.json": cliente({
    latenciasMs: { jugada: lat(3000), esperaComputadora: lat(6000) },
    latenciasEstablesMs: { jugada: lat(400), esperaComputadora: lat(2000) },
  }) }));
  assert.match(texto, /\*\*aguanta\*\*/);
  assert.match(texto, /\| Jugada por WebSocket, del envío a la confirmación \| 133 \/ 400 \/ 410 \/ 420 \| 1000 \/ 3000 \/ 3010 \/ 3020 \|/);
});

test("el rechazo de una elección del jugador simulado no es una falla de capacidad", () => {
  const texto = resumir(corrida({ ...base, "cliente.json": cliente({
    errores: { "WS error: No podés dar esa indicación en esta vuelta.": 239 },
  }) }));
  assert.match(texto, /\*\*aguanta\*\*/);
  assert.match(texto, /Errores del cliente: 0\./);
  assert.match(texto, /Elecciones rechazadas por el servidor: 239 — No podés dar esa indicación en esta vuelta\. \(239\)/);
});
