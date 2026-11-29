import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import { cliente } from "../ingreso/plataforma.ts";
import { crearConsulta, type VistaConsulta } from "./consulta.ts";

/** Consulta la ruta al volver a la pantalla y periódicamente mientras está visible. */
export function useConsulta<T>(ruta: string | null, intervalo: number, alFechaServidor?: (fecha: number) => void) {
  const [vista, setVista] = useState<VistaConsulta<T> & { reconexion: number }>({ datos: null, estado: "cargando", reconexion: 0 });
  const actual = useRef<ReturnType<typeof crearConsulta<T>> | null>(null);
  useFocusEffect(useCallback(() => {
    if (!ruta) return;
    const consulta = crearConsulta<T>({
      leer: (etag, signal) => cliente.consultar<T>(ruta, etag, signal, alFechaServidor),
      intervalo,
      alCambiar: (siguiente, nuevaBase) => setVista(anterior => ({
        ...siguiente,
        reconexion: anterior.reconexion + (nuevaBase ? 1 : 0),
      })),
    });
    actual.current = consulta;
    consulta.iniciar();
    const suscripcion = AppState.addEventListener("change", estado => {
      if (estado === "active") consulta.reanudar();
      else consulta.suspender();
    });
    return () => {
      consulta.detener();
      suscripcion.remove();
      actual.current = null;
    };
  }, [ruta, intervalo, alFechaServidor]));
  return {
    ...vista,
    reintentar: () => actual.current?.reintentar(),
    invalidar: (actualizar?: (datos: T) => T) => actual.current?.invalidar(actualizar),
  };
}
