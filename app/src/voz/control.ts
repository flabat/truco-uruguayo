// Entrar, salir y cortar la voz, sin React, para probarlo en Node. ContextoVoz.tsx lo une con la mesa y el estado.
import { errorDeVoz, pierdeElAsiento, type EstadoVoz, type EventoVoz } from "./estado.ts";
import type { SalaVoz } from "./sala.ts";

export interface DepsControlVoz {
  pedirToken(): Promise<{ url: string; token: string }>;
  /** Abre la sala. Si `senal` se aborta antes de terminar, deja la sala y suelta el micrófono. */
  conectar(url: string, token: string, avisar: (ev: EventoVoz) => void, senal: AbortSignal): Promise<SalaVoz>;
  despachar(ev: EventoVoz): void;
  fase(): EstadoVoz["fase"];
}

export interface ControlVoz {
  entrar(): void;
  salir(): void;
  silenciar(si: boolean): void;
  silenciarParaMi(asiento: number, si: boolean): void;
  /** Cada lectura de la mesa: sin asiento, la voz se corta sola, también mientras conecta. */
  informar(mesa: { miAsiento?: number | null; cancelada?: boolean } | undefined, error: { status: number } | null): void;
  /** Al desmontar: corta sin avisar. */
  cerrar(): void;
}

const enLaVoz = (fase: EstadoVoz["fase"]) => fase === "conectando" || fase === "conectada" || fase === "reconectando";
const terminales = new Set<EventoVoz["tipo"]>(["otro-dispositivo", "sin-asiento", "error"]);

export function crearControlVoz(d: DepsControlVoz): ControlVoz {
  let sala: SalaVoz | null = null;
  let pendiente: AbortController | null = null;
  // Cada entrada o corte cambia la generación: lo que llega de una conexión vieja se descarta.
  let generacion = 0;

  function cortar(evento: EventoVoz | null) {
    generacion++;
    pendiente?.abort();
    pendiente = null;
    const anterior = sala;
    sala = null;
    void anterior?.salir();
    if (evento) d.despachar(evento);
  }

  return {
    entrar() {
      if (enLaVoz(d.fase())) return;
      const mia = ++generacion;
      const vigente = () => mia === generacion;
      const control = new AbortController();
      pendiente = control;
      d.despachar({ tipo: "entrar" });
      void (async () => {
        try {
          const { url, token } = await d.pedirToken();
          if (!vigente()) return;
          const abierta = await d.conectar(url, token, evento => {
            if (!vigente()) return;
            if (terminales.has(evento.tipo)) sala = null;
            d.despachar(evento);
          }, control.signal);
          if (!vigente()) return void abierta.salir();
          pendiente = null;
          sala = abierta;
          d.despachar({ tipo: "conectada" });
        } catch (error) {
          if (!vigente()) return;
          pendiente = null;
          d.despachar(errorDeVoz(error));
        }
      })();
    },
    salir: () => cortar({ tipo: "salir" }),
    silenciar(si) {
      void sala?.silenciar(si).catch(() => {});
      d.despachar({ tipo: "silenciar", si });
    },
    silenciarParaMi(asiento, si) {
      sala?.silenciarParaMi(asiento, si);
      d.despachar({ tipo: "silenciar-para-mi", asiento, si });
    },
    informar(mesa, error) {
      if (pierdeElAsiento(mesa, error) && enLaVoz(d.fase())) cortar({ tipo: "sin-asiento" });
    },
    cerrar: () => cortar(null),
  };
}
