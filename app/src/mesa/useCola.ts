import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PasosNuevos } from "@eltruco/cliente/secuencia-de-mesa.ts";
import type { Nombre } from "@eltruco/cliente/textos.ts";
import type { Voz } from "@eltruco/cliente/voces.ts";
import {
  avanzar, colaInicial, enPantalla, esperaDelPaso, esperaDelReparto, eventosAlAbrir, eventosEnPantalla, recibir,
  type EntradaDeMesa, type Evento,
} from "./cola.ts";

interface Opciones {
  liviano: boolean;
  alEvento: (e: Evento) => void;
  miAsiento: number | null;
  /** Con nombres, la frase del pie se dice como en la web («Clara, vení»). */
  nombre?: Nombre;
}

/**
 * Presenta en orden las jugadas que llegan juntas. A diferencia de la web, no espera las
 * imágenes: la app precarga los naipes.
 */
export function useColaDePresentacion<T extends EntradaDeMesa | undefined>(actual: T, presencio: boolean, reconexion: number,
    pasosNuevos: PasosNuevos<T>, opciones: Opciones): { partida: T; presentando: boolean; cierrePresentado?: true; voz?: Voz } {
  const [guardada, guardar] = useState(() => colaInicial(actual, presencio, reconexion, pasosNuevos));
  const cola = recibir(guardada, actual, presencio, reconexion, pasosNuevos);
  if (cola !== guardada) guardar(cola);

  const paso = cola.pasos[0];
  const cargado = paso !== undefined && cola.cargado === paso;
  const { liviano } = opciones;
  // Hasta cuándo dura el último reparto anunciado (`Date.now()`): el paso en pantalla no avanza antes.
  const repartoHasta = useRef(0);
  const espera = paso?.espera;
  const antesDelResultado = !!paso?.antesDelResultado;
  const turno = cola.turno;
  useEffect(() => {
    if (espera === undefined) return;
    const seguir = () => guardar(c => c.turno === turno ? avanzar(c) : c);
    // El naipe ya está precargado: la vuelta completa se pinta una vez y enseguida se ve su veredicto.
    if (antesDelResultado && !cargado) {
      seguir();
      return;
    }
    const timer = setTimeout(seguir, esperaDelPaso({ espera }, liviano, repartoHasta.current, Date.now()));
    return () => clearTimeout(timer);
  }, [turno, espera, antesDelResultado, cargado, liviano]);

  const pantalla = enPantalla(cola);
  const { partida, voz } = pantalla;
  const porPaso = paso !== undefined;
  const ultimo = useRef({ partida, voz, base: cola.base });
  const opcionesVigentes = useRef(opciones);
  useLayoutEffect(() => {
    opcionesVigentes.current = opciones;
  });
  // Antes de pintar: el lienzo esconde las cartas del reparto y el tanteador vuelve al número
  // anterior para contarlo, sin que se vea un cuadro con el estado nuevo quieto.
  // Si ya se mostró alguna partida: la primera no tiene con qué compararse (ver `eventosAlAbrir`).
  const abierta = useRef(false);
  useLayoutEffect(() => {
    const previo = ultimo.current;
    ultimo.current = { partida, voz, base: cola.base };
    const { alEvento, miAsiento, nombre } = opcionesVigentes.current;
    let eventos: Evento[];
    if (!abierta.current) {
      if (!partida) return;
      abierta.current = true;
      eventos = eventosAlAbrir(partida, presencio);
    } else {
      // Al reconectar el estado aparece en su lugar, sin sonar el pasado.
      if (previo.base !== cola.base) {
        repartoHasta.current = 0;
        return;
      }
      eventos = eventosEnPantalla(previo, { partida, voz }, porPaso, miAsiento, nombre);
    }
    const reparto = esperaDelReparto(eventos, partida, opcionesVigentes.current.liviano);
    if (reparto > 0) repartoHasta.current = Date.now() + reparto;
    for (const e of eventos) alEvento(e);
  }, [partida, voz, cola.base, porPaso, presencio]);

  return pantalla;
}
