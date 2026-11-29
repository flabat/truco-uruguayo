import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import { colores, fuentes } from "../tema.ts";
import { Boton, Parrafo } from "./ui.tsx";

export function Confirmacion({ visible, titulo, texto, confirmar, ocupado, error, alConfirmar, alCancelar }: {
  visible: boolean; titulo: string; texto: string; confirmar: string; ocupado: boolean; error?: string;
  alConfirmar: () => void; alCancelar: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" aria-label={titulo}
      onRequestClose={() => { if (!ocupado) alCancelar(); }}>
      <ScrollView style={estilos.velo} contentContainerStyle={estilos.centro}>
        <View accessibilityViewIsModal style={estilos.hoja}>
          <Text role="heading" aria-level={2} style={estilos.titulo}>{titulo}</Text>
          <Parrafo>{texto}</Parrafo>
          {error ? <Text role="alert" accessibilityLiveRegion="assertive" style={estilos.error}>{error}</Text> : null}
          <Boton variante="secundario" onPress={alCancelar} ocupado={ocupado}>Cancelar</Boton>
          <Boton variante="peligro" onPress={alConfirmar} ocupado={ocupado}>{confirmar}</Boton>
        </View>
      </ScrollView>
    </Modal>
  );
}

const estilos = StyleSheet.create({
  velo: { flex: 1, backgroundColor: "rgba(28, 57, 45, 0.6)" },
  centro: { flexGrow: 1, justifyContent: "center", padding: 16, alignItems: "center" },
  hoja: { backgroundColor: colores.papel, borderRadius: 16, gap: 16, maxWidth: 480, padding: 20, width: "100%" },
  error: { color: colores.acento, fontFamily: fuentes.textoFuerte, fontSize: 16 },
  titulo: { color: colores.tinta, fontFamily: fuentes.titulo, fontSize: 24 },
});
