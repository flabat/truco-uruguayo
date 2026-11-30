import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Rect } from "@eltruco/mesa-geometria";
import { fuentes } from "../../tema.ts";
import { enRect, mesaColores } from "./estilo.ts";

export type Pestana = "mano" | "tantos" | "voz" | "mas";

export const titulosDePestana = (tercetos: boolean): Record<Pestana, string> => ({
  mano: tercetos ? "Reparto" : "Mano",
  tantos: "Tantos",
  voz: "Voz",
  mas: "Más",
});

const iconos: Record<Pestana, string> = { mano: "📜", tantos: "🔢", voz: "🎙", mas: "⋯" };

/** Las pestañas de abajo en el teléfono. Cada una abre su hoja. */
export function Tira({ rect, tercetos, abierta, abrir, avisos }: {
  rect: Rect; tercetos: boolean; abierta: string | null; abrir: (p: Pestana) => void;
  /** Un punto en la pestaña: en Voz, otros asientos están en la voz y yo no. */
  avisos?: Partial<Record<Pestana, boolean>>;
}) {
  const titulos = titulosDePestana(tercetos);
  return (
    <View style={[enRect(rect), estilos.tira]} accessibilityRole="tablist">
      {(Object.keys(titulos) as Pestana[]).map(p => (
        <Pressable key={p} accessibilityRole="tab" accessibilityState={{ selected: abierta === p }} onPress={() => abrir(p)}
          accessibilityLabel={avisos?.[p] && p === "voz" ? titulos[p] + ", hay gente en la voz" : titulos[p]}
          style={({ pressed }) => [estilos.pestana, pressed && estilos.apretada]}>
          <View>
            <Text style={estilos.icono} aria-hidden>{iconos[p]}</Text>
            {avisos?.[p] ? <View testID={"aviso-pestana-" + p} style={estilos.punto} /> : null}
          </View>
          <Text style={estilos.texto}>{titulos[p]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const estilos = StyleSheet.create({
  tira: { alignItems: "stretch", backgroundColor: mesaColores.tira, flexDirection: "row", justifyContent: "space-around" },
  pestana: { alignItems: "center", flex: 1, gap: 2, justifyContent: "center", opacity: 0.9 },
  apretada: { backgroundColor: "rgba(255, 255, 255, 0.08)" },
  icono: { fontSize: 17, lineHeight: 21 },
  texto: { color: mesaColores.crema, fontFamily: fuentes.texto, fontSize: 11.5 },
  punto: { backgroundColor: mesaColores.brillo, borderRadius: 4, height: 8, position: "absolute", right: -5, top: 0, width: 8 },
});
