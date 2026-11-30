// La voz propia de la mesa. Vive por encima de `useMesaVisible` (diseño, sección 4): cuando la pestaña o la app
// deja de verse, la mesa se desmonta con su WebSocket de jugadas, pero la voz sigue.
import type { ErrorMesa, Mesa } from "@eltruco/cliente/cliente.ts";
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Platform } from "react-native";
import { cliente } from "../ingreso/plataforma.ts";
import { cederSesionDeAudio, fijarVolumenDeMesa } from "../sonido/index.ts";
import { plataformaDeNavegador, silenciaSonidosEnVoz, type PlataformaDeVoz } from "./eco.ts";
import { errorDeVoz, reducirVoz, volumenDeMesa, vozApagada, type EstadoVoz, type EventoVoz } from "./estado.ts";
import { conectarSala, vozPropiaEnEstaPlataforma, type SalaVoz } from "./sala";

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

const terminales = new Set<EventoVoz["tipo"]>(["otro-dispositivo", "sin-asiento", "error"]);
const enLaVoz = (fase: EstadoVoz["fase"]) => fase === "conectando" || fase === "conectada" || fase === "reconectando";

/** `id` es el de la mesa. Montalo con `key={id}`: otra mesa es otra voz. */
export function ProveedorVoz({ id, children }: { id: string; children: ReactNode }) {
  const ruta = "/api/mesas/" + encodeURIComponent(id);
  const [mesa, guardarMesa] = useState<Mesa>();
  const [estado, despachar] = useReducer(reducirVoz, vozApagada);
  const estadoActual = useRef(estado);
  estadoActual.current = estado;
  const sala = useRef<SalaVoz | null>(null);
  // Cada entrada o salida cambia la generación: lo que llega de una conexión vieja se descarta.
  const generacion = useRef(0);

  const disponible = vozPropiaEnEstaPlataforma && mesa?.vozPropiaDisponible === true && mesa.miAsiento != null && !mesa.cancelada;
  const miAsiento = mesa?.miAsiento ?? null;

  const cortar = useCallback((evento: EventoVoz) => {
    generacion.current++;
    const anterior = sala.current;
    sala.current = null;
    void anterior?.salir();
    despachar(evento);
  }, []);

  const entrar = useCallback(() => {
    if (!disponible || enLaVoz(estadoActual.current.fase)) return;
    const mia = ++generacion.current;
    const vigente = () => mia === generacion.current;
    despachar({ tipo: "entrar" });
    void (async () => {
      try {
        const { url, token } = await cliente.pedir<{ url: string; token: string }>(ruta + "/voz-propia", {});
        if (!vigente()) return;
        const abierta = await conectarSala(url, token, evento => {
          if (!vigente()) return;
          if (terminales.has(evento.tipo)) sala.current = null;
          despachar(evento);
        });
        if (!vigente()) return void abierta.salir();
        sala.current = abierta;
        despachar({ tipo: "conectada" });
      } catch (error) {
        if (vigente()) despachar(errorDeVoz(error));
      }
    })();
  }, [disponible, ruta]);

  const salir = useCallback(() => cortar({ tipo: "salir" }), [cortar]);
  const silenciar = useCallback((si: boolean) => {
    void sala.current?.silenciar(si).catch(() => {});
    despachar({ tipo: "silenciar", si });
  }, []);
  const silenciarParaMi = useCallback((asiento: number, si: boolean) => {
    sala.current?.silenciarParaMi(asiento, si);
    despachar({ tipo: "silenciar-para-mi", asiento, si });
  }, []);

  // La mesa avisa cada lectura. Sin asiento (o con 404), la voz se corta sola.
  const informar = useCallback<Informar>((nueva, error) => {
    if (nueva) guardarMesa(nueva);
    const sinAsiento = error?.status === 404 || error?.status === 410 || (nueva !== undefined && (nueva.miAsiento == null || nueva.cancelada));
    if (sinAsiento && enLaVoz(estadoActual.current.fase)) cortar({ tipo: "sin-asiento" });
  }, [cortar]);

  useEffect(() => () => {
    generacion.current++;
    void sala.current?.salir();
    sala.current = null;
  }, []);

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

  const valor = useMemo<Voz>(
    () => ({ estado, disponible, entrar, salir, silenciar, silenciarParaMi }),
    [estado, disponible, entrar, salir, silenciar, silenciarParaMi],
  );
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
