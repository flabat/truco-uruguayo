import type { VistaOnline } from "@eltruco/motor/mesa-online.ts";
import type { IndicacionPie } from "@eltruco/motor/senas-pie.ts";
import { entreCartas, vueltaCompleta, type Paso } from "./secuencia-de-mesa.ts";
import { pausaDeVoz, vocesEnAccion } from "./voces.ts";

/** Hechos de un solo lance ya autorizados para esta lectura. */
export interface RegistroDeLance extends Pick<VistaOnline, "acciones" | "vueltas" | "cobros" | "indiceCobroLateral"> {
  vueltaActual?: VistaOnline["vueltaActual"];
  resultado?: { motivo: string } | null;
  indicaciones?: readonly IndicacionPie[];
}

export interface CorteDeLance extends Pick<VistaOnline, "acciones" | "vueltas" | "vueltaActual" | "cobros" | "indiceCobroLateral" | "valorTruco"> {
  indicaciones?: readonly IndicacionPie[];
}

export function continuaLance(antes: RegistroDeLance, ahora: RegistroDeLance) {
  const palabras = ahora.indicaciones ?? [];
  return antes.acciones.every((a, i) => {
    const b = ahora.acciones[i];
    return b && a.tipo === b.tipo && a.asiento === b.asiento
      && (a.tipo !== "carta" || b.tipo === "carta" && a.carta === b.carta);
  }) && (antes.indicaciones ?? []).every((a, i) => {
    const b = palabras[i];
    return b && a.indiceAccion === b.indiceAccion && a.emisor === b.emisor && a.destinatario === b.destinatario
      && a.frase === b.frase && a.carta === b.carta && a.vuelta === b.vuelta;
  }) && palabras.slice(antes.indicaciones?.length ?? 0).every(p => p.indiceAccion >= antes.acciones.length);
}

interface Opciones<T> {
  cantidad: number;
  miAsiento: number | null;
  proyectar: (c: CorteDeLance) => T;
  final: T;
  enVivo: boolean;
  reparto?: boolean;
  cierraChico?: boolean;
}

