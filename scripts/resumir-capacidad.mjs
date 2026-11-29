// Resume una corrida de scripts/medir-capacidad.sh en Markdown y decide si la carga se sostuvo (#526).
// Uso: node scripts/resumir-capacidad.mjs CARPETA [descripción de los recursos]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Umbrales de "aguanta". Un jugador nota una jugada lenta pasado un segundo, y la espera de la computadora
// pasado dos segundos: con 400 mesas el p95 llegó a 4,8 s y el ritmo por mesa cayó a la mitad (#526). El respaldo de la inferencia juega peor: más de 1 % ya cambia la partida.
export const umbrales = { jugadaP95: 1000, esperaP95: 2000, espectadorP95: 1000, respaldo: 0.01, errores: 0.001, memoriaLibre: 0.1 };

const bytes = texto => {
  const m = /([\d.]+)\s*([KMGT]?i?B)/.exec(texto);
  if (!m) return NaN;
  const f = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9 }[m[2]] ?? 1;
  return Number(m[1]) * f;
};
const mib = b => Math.round(b / 1024 ** 2);

export function resumir(carpeta, recursos = "") {
  const leer = archivo => existsSync(join(carpeta, archivo)) ? readFileSync(join(carpeta, archivo), "utf8") : "";
  const cliente = JSON.parse(leer("cliente.json") || "{}");
  const servicios = new Map();
  for (const linea of leer("stats.tsv").split("\n").filter(Boolean)) {
    const [, nombre, memoria, cpu] = linea.split("\t");
    const servicio = nombre.replace(/^truco-capacidad-/, "").replace(/-\d+$/, "");
    const s = servicios.get(servicio) ?? { memorias: [], cpus: [], limite: 0 };
    const [uso, limite] = memoria.split("/");
    s.memorias.push(bytes(uso));
    s.limite = bytes(limite);
    s.cpus.push(parseFloat(cpu));
    servicios.set(servicio, s);
  }
  const vm = leer("vm.txt").split("\n").filter(Boolean).map(l => {
    const total = Number(/MemTotal: (\d+)/.exec(l)?.[1]) * 1024, libre = Number(/MemAvailable: (\d+)/.exec(l)?.[1]) * 1024;
    return { total, libre };
  }).filter(v => v.total);
  const minLibre = vm.length ? Math.min(...vm.map(v => v.libre)) : NaN;
  const totalVm = vm[0]?.total ?? NaN;
  const inferencias = leer("inferencias.tsv").split("\n").filter(Boolean).map(l => {
    const [modo, n, p50, p95, p99, max, respaldos, motivos] = l.split("\t");
    return { modo, n: Number(n), p50: Number(p50), p95: Number(p95), p99: Number(p99), max: Number(max), respaldos: Number(respaldos), motivos };
  });
  const totalInf = inferencias.reduce((a, i) => a + i.n, 0);
  const totalResp = inferencias.reduce((a, i) => a + i.respaldos, 0);
  const reinicios = leer("reinicios.txt").split("\n").filter(Boolean);
  const caidas = reinicios.filter(l => !/reinicios=0 oom=false/.test(l));
  const log = leer("api.log");
  const fallasApi = new Map();
  for (const l of log.split("\n")) {
    const m = /(No se pudo[^.]*|Error[^\n]{0,80}|error[^\n]{0,80})/.exec(l);
    if (m) fallasApi.set(m[1], (fallasApi.get(m[1]) ?? 0) + 1);
  }
  // "WS error: …" es el rechazo de una elección del jugador simulado (una indicación que llegó tarde, por
  // ejemplo): el servidor respondió bien. Se informa aparte y no cuenta como falla de capacidad.
  const todos = Object.entries(cliente.errores ?? {});
  const rechazos = todos.filter(([k]) => k.startsWith("WS error: "));
  const errores = todos.filter(([k]) => !k.startsWith("WS error: ")).reduce((a, [, v]) => a + v, 0);
  const operaciones = (cliente.jugadas ?? 0) + (cliente.repartos ?? 0) + (cliente.lecturas ?? 0)
    + (cliente.consultasEspectador ?? 0) + (cliente.mesasCreadas ?? 0);
  // El veredicto usa el régimen estable (sin la rampa de altas) cuando la corrida lo tiene.
  const todo = cliente.latenciasMs ?? {};
  const estable = cliente.latenciasEstablesMs;
  const l = estable && Object.values(estable).some(Boolean) ? estable : todo;

  const fallas = [];
  if (caidas.length) fallas.push(`contenedores reiniciados o sin memoria: ${caidas.join("; ")}`);
  if (minLibre / totalVm < umbrales.memoriaLibre) fallas.push(`la VM bajó a ${mib(minLibre)} MiB disponibles`);
  if (operaciones && errores / operaciones > umbrales.errores) fallas.push(`${errores} errores en ${operaciones} operaciones`);
  if (l.jugada && l.jugada.p95 > umbrales.jugadaP95) fallas.push(`p95 de la jugada ${l.jugada.p95} ms`);
  if (l.esperaComputadora && l.esperaComputadora.p95 > umbrales.esperaP95) fallas.push(`p95 de la espera de la computadora ${l.esperaComputadora.p95} ms`);
  if (l.espectador && l.espectador.p95 > umbrales.espectadorP95) fallas.push(`p95 del espectador ${l.espectador.p95} ms`);
  if (totalInf && totalResp / totalInf > umbrales.respaldo) fallas.push(`respaldo en ${(100 * totalResp / totalInf).toFixed(2)} % de las inferencias`);
  if (cliente.modo === "humanos" && cliente.mesasActivas < cliente.mesas * 0.95) fallas.push(`sólo ${cliente.mesasActivas} mesas activas al final`);

  const p = x => x ? `${x.p50} / ${x.p95} / ${x.p99} / ${x.max}` : "—";
  const filas = [...servicios].sort().map(([s, d]) => {
    const prom = d.memorias.reduce((a, b) => a + b, 0) / d.memorias.length;
    const cpu = d.cpus.reduce((a, b) => a + b, 0) / d.cpus.length;
    return `| ${s} | ${mib(prom)} | ${mib(Math.max(...d.memorias))} | ${mib(d.limite)} | ${cpu.toFixed(0)} % | ${Math.max(...d.cpus).toFixed(0)} % |`;
  });
  const minutos = (cliente.segundos ?? 0) / 60;
  return [
    `## ${cliente.mesas} mesas, modo ${cliente.modo}, ${minutos.toFixed(1)} min: ${fallas.length ? "**no aguanta**" : "**aguanta**"}`,
    "",
    recursos && `Recursos: ${recursos}. Modelos activos: ${leer("activaciones.txt").trim().split("\n").join(", ") || "ninguno (V1)"}.`,
    `Espectadores por mesa: ${cliente.espectadoresPorMesa}. El jugador simulado piensa ${cliente.pensarMs?.join("–")} ms.`,
    "",
    ...(fallas.length ? ["Motivos:", ...fallas.map(f => `- ${f}`), ""] : []),
    "| Servicio | Memoria media (MiB) | Máxima (MiB) | Límite (MiB) | CPU media | CPU máxima |",
    "|---|---:|---:|---:|---:|---:|",
    ...filas,
    "",
    `VM: mínimo de ${mib(minLibre)} MiB disponibles de ${mib(totalVm)} MiB.`,
    "",
    "| Medida (ms), p50 / p95 / p99 / máx | Régimen estable | Toda la corrida |",
    "|---|---|---|",
    `| Jugada por WebSocket, del envío a la confirmación | ${p(l.jugada)} | ${p(todo.jugada)} |`,
    `| Espera de la computadora, de la confirmación al turno propio | ${p(l.esperaComputadora)} | ${p(todo.esperaComputadora)} |`,
    `| Lectura de la partida tras un aviso | ${p(l.lectura)} | ${p(todo.lectura)} |`,
    `| Consulta del espectador | ${p(l.espectador)} | ${p(todo.espectador)} |`,
    `| Conexión WebSocket | ${p(l.conexion)} | ${p(todo.conexion)} |`,
    ...inferencias.map(i => `| Inferencia ${i.modo} (juego.inferencias, ${i.n}) | — | ${i.p50} / ${i.p95} / ${i.p99} / ${i.max} |`),
    "",
    `Jugadas humanas: ${cliente.jugadas ?? 0} (${cliente.jugadasPorSegundo ?? 0}/s), repartos ${cliente.repartos ?? 0}, chicos terminados ${cliente.chicos ?? 0},`
      + ` mesas creadas ${cliente.mesasCreadas ?? 0}, mesas activas al final ${cliente.mesasActivas ?? 0}.`,
    ...(cliente.modo === "humanos" && cliente.segundos ? [`Ritmo por mesa: ${(60 * (cliente.jugadas ?? 0) / cliente.segundos / cliente.mesas).toFixed(1)}`
      + " jugadas humanas por minuto. Si al sumar mesas baja, el servidor ya no da abasto aunque las latencias pasen."] : []),
    `Inferencias: ${totalInf} (${minutos ? (totalInf / (minutos * 60)).toFixed(1) : 0}/s), con respaldo ${totalResp}`
      + `${totalResp ? ` (${inferencias.filter(i => i.motivos).map(i => `${i.modo}: ${i.motivos}`).join("; ")})` : ""}.`,
    ...(cliente.modo === "computadoras" && totalInf ? [`Cada ensayo juega en promedio una decisión cada`
      + ` ${(cliente.mesas / (totalInf / (minutos * 60))).toFixed(1)} s: el trabajador de turnos atiende una mesa por vez.`] : []),
    `Consultas de espectador: ${cliente.consultasEspectador ?? 0}, 304: ${cliente.noModificadas ?? 0}. Desconexiones WebSocket: ${cliente.desconexiones ?? 0}.`,
    `Errores del cliente: ${errores}${errores ? " — " + todos.filter(([k]) => !k.startsWith("WS error: ")).map(([k, v]) => `${k}: ${v}`).join("; ") : ""}.`,
    `Elecciones rechazadas por el servidor: ${rechazos.reduce((a, [, v]) => a + v, 0)}${rechazos.length ? " — " + rechazos.map(([k, v]) => `${k.slice(10)} (${v})`).join("; ") : ""}.`,
    `Mensajes de error de la API: ${[...fallasApi].map(([k, v]) => `${k} (${v})`).join("; ") || "ninguno"}.`,
    "",
  ].filter(x => x !== false).join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(resumir(process.argv[2], process.argv[3]));
}
