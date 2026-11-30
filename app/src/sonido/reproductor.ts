// Lógica del sonido de la mesa sin depender de Expo, para probarla en Node.
// `index.ts` la une con expo-audio.
import type { Guardado } from "../ingreso/almacen.ts";
import type { Efecto } from "./efectos.ts";
import { clavesDeFrase, type FraseVoz } from "./frases.ts";

/** Un canal que suena de a un clip por vez. */
export interface PistaAudio {
  /** Arranca el clip desde el principio. Se resuelve cuando termina o se detiene. */
  reproducir(fuente: number, volumen: number): Promise<void>;
  detener(): void;
}

export interface MotorAudio {
  /** Devuelve siempre la misma pista para el mismo nombre. */
  pista(nombre: string): PistaAudio;
  /** Deja los archivos listos para sonar sin demora. */
  precargar(fuentes: readonly number[]): Promise<void>;
  /** Configura la sesión de audio del juego. Se llama antes del primer sonido y al salir de la voz. */
  modoDeJuego?(): Promise<void>;
}

export interface Recursos {
  voces: Readonly<Record<number, Readonly<Record<string, number>>>>;
  efectos: Readonly<Record<Efecto, number>>;
}

export interface OpcionesReproductor {
  recursos: Recursos;
  /** Dónde se recuerda si el sonido está encendido. */
  guardado: Guardado;
  /** En la web nada suena hasta el primer toque o tecla, como exigen los navegadores. */
  esWeb: boolean;
  escucharPrimerGesto?: (alGesto: () => void) => void;
}

export interface AudioDeMesa {
  reproducirVoz(asiento: number, frase: FraseVoz): void;
  reproducirEfecto(nombre: Efecto, opciones?: { volumen?: number }): void;
  programarReparto(salidas: readonly number[]): () => void;
  cerrar(): void;
}

export interface Reproductor {
  /** Una sola mesa tiene el audio. Cerrar una pantalla vieja no afecta a la nueva. */
  abrirMesa(): AudioDeMesa;
  reproducirVoz(asiento: number, frase: FraseVoz): void;
  reproducirEfecto(nombre: Efecto, opciones?: { volumen?: number }): void;
  precargar(asientos: readonly number[]): Promise<void>;
  activado(): boolean;
  cambiar(activo: boolean): Promise<void>;
  /** Lee la preferencia guardada. Hasta entonces, el sonido está encendido. */
  cargarPreferencia(): Promise<void>;
  suscribir(alCambiar: () => void): () => void;
  /** Multiplica el volumen de las voces y los efectos (0 a 1). Con 0 no suenan y se corta lo que sonaba. */
  fijarVolumen(factor: number): void;
  /** Durante la voz propia, LiveKit maneja la sesión de audio. Al soltarla vuelve el modo del juego. */
  cederSesion(si: boolean): void;
}

export const claveSonido = "truco.sonido";

