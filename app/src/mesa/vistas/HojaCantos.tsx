import { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { canto } from "@eltruco/cliente/cantos.ts";
import { colores, fuentes } from "../../tema.ts";
import type { Canto, HojaCantos as Hoja } from "../hoja-cantos.ts";
import { mesaColores } from "./estilo.ts";

type Accion = { cantar: (tipo: Canto) => void; bloqueado: boolean };
const separacion = 8;
const borde = 1;
const horizontal = 8;
const vertical = 8;

function Grupo({ opciones, cantar, bloqueado }: Accion & { opciones: Canto[] }) {
  const [ancho, medirAncho] = useState(0);
  const [medidas, medir] = useState<Partial<Record<Canto, { width: number; height: number }>>>({});
  const [foco, enfocar] = useState<Canto | null>(null);
  const candidatas = opciones.length > 3 ? 2 : opciones.length;
  const anchoCelda = Math.floor((ancho - (candidatas - 1) * separacion) / candidatas);
  const enFila = opciones.every(t => medidas[t] && Math.ceil(medidas[t].width) + 2 * (horizontal + borde) <= anchoCelda);
  const alto = Math.max(52, ...opciones.map(t => Math.ceil(medidas[t]?.height ?? 0) + 2 * (vertical + borde)));

  return (
    <View style={estilos.fila} onLayout={e => medirAncho(e.nativeEvent.layout.width)}>
      {/* Medir con la misma fuente y el ancho máximo de una etiqueta apilada también da el alto multilínea. */}
      <View style={estilos.medicion} pointerEvents="none" aria-hidden accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants">
        {opciones.map(t => (
          <Text key={t} style={estilos.textoJugada} onLayout={e => {
            const { width, height } = e.nativeEvent.layout;
            medir(m => m[t]?.width === width && m[t]?.height === height ? m : { ...m, [t]: { width, height } });
          }}>{canto[t]}</Text>
        ))}
      </View>
      {opciones.map(tipo => (
        <Pressable key={tipo} accessibilityRole="button" disabled={bloqueado} onPress={() => cantar(tipo)}
          onFocus={() => enfocar(tipo)} onBlur={() => enfocar(null)}
          style={({ pressed }) => [estilos.boton, { width: enFila ? anchoCelda : "100%", minHeight: alto },
            foco === tipo && estilos.foco, pressed && estilos.apretado, bloqueado && estilos.bloqueado]}>
          <Text style={estilos.textoJugada}>{canto[tipo]}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function HojaCantos({ hoja, ...accion }: Accion & { hoja: Hoja }) {
  return (
    <View style={estilos.hoja}>
      <View style={estilos.cabecera}>
        <Text role="heading" aria-level={2} style={estilos.encabezado}>{hoja.encabezado}</Text>
        {hoja.detalle ? <Text style={estilos.detalle}>{hoja.detalle}</Text> : null}
      </View>
      {hoja.respuestas.length > 0 ? <Grupo opciones={hoja.respuestas} {...accion} /> : null}
      {hoja.grupos.map(g => (
        <View key={g.nombre} style={estilos.grupo}>
          <Text style={estilos.nombreGrupo}>{g.nombre}</Text>
          <Grupo opciones={g.opciones} {...accion} />
        </View>
      ))}
      {hoja.notas.map(nota => <Text key={nota} style={estilos.nota}>{nota}</Text>)}
      {hoja.mazo ? (
        <View style={estilos.pie}>
          <Pressable accessibilityRole="button" disabled={accion.bloqueado} onPress={() => accion.cantar("mazo")}
            style={({ pressed }) => [estilos.boton, estilos.mazo, pressed && estilos.apretado, accion.bloqueado && estilos.bloqueado]}>
            <Text style={estilos.textoMazo}>Irme al mazo</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const estilos = StyleSheet.create({
  hoja: { gap: 8 },
  cabecera: { alignItems: "baseline", flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "space-between" },
  encabezado: { color: colores.tinta, flexShrink: 1, fontFamily: fuentes.titulo, fontSize: 20 },
  detalle: { color: mesaColores.gris, fontFamily: fuentes.texto, fontSize: 13 },
  grupo: { gap: 5 },
  nombreGrupo: {
    color: mesaColores.gris, fontFamily: fuentes.textoFuerte, fontSize: 11, letterSpacing: 0.7, textTransform: "uppercase",
  },
  fila: { flexDirection: "row", flexWrap: "wrap", gap: separacion },
  medicion: { alignItems: "flex-start", position: "absolute", left: horizontal + borde, right: horizontal + borde,
    top: 0, height: 0, overflow: "hidden", opacity: 0 },
  boton: {
    alignItems: "center", backgroundColor: "#fffdf6", borderColor: mesaColores.bordeBoton, borderRadius: 10, borderWidth: borde,
    justifyContent: "center", paddingHorizontal: horizontal, paddingVertical: vertical,
  },
  foco: { borderColor: colores.tinta },
  apretado: { opacity: 0.75 },
  bloqueado: { opacity: 0.5 },
  textoJugada: { color: colores.tinta, fontFamily: fuentes.textoFuerte, textAlign: "center", maxWidth: "100%",
    // React Native Web acepta rem y respeta así el tamaño de letra predeterminado del navegador.
    fontSize: Platform.OS === "web" ? "1.0625rem" as unknown as number : 17 },
  nota: { color: mesaColores.gris, fontFamily: fuentes.texto, fontSize: 12, lineHeight: 16, marginTop: 6 },
  pie: { borderTopColor: mesaColores.separador, borderTopWidth: 1, flexDirection: "row", marginTop: 10, paddingTop: 8 },
  mazo: { borderColor: mesaColores.bordeMazo, minHeight: 44, paddingHorizontal: 14 },
  textoMazo: { color: colores.acento, fontFamily: fuentes.textoFuerte, fontSize: 14 },
});