/** Cada palabra, voz, carta y cobro avanza el mismo prefijo en Jugar y Mirar. */
export function pasosDeLance<T>(antes: RegistroDeLance | undefined, registro: RegistroDeLance,
    opciones: Opciones<T>, pendientes: Paso<T>[] = []): Paso<T>[] {
  if (antes && !continuaLance(antes, registro)) return [];
  const pasos = [...pendientes];
  const palabras = registro.indicaciones ?? [];
  let dichas = antes?.indicaciones?.length ?? 0;
  const desde = antes?.acciones.length ?? 0;
  const { acciones, vueltas, cobros } = registro;
  const lateral = cobros.find(c => c.motivo !== "truco");
  const indiceCobro = registro.indiceCobroLateral ?? (lateral?.comparacionFlor ?? lateral?.comparacionEnvido)?.indiceAccion;
  let cobrados = antes?.cobros ?? [];

  function corte(cantidad: number, antesDelVeredicto = false): CorteDeLance {
    const prefijo = acciones.slice(0, cantidad);
    const jugadas = prefijo.flatMap(a => a.tipo === "carta" ? [{ asiento: a.asiento, carta: a.carta }] : []);
    const cerradas = Math.max(0, Math.min(vueltas.length, Math.floor(jugadas.length / opciones.cantidad)) - Number(antesDelVeredicto));
    const enMesa = jugadas.slice(cerradas * opciones.cantidad);
    const salida = enMesa[0]?.asiento ?? vueltas[cerradas]?.salida ?? registro.vueltaActual?.salida;
    return {
      acciones: prefijo, vueltas: vueltas.slice(0, cerradas),
      vueltaActual: salida === undefined ? null : { salida, jugadas: enMesa },
      cobros: cobrados,
      indiceCobroLateral: cobrados.some(c => c.motivo !== "truco") ? indiceCobro : undefined,
      indicaciones: registro.indicaciones?.slice(0, dichas),
      valorTruco: 1 + prefijo.filter(a => a.tipo === "truco" || a.tipo === "retruco" || a.tipo === "vale-cuatro").length,
    };
  }

  const hayCierre = Boolean(registro.resultado && !antes?.resultado || opciones.cierraChico);
  if (opciones.reparto && (acciones.length || palabras.length)) {
    pasos.push({ partida: opciones.proyectar(corte(0)), espera: entreCartas });
  }
  // Un pase privado de flor puede confirmar el tanto del último «Quiero» sin sumar
  // una acción pública. Se oyen las declaraciones recién publicadas antes del cobro.
  if (antes && lateral && indiceCobro !== undefined && indiceCobro < desde && !cobrados.some(c => c.motivo !== "truco")) {
    const partida = opciones.proyectar(corte(desde));
    for (const voz of vocesEnAccion({ acciones, cobros, indiceCobroLateral: indiceCobro }, indiceCobro).slice(1)) {
      pasos.push({ partida, voz, espera: pausaDeVoz });
    }
    cobrados = cobros.filter(c => c.motivo !== "truco");
    const alDia = desde === acciones.length && dichas === palabras.length && !hayCierre && opciones.enVivo;
    pasos.push({ partida: alDia ? opciones.final : opciones.proyectar(corte(desde)), espera: entreCartas });
  }
  for (let i = desde; i <= acciones.length; i++) {
    while (dichas < palabras.length && palabras[dichas].indiceAccion === i) {
      dichas++;
      const alDia = i === acciones.length && dichas === palabras.length && !hayCierre && cobrados.length === cobros.length;
      pasos.push({ partida: alDia && opciones.enVivo ? opciones.final : opciones.proyectar(corte(i)), espera: pausaDeVoz });
    }
    if (i === acciones.length) break;

    const a = acciones[i];
    const esUltima = i === acciones.length - 1 && dichas === palabras.length;
    const cobra = i === indiceCobro && lateral && !cobrados.some(c => c.motivo !== "truco");
    const alDia = esUltima && opciones.enVivo && !cobra && !hayCierre && cobrados.length === cobros.length;
    const tablero = corte(i + 1);
    const partida = alDia ? opciones.final : opciones.proyectar(tablero);
    if (a.tipo === "carta") {
      const completa = tablero.vueltas.length > corte(i).vueltas.length;
      const antesDelResultado = completa ? opciones.proyectar(corte(i + 1, true)) : undefined;
      pasos.push({ partida, antesDelResultado, espera: completa ? vueltaCompleta : entreCartas });
    } else {
      for (const voz of vocesEnAccion({ acciones, cobros, indiceCobroLateral: indiceCobro }, i)) {
        // La voz del propio botón ya fue presentada; sus tantos y «Son buenas» siguen siendo públicos.
        if (voz.indice === 0 && voz.asiento === opciones.miAsiento) continue;
        pasos.push({ partida, voz, espera: pausaDeVoz });
      }
    }
    if (cobra) {
      cobrados = cobros.filter(c => c.motivo !== "truco");
      const completo = esUltima && !hayCierre && opciones.enVivo;
      pasos.push({ partida: completo ? opciones.final : opciones.proyectar(corte(i + 1)), espera: entreCartas });
    }
  }
  // También puede llegar un cierre sin cambiar la cantidad de acciones (o después del último globo).
  if (hayCierre || (!opciones.enVivo && !antes?.resultado)) {
    pasos.push({ partida: opciones.final, cierre: true, espera: vueltaCompleta });
  }
  return pasos;
}

/** Tanteador en el prefijo mostrado. Las versiones antiguas pueden omitir el ancla del cobro. */
export function puntosDelCorte(inicio: readonly [number, number], cobros: VistaOnline["cobros"], meta: number): [number, number] {
  const puntos: [number, number] = [...inicio];
  for (const c of cobros) puntos[c.equipo] = Math.min(meta, puntos[c.equipo] + c.tantos);
  return puntos;
}
