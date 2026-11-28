import { useIsFocused } from "expo-router";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

function suscribir(avisar: () => void) {
  const suscripcion = AppState.addEventListener("change", avisar);
  return () => suscripcion.remove();
}

function enPrimerPlano() {
  return AppState.currentState == null || AppState.currentState === "active";
}

/** Una mesa fuera de foco no conserva la cola, las animaciones ni sus reproductores. */
export function useMesaVisible() {
  const enFoco = useIsFocused();
  const activa = useSyncExternalStore(suscribir, enPrimerPlano, () => true);
  return enFoco && activa;
}
