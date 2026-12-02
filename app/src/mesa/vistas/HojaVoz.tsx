import { Pressable, StyleSheet, Text, View } from "react-native";
import { colores, fuentes } from "../../tema.ts";
import { useVoz } from "../../voz/ContextoVoz.tsx";
import { vistaDeVozPropia, type AsientoDeVoz } from "../../voz/vista.ts";
import { BotonDeHoja, estilosDeHoja } from "./PartesDeHoja.tsx";

/** La voz de la mesa es la propia y es solo para quienes tienen asiento: quien mira no la escucha. */
export function HojaVoz({ espectador, asientosDeVoz = [], miAsiento = null }: {
  espectador?: boolean;
  asientosDeVoz?: readonly AsientoDeVoz[];
  miAsiento?: number | null;
}) {
  return (
    <View testID="hoja-voz">
      {espectador
        ? <Text style={estilosDeHoja.nota}>La voz de la mesa es solo para quienes juegan en ella.</Text>
        : <VozPropia asientos={asientosDeVoz} miAsiento={miAsiento} />}
    </View>
  );
}

/** La voz propia de la mesa: entrar, salir y silenciar para mí a cada asiento. */
function VozPropia({ asientos, miAsiento }: { asientos: readonly AsientoDeVoz[]; miAsiento: number | null }) {
  const voz = useVoz();
  const vista = vistaDeVozPropia({ disponible: voz.disponible, estado: voz.estado, asientos, miAsiento });
  if (!vista) {
    return (
      <View testID="lugar-voz-propia">
        <Text style={estilosDeHoja.nota}>La voz de esta mesa no está disponible.</Text>
      </View>
    );
  }
  return (
    <View testID="lugar-voz-propia" style={estilos.vozPropia}>
      {vista.boton ? <Text style={estilos.titulo}>Voz de la mesa</Text> : null}
      {vista.nota ? <Text style={estilosDeHoja.nota}>{vista.nota}</Text> : null}
      {vista.presentes ? <Text style={estilosDeHoja.nota}>{vista.presentes}</Text> : null}
      {vista.lista.map(a => (
        <View key={a.asiento} style={estilos.filaVoz}>
          <Text style={estilos.nombreVoz} numberOfLines={1}>{a.nombre}</Text>
          <Pressable accessibilityRole="switch" accessibilityLabel={"Silenciar para mí a " + a.nombre}
            accessibilityState={{ checked: a.silenciadoParaMi }} hitSlop={6}
            onPress={() => voz.silenciarParaMi(a.asiento, !a.silenciadoParaMi)}
            style={[estilos.interruptor, a.silenciadoParaMi && estilos.interruptorActivo]}>
            <Text style={[estilos.textoInterruptor, a.silenciadoParaMi && estilos.textoActivo]}>Silenciar para mí</Text>
          </Pressable>
        </View>
      ))}
      {vista.boton ? (
        <View style={estilosDeHoja.botones}>
          {vista.boton === "Hablar con la mesa"
            ? <BotonDeHoja principal alPresionar={voz.entrar}>Hablar con la mesa</BotonDeHoja>
            : <BotonDeHoja alPresionar={voz.salir}>Salir de la voz</BotonDeHoja>}
        </View>
      ) : null}
      {vista.aviso ? <Text role="status" style={[estilosDeHoja.nota, estilos.aviso]}>{vista.aviso}</Text> : null}
    </View>
  );
}

const estilos = StyleSheet.create({
  vozPropia: { marginBottom: 12 },
  filaVoz: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between", marginTop: 6 },
  nombreVoz: { color: colores.tinta, flexShrink: 1, fontFamily: fuentes.texto, fontSize: 14 },
  interruptor: { borderColor: colores.tinta, borderRadius: 999, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4 },
  interruptorActivo: { backgroundColor: colores.tinta },
  textoInterruptor: { color: colores.tinta, fontFamily: fuentes.texto, fontSize: 12 },
  textoActivo: { color: "#ffffff" },
  titulo: { color: colores.tinta, fontFamily: fuentes.textoFuerte, fontSize: 15, marginBottom: 4, marginTop: 4 },
  aviso: { marginTop: 6 },
});
