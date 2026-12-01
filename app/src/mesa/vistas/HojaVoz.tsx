import { mensajeDe } from "@eltruco/cliente/cliente.ts";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colores, fuentes } from "../../tema.ts";
import { cliente } from "../../ingreso/plataforma.ts";
import { useVoz } from "../../voz/ContextoVoz.tsx";
import { vistaDeVozPropia, type AsientoDeVoz } from "../../voz/vista.ts";
import { abrirAparte } from "../web.ts";
import { BotonDeHoja, estilosDeHoja } from "./PartesDeHoja.tsx";

/**
 * La voz de la mesa: arriba la voz propia (solo quienes tienen asiento) y debajo el enlace a Discord, con el
 * mismo alcance que `VozDiscord` de la mesa web.
 */
export function HojaVoz({ ruta, disponible, espectador, exhibicion, asientosDeVoz = [], miAsiento = null }: {
  ruta: string;
  disponible: boolean;
  espectador?: boolean;
  exhibicion?: boolean;
  asientosDeVoz?: readonly AsientoDeVoz[];
  miAsiento?: number | null;
}) {
  const [pendiente, ocupar] = useState(false);
  const [destino, guardar] = useState<{ enlace: string; vence: string }>();
  const [aviso, avisar] = useState("");
  const solicitud = useRef<AbortController | null>(null);
  useEffect(() => () => solicitud.current?.abort(), []);
  useEffect(() => {
    if (!destino) return;
    const timer = setTimeout(() => {
      guardar(undefined);
      avisar("El enlace venció. Podés pedir otro para esta mesa.");
    }, Math.max(0, Date.parse(destino.vence) - Date.now()));
    return () => clearTimeout(timer);
  }, [destino]);

  async function preparar() {
    if (solicitud.current) return;
    const controller = new AbortController();
    solicitud.current = controller;
    ocupar(true);
    avisar("Preparando el enlace…");
    try {
      guardar(await cliente.pedir<{ enlace: string; vence: string }>(ruta + "/voz", {}, controller.signal));
      avisar("Enlace listo.");
    } catch (e) {
      if (!controller.signal.aborted) avisar(mensajeDe(e));
    } finally {
      solicitud.current = null;
      if (!controller.signal.aborted) ocupar(false);
    }
  }

  return (
    <View testID="hoja-voz">
      <VozPropia asientos={asientosDeVoz} miAsiento={miAsiento} />
      {disponible ? (
        <>
          <Text style={estilos.titulo}>{espectador ? "Voz de esta mesa en Discord" : "Voz en Discord"}</Text>
          <Text style={estilosDeHoja.nota}>
            Sala abierta. Cualquier persona con acceso a la categoría Mesas puede entrar y escuchar.
            {espectador ? " Jugadores y espectadores pueden conversar." : ""}
            {exhibicion ? " Los cantos se escuchan en la mesa. Discord sirve para conversar." : ""}
          </Text>
          <View style={estilosDeHoja.botones}>
            <BotonDeHoja alPresionar={() => void preparar()} deshabilitado={pendiente}>
              {destino ? "Renovar enlace" : "Abrir voz de la mesa"}
            </BotonDeHoja>
            {destino?.enlace.startsWith("https://") ? (
              <BotonDeHoja principal alPresionar={() => abrirAparte(destino.enlace)}>Entrar a Discord ↗</BotonDeHoja>
            ) : null}
          </View>
          {aviso ? <Text role="status" style={[estilosDeHoja.nota, estilos.aviso]}>{aviso}</Text> : null}
        </>
      ) : (
        <Text style={estilosDeHoja.nota}>
          {espectador ? "La voz de esta mesa en Discord está desactivada." : "Esta mesa no tiene voz por Discord."}
        </Text>
      )}
    </View>
  );
}

/** La voz propia de la mesa: entrar, salir y silenciar para mí a cada asiento. */
function VozPropia({ asientos, miAsiento }: { asientos: readonly AsientoDeVoz[]; miAsiento: number | null }) {
  const voz = useVoz();
  const vista = vistaDeVozPropia({ disponible: voz.disponible, estado: voz.estado, asientos, miAsiento });
  if (!vista) return <View testID="lugar-voz-propia" />;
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
