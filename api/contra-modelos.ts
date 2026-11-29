// Resultado de las personas contra cada modelo de la computadora (issue #527).
// El panel de gestión lo sirve en GET /api/gestion/modelos (api/gestion-datos.ts).
import { edicionDeMesa, textoModelo, type ClaveModelo } from "@eltruco/cliente/modelos.ts";

// Una fila por chico terminado sin abandonos ni reemplazos,
// en una mesa de personas con al menos una computadora. Las exhibiciones y los ensayos son solo de computadoras.
type Modo = "1v1" | "2v2" | "3v3";
export interface ChicoContraModelo {
  mesa: string;
  politica: string;
  modo: Modo;
  formato: ClaveModelo;
  nombre: string | null;
  publicado: string | null;
  activo: boolean;
  ganador: 0 | 1;
  asientos: {equipo: 0 | 1; humano: boolean; jugador: string | null}[];
}
interface Balance { chicos: number; ganados: number; perdidos: number }
export interface ResultadoModelo extends Balance {
  modelo: string;
  politica: string;
  formato: ClaveModelo;
  modo: Modo;
  activo: boolean;
  personas: number;
  // Todas las computadoras en un equipo y todas las personas en el otro.
  soloPersonas: Balance;
  // Las personas tienen al menos una computadora de compañera: el modelo juega en los dos equipos.
  conCompanera: Balance;
}

const sinBalance = (): Balance => ({chicos: 0, ganados: 0, perdidos: 0});
function sumar(balance: Balance, gano: boolean) {
  balance.chicos++;
  if (gano) balance.ganados++;
  else balance.perdidos++;
}

/**
 * Suma los chicos desde el lado de las personas: ganados son los que ganó el equipo con personas.
 * Una mesa con personas en los dos equipos no mide al modelo contra personas y queda en `descartadas`.
 */
export function resumirContraModelos(chicos: readonly ChicoContraModelo[]) {
  const grupos = new Map<string, ResultadoModelo & {jugadores: Set<string>}>();
  let descartadas = 0;
  for (const chico of chicos) {
    const equipos = new Set(chico.asientos.filter(a => a.humano).map(a => a.equipo));
    if (equipos.size !== 1 || !chico.asientos.some(a => !a.humano)) {
      descartadas++;
      continue;
    }
    const [equipo] = equipos;
    const companera = chico.asientos.some(a => !a.humano && a.equipo === equipo);
    const {formato} = chico;
    const clave = [chico.politica, chico.modo, formato].join("/");
    let grupo = grupos.get(clave);
    if (!grupo) {
      const nombre = edicionDeMesa(chico.politica, formato, chico.nombre, chico.publicado)?.nombre;
      grupo = {modelo: textoModelo(nombre, chico.politica), politica: chico.politica, formato, modo: chico.modo,
        activo: chico.activo, ...sinBalance(), personas: 0, soloPersonas: sinBalance(), conCompanera: sinBalance(),
        jugadores: new Set()};
      grupos.set(clave, grupo);
    }
    const gano = chico.ganador === equipo;
    sumar(grupo, gano);
    sumar(companera ? grupo.conCompanera : grupo.soloPersonas, gano);
    for (const a of chico.asientos) if (a.humano && a.jugador) grupo.jugadores.add(a.jugador);
  }
  const orden: Record<Modo, number> = {"1v1": 0, "2v2": 1, "3v3": 2};
  const resultados = [...grupos.values()].map(({jugadores, ...grupo}) => ({...grupo, personas: jugadores.size}))
    .sort((a, b) => Number(b.activo) - Number(a.activo) || orden[a.modo] - orden[b.modo]
      || a.formato.localeCompare(b.formato) || a.modelo.localeCompare(b.modelo) || a.politica.localeCompare(b.politica));
  return {resultados, descartadas};
}

// Solo chicos cerrados como terminados: el cierre por abandono, los asientos cedidos a una computadora
// y las salidas quedan afuera aunque la mesa tenga ganador.
export const consultaContraModelos = `
  SELECT m.id AS mesa, m.politica, m.modo, m.version_senas AS "versionSenas", p.nombre,
         to_char(p.publicada_el, 'YYYY-MM-DD') AS publicado,
         EXISTS (SELECT 1 FROM juego.activaciones x WHERE x.pin = m.politica) AS activo,
         (c.evento->>'ganador')::integer AS ganador,
         (SELECT jsonb_agg(jsonb_build_object('equipo', a.asiento % 2, 'humano', NOT a.computadora, 'jugador', a.jugador)
                 ORDER BY a.asiento) FROM juego.asientos a WHERE a.mesa = m.id) AS asientos
    FROM juego.mesas m
    JOIN juego.eventos_chico c ON c.mesa = m.id AND c.evento->>'tipo' = 'cierre' AND c.evento->>'estado' = 'terminado'
    LEFT JOIN juego.publicaciones_modelo p ON p.pin = m.politica
   WHERE m.origen = 'humana' AND NOT m.solo_computadoras AND m.cancelada IS NULL
     AND EXISTS (SELECT 1 FROM juego.asientos a WHERE a.mesa = m.id AND a.computadora)
     AND NOT EXISTS (SELECT 1 FROM juego.asientos a WHERE a.mesa = m.id AND (a.cedido OR a.salida IS NOT NULL))
     AND ($1::text IS NULL OR left(c.evento->>'fecha', 10) >= $1)
     AND ($2::text IS NULL OR left(c.evento->>'fecha', 10) <= $2)`;