export function crearReproductor(motor: MotorAudio, o: OpcionesReproductor): Reproductor {
  let activo = true;
  let desbloqueado = !o.esWeb;
  /** Cambia al apagar o cambiar de pantalla. Cada cola recuerda su propia generación. */
  let generacion = 0;
  let mesaActiva: symbol | null = null;
  let cancelarReparto = () => {};
  const colas = new Map<number, number[][]>();
  const sonando = new Set<number>();
  const usadas = new Set<string>();
  const oyentes = new Set<() => void>();
  let factor = 1;
  let cedida = false;
  let modoListo: Promise<void> | null = null;

  if (o.esWeb) o.escucharPrimerGesto?.(() => { desbloqueado = true; });

  const prepararModo = () => {
    if (!cedida && motor.modoDeJuego) modoListo ??= motor.modoDeJuego().catch(() => {});
  };
  const pista = (nombre: string) => {
    prepararModo();
    usadas.add(nombre);
    return motor.pista(nombre);
  };
  const puedeSonar = () => activo && desbloqueado && factor > 0;

  async function avanzar(asiento: number) {
    if (sonando.has(asiento)) return;
    const cola = colas.get(asiento);
    const siguiente = cola?.shift();
    if (!siguiente) return;
    sonando.add(asiento);
    const mia = generacion;
    try {
      for (const fuente of siguiente) {
        if (mia !== generacion) return;
        await pista("voz-" + asiento).reproducir(fuente, factor);
      }
    } finally {
      if (mia === generacion) {
        sonando.delete(asiento);
        void avanzar(asiento);
      }
    }
  }

  function callar() {
    generacion++;
    colas.clear();
    sonando.clear();
    cancelarReparto();
    cancelarReparto = () => {};
    for (const nombre of usadas) motor.pista(nombre).detener();
  }

  const reproductor: Reproductor = {
    abrirMesa() {
      callar();
      const mesa = Symbol();
      mesaActiva = mesa;
      return {
        reproducirVoz(asiento, frase) {
          if (mesaActiva === mesa) reproductor.reproducirVoz(asiento, frase);
        },
        reproducirEfecto(nombre, opciones) {
          if (mesaActiva === mesa) reproductor.reproducirEfecto(nombre, opciones);
        },
        programarReparto(salidas) {
          if (mesaActiva !== mesa || !puedeSonar()) return () => {};
          cancelarReparto();
          const alProgramar = generacion;
          const roces = salidas.map(sale => setTimeout(() => {
            if (mesaActiva === mesa && generacion === alProgramar) reproductor.reproducirEfecto("reparto");
          }, sale));
          const cancelar = () => roces.forEach(clearTimeout);
          cancelarReparto = cancelar;
          return cancelar;
        },
        cerrar() {
          if (mesaActiva !== mesa) return;
          mesaActiva = null;
          callar();
        },
      };
    },
    reproducirVoz(asiento, frase) {
      if (!puedeSonar()) return;
      const delAsiento = o.recursos.voces[asiento];
      const fuentes = clavesDeFrase(frase).map(c => delAsiento?.[c]);
      if (!fuentes.length || fuentes.some(f => f === undefined)) return;
      const cola = colas.get(asiento) ?? [];
      cola.push(fuentes as number[]);
      colas.set(asiento, cola);
      void avanzar(asiento);
    },
    reproducirEfecto(nombre, opciones) {
      const fuente = o.recursos.efectos[nombre];
      if (!puedeSonar() || fuente === undefined) return;
      void pista("efecto-" + nombre).reproducir(fuente, Math.max(0, Math.min(1, opciones?.volumen ?? 1)) * factor);
    },
    async precargar(asientos) {
      const fuentes = [
        ...Object.values(o.recursos.efectos),
        ...asientos.flatMap(a => Object.values(o.recursos.voces[a] ?? {})),
      ];
      for (const a of asientos) pista("voz-" + a);
      for (const e of Object.keys(o.recursos.efectos)) pista("efecto-" + e);
      await motor.precargar(fuentes);
    },
    activado: () => activo,
    async cambiar(valor) {
      if (valor === activo) return;
      activo = valor;
      if (!valor) callar();
      oyentes.forEach(f => f());
      await o.guardado.guardar(claveSonido, valor ? "1" : "0");
    },
    async cargarPreferencia() {
      const guardado = await o.guardado.leer(claveSonido).catch(() => null);
      const valor = guardado !== "0";
      if (valor === activo) return;
      activo = valor;
      if (!valor) callar();
      oyentes.forEach(f => f());
    },
    suscribir(alCambiar) {
      oyentes.add(alCambiar);
      return () => { oyentes.delete(alCambiar); };
    },
    fijarVolumen(valor) {
      const nuevo = Math.max(0, Math.min(1, Number.isFinite(valor) ? valor : 1));
      if (nuevo === 0 && factor > 0) callar();
      factor = nuevo;
    },
    cederSesion(si) {
      if (si === cedida) return;
      cedida = si;
      modoListo = null;
      prepararModo();
    },
  };
  return reproductor;
}
