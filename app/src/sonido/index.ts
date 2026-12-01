// Sonido de la mesa: voces por asiento y efectos, con expo-audio.
// La mesa (4d) llama a estas funciones; ver README.md en esta carpeta.
import { Asset } from "expo-asset";
import { createAudioPlayer, setAudioModeAsync } from "expo-audio";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import type { Guardado } from "../ingreso/almacen.ts";
import type { Efecto } from "./efectos.ts";
import type { FraseVoz } from "./frases.ts";
import { crearPista } from "./pista.ts";
import { crearReproductor, type MotorAudio, type PistaAudio } from "./reproductor.ts";
import { efectos, voces } from "./recursos.ts";

export type { Efecto } from "./efectos.ts";
export type { CantoVoz, FraseVoz, MotivoTantos } from "./frases.ts";

const esWeb = Platform.OS === "web";
const pistas = new Map<string, PistaAudio>();
const motor: MotorAudio = {
  // Respeta el interruptor de silencio del iPhone y no corta la música de otra app.
  modoDeJuego: () => setAudioModeAsync({ playsInSilentMode: false, interruptionMode: "mixWithOthers" }),
  pista(nombre) {
    let pista = pistas.get(nombre);
    if (!pista) pistas.set(nombre, (pista = crearPista(fuente => createAudioPlayer(fuente))));
    return pista;
  },
  async precargar(fuentes) {
    await Asset.loadAsync([...fuentes]).catch(() => {});
  },
};

const guardado: Guardado = esWeb
  ? {
      async leer(clave) { try { return globalThis.localStorage?.getItem(clave) ?? null; } catch { return null; } },
      async guardar(clave, valor) { try { globalThis.localStorage?.setItem(clave, valor); } catch { /* sin almacenamiento */ } },
      async borrar(clave) { try { globalThis.localStorage?.removeItem(clave); } catch { /* sin almacenamiento */ } },
    }
  : {
      leer: clave => SecureStore.getItemAsync(clave),
      guardar: (clave, valor) => SecureStore.setItemAsync(clave, valor),
      borrar: clave => SecureStore.deleteItemAsync(clave),
    };

function escucharPrimerGesto(alGesto: () => void) {
  const documento = globalThis.document;
  if (!documento) return alGesto();
  const una = () => {
    documento.removeEventListener("pointerdown", una, true);
    documento.removeEventListener("keydown", una, true);
    alGesto();
  };
  documento.addEventListener("pointerdown", una, true);
  documento.addEventListener("keydown", una, true);
}

const reproductor = crearReproductor(motor, { recursos: { voces, efectos }, guardado, esWeb, escucharPrimerGesto });
void reproductor.cargarPreferencia();

/**
 * Dice la frase con la voz del asiento (0 a 5). Las frases del mismo asiento se encolan;
 * las de asientos distintos pueden sonar a la vez. Una frase sin clip no suena.
 */
export function reproducirVoz(asiento: number, frase: FraseVoz): void {
  reproductor.reproducirVoz(asiento, frase);
}

/** Toca un efecto. `volumen` va de 0 a 1 (la carta de otro jugador: 0.5). */
export function reproducirEfecto(nombre: Efecto, opciones?: { volumen?: number }): void {
  reproductor.reproducirEfecto(nombre, opciones);
}

/** Llamala al entrar a la mesa con los asientos ocupados. */
export function precargarSonidos(asientos: readonly number[]): Promise<void> {
  return reproductor.precargar(asientos);
}

export const abrirAudioDeMesa = () => reproductor.abrirMesa();

export const sonidoActivado = (): boolean => reproductor.activado();
export const cambiarSonido = (activo: boolean): Promise<void> => reproductor.cambiar(activo);

/** Para el interruptor de la hoja Más. */
export function useSonidoActivado(): [boolean, (activo: boolean) => void] {
  const activo = useSyncExternalStore(reproductor.suscribir, reproductor.activado, reproductor.activado);
  return [activo, valor => void reproductor.cambiar(valor)];
}

/** La voz propia baja los cantos y los efectos (0.5 mientras otro habla) o los calla (0) donde hay eco. */
export const fijarVolumenDeMesa = (factor: number): void => reproductor.fijarVolumen(factor);

/** Con `true`, el sonido no reconfigura la sesión de audio que maneja la voz. Con `false`, vuelve el modo del juego. */
export const cederSesionDeAudio = (si: boolean): void => reproductor.cederSesion(si);
