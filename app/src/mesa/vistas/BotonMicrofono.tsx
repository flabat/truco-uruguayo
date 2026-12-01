import { Pressable, StyleSheet, Text } from "react-native";
import { useVoz } from "../../voz/ContextoVoz.tsx";
import { mesaColores } from "./estilo.ts";

/**
 * El micrófono propio mientras dura la voz, en la barra de arriba: no tapa la mano ni la hoja de cantos.
 * Alterna el silencio propio. Si la voz falló, muestra el aviso y al tocarlo se descarta.
 */
export function BotonMicrofono() {
  const { estado, silenciar, salir } = useVoz();
  if (estado.fase === "apagada") return null;
  const error = estado.fase === "error";
  const lista = estado.fase === "conectada";
  const etiqueta = error ? estado.aviso
    : estado.fase === "conectando" ? "Conectando la voz…"
      : estado.silenciado ? "Activar mi micrófono" : "Silenciar mi micrófono";
  return (
    <Pressable testID="boton-microfono" accessibilityRole={error ? "button" : "switch"} accessibilityLabel={etiqueta}
      accessibilityState={error ? undefined : { checked: !estado.silenciado, disabled: !lista }}
      disabled={!error && !lista} hitSlop={8}
      onPress={() => (error ? salir() : silenciar(!estado.silenciado))}
      style={({ pressed }) => [estilos.boton, (estado.silenciado || error) && estilos.apagado, !lista && !error && estilos.esperando,
        pressed && estilos.apretado]}>
      <Text style={estilos.icono} aria-hidden>{error ? "⚠︎" : estado.silenciado ? "🔇" : "🎙"}</Text>
    </Pressable>
  );
}

const estilos = StyleSheet.create({
  boton: {
    alignItems: "center", backgroundColor: "rgba(140, 220, 170, 0.28)", borderColor: "rgba(140, 220, 170, 0.8)", borderRadius: 18,
    borderWidth: 1, height: 36, justifyContent: "center", width: 36,
  },
  apagado: { backgroundColor: mesaColores.sombra, borderColor: "rgba(255, 255, 255, 0.35)" },
  esperando: { opacity: 0.6 },
  apretado: { opacity: 0.8 },
  icono: { color: mesaColores.crema, fontSize: 16 },
});
