import type { MesaRetomable } from "@eltruco/cliente/salon.ts";
import { router, type Href } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Hoja, Pildora } from "../componentes/salon.tsx";
import { Aviso, Boton } from "../componentes/ui.tsx";
import { useSesion } from "../ingreso/contexto.tsx";
import { colores, fuentes } from "../tema.ts";
import { rutaDe } from "./enlaces.ts";
import { estadoDeMiMesa, limiteResumen, misMesasVisibles } from "./mis-mesas.ts";
import { useConsulta } from "./useConsulta.ts";

const modalidades = { "1v1": "Duelo", "2v2": "Parejas", "3v3": "Tercetos" };
const fechaLocal = new Intl.DateTimeFormat("es-UY", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
});

function FilaMesa({ mesa, unica, numero }: { mesa: MesaRetomable; unica: boolean; numero: number }) {
  const { id, modo, participantes, puntos, meta, teToca, ultimaActividad } = mesa;
  const compania = participantes.length ? "con " + participantes.join(", ") : "solo vos";
  const estado = estadoDeMiMesa(mesa);
  const fecha = ultimaActividad ? fechaLocal.format(new Date(ultimaActividad)) : null;
  const etiqueta = `Continuar mesa ${numero}, ${modalidades[modo]} a ${meta} tantos, ${compania}, ${estado}`
    + (teToca ? ", te toca" : "")
    + (fecha ? ", última actividad " + fecha : "");
  return (
    <View role="listitem" testID={"mi-mesa-" + id} style={estilos.fila}>
      <View style={estilos.detalles}>
        <View style={estilos.encabezado}>
          <Text role="heading" aria-level={3} style={estilos.titulo}>{modalidades[modo]} · A {meta} tantos</Text>
          {teToca ? <Pildora clara>Te toca</Pildora> : null}
        </View>
        <Text style={estilos.texto}>{participantes.length ? participantes.join(" · ") : "Solo vos"}</Text>
        <Text style={estilos.texto}>
          {estado}
          {puntos ? ` · Tu equipo ${puntos[0]} · Rivales ${puntos[1]}` : ""}
        </Text>
        {fecha ? <Text style={estilos.fecha}>Última actividad · {fecha}</Text> : null}
      </View>
      <Boton
        variante="secundario"
        etiqueta={unica ? undefined : etiqueta}
        onPress={() => router.push(rutaDe({ tipo: "mesa", id }) as Href)}
      >
        {unica ? "Volver a mi mesa" : "Continuar"}
      </Boton>
    </View>
  );
}

export function MisMesas({ jugadorId }: { jugadorId: string }) {
  const { reintentar: recargarSesion } = useSesion();
  const { datos, estado, reintentar } = useConsulta<{ jugadorId: string; mesas: MesaRetomable[] }>("/api/mis-mesas", 15_000);
  const [expandidas, setExpandidas] = useState(false);
  const cambioDeSesion = estado === "sin-sesion" || (datos !== null && datos.jugadorId !== jugadorId);
  useEffect(() => {
    if (cambioDeSesion) recargarSesion();
  }, [cambioDeSesion, recargarSesion]);

  if (cambioDeSesion) return null;
  const mesas = datos?.mesas ?? [];
  const error = estado === "error" || estado === "no-disponible";
  if (!mesas.length && !error) return estado === "cargando" ? <Aviso>Buscando tus mesas…</Aviso> : null;
  const visibles = misMesasVisibles(mesas, expandidas);
  const unica = mesas.length === 1;
  return (
    <View role="region" aria-label="Mis mesas">
      <Hoja titulo="Mis mesas">
        {error ? (
          <>
            <Aviso>{datos ? "No se pudieron actualizar tus mesas." : "No se pudieron cargar tus mesas."}</Aviso>
            <Boton variante="secundario" onPress={reintentar}>Reintentar mis mesas</Boton>
          </>
        ) : null}
        {mesas.length > limiteResumen ? (
          <Boton variante="secundario" expandido={expandidas} onPress={() => setExpandidas(anterior => !anterior)}>
            {expandidas ? "Volver al resumen" : `Ver mis ${mesas.length} mesas`}
          </Boton>
        ) : null}
        {visibles.length > 0 ? (
          <View role="list" style={estilos.lista}>
            {visibles.map((mesa, i) => <FilaMesa key={mesa.id} mesa={mesa} unica={unica} numero={i + 1} />)}
          </View>
        ) : null}
      </Hoja>
    </View>
  );
}

const estilos = StyleSheet.create({
  lista: { gap: 12 },
  fila: {
    alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 8,
    borderTopColor: colores.borde, borderTopWidth: StyleSheet.hairlineWidth,
  },
  detalles: { flexBasis: 180, flexGrow: 1, flexShrink: 1, gap: 2 },
  encabezado: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 6 },
  titulo: { color: colores.tinta, fontFamily: fuentes.textoFuerte, fontSize: 18 },
  texto: { color: colores.tinta, fontFamily: fuentes.texto, fontSize: 16 },
  fecha: { color: colores.tintaSuave, fontFamily: fuentes.texto, fontSize: 14 },
});
