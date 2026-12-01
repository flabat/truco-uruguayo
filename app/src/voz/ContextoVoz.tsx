// La voz propia de la mesa. Vive por encima de `useMesaVisible` (diseño, sección 4): cuando la pestaña o la app
// deja de verse, la mesa se desmonta con su WebSocket de jugadas, pero la voz sigue.
import type { ErrorMesa, Mesa } from "@eltruco/cliente/cliente.ts";
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Platform } from "react-native";
import { cliente } from "../ingreso/plataforma.ts";
import { cederSesionDeAudio, fijarVolumenDeMesa } from "../sonido/index.ts";
import { crearControlVoz, type ControlVoz } from "./control.ts";
import { plataformaDeNavegador, silenciaSonidosEnVoz, type PlataformaDeVoz } from "./eco.ts";
import { reducirVoz, volumenDeMesa, vozApagada, type EstadoVoz } from "./estado.ts";
import { conectarSala, vozPropiaEnEstaPlataforma } from "./sala";

export interface Voz {
  estado: EstadoVoz;
  /** La mesa ofrece la voz propia, tengo asiento y esta plataforma ya puede entrar. */
  disponible: boolean;
  entrar(): void;
  salir(): void;
  silenciar(si: boolean): void;
  silenciarParaMi(asiento: number, si: boolean): void;
}

type Informar = (mesa: Mesa | undefined, error: ErrorMesa | null) => void;

const sinVoz: Voz = {
  estado: vozApagada, disponible: false, entrar() {}, salir() {}, silenciar() {}, silenciarParaMi() {},
};
const ContextoVoz = createContext<Voz>(sinVoz);
const ContextoInformar = createContext<Informar>(() => {});

function plataformaActual(): PlataformaDeVoz {
  if (Platform.OS === "ios" || Platform.OS === "android") return Platform.OS;
  return plataformaDeNavegador(globalThis.navigator?.userAgent ?? "");
}

const enLaVoz = (fase: EstadoVoz["fase"]) => fase === "conectando" || fase === "conectada" || fase === "reconectando";

/** `id` es el de la mesa. Montalo con `key={id}`: otra mesa es otra voz. */
export function ProveedorVoz({ id, children }: { id: string; children: ReactNode }) {
  const [mesa, guardarMesa] = useState<Mesa>();
  const [estado, despachar] = useReducer(reducirVoz, vozApagada);
  const estadoActual = useRef(estado);
  estadoActual.current = estado;
  const [control] = useState<ControlVoz>(() => {
    const ruta = "/api/mesas/" + encodeURIComponent(id);
    return crearControlVoz({
      pedirToken: () => cliente.pedir<{ url: string; token: string }>(ruta + "/voz-propia", {}),
      conectar: conectarSala,
      despachar,
      fase: () => estadoActual.current.fase,
    });
  });

  const disponible = vozPropiaEnEstaPlataforma && mesa?.vozPropiaDisponible === true && mesa.miAsiento != null && !mesa.cancelada;
  const miAsiento = mesa?.miAsiento ?? null;

  const entrar = useCallback(() => {
    if (disponible) control.entrar();
  }, [control, disponible]);

  // La mesa avisa cada lectura. Sin asiento (o con un rechazo de la mesa), la voz se corta sola.
  const informar = useCallback<Informar>((nueva, error) => {
    if (nueva) guardarMesa(nueva);
    control.informar(nueva, error);
  }, [control]);

  useEffect(() => () => control.cerrar(), [control]);

  // Los cantos y los efectos durante la voz (diseño, sección 6).
  const [silenciaEnVoz] = useState(() => silenciaSonidosEnVoz(plataformaActual()));
  const volumen = volumenDeMesa(estado, miAsiento, silenciaEnVoz);
  const cedida = enLaVoz(estado.fase);
  useEffect(() => fijarVolumenDeMesa(volumen), [volumen]);
  useEffect(() => cederSesionDeAudio(cedida), [cedida]);
  useEffect(() => () => {
    fijarVolumenDeMesa(1);
    cederSesionDeAudio(false);
  }, []);

  const valor = useMemo<Voz>(() => ({
    estado, disponible, entrar, salir: control.salir, silenciar: control.silenciar, silenciarParaMi: control.silenciarParaMi,
  }), [estado, disponible, entrar, control]);
  return (
    <ContextoInformar.Provider value={informar}>
      <ContextoVoz.Provider value={valor}>{children}</ContextoVoz.Provider>
    </ContextoInformar.Provider>
  );
}

/** Fuera de `ProveedorVoz` (el visor de espectadores) no hay voz propia. */
export const useVoz = (): Voz => useContext(ContextoVoz);

/** La mesa en juego le pasa cada lectura a la voz. */
export function useInformarMesaAVoz(mesa: Mesa | undefined, error: ErrorMesa | null) {
  const informar = useContext(ContextoInformar);
  useEffect(() => informar(mesa, error), [informar, mesa, error]);
}
