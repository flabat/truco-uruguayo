import { nombreDeModo, participantesMesa, type DirectorioSalonV2 } from "@eltruco/cliente/salon.ts";
import { router, type Href } from "expo-router";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import type { Jugador } from "../api/cliente.ts";
import { EnlaceTexto, Hoja, Pano } from "../componentes/salon.tsx";
import { Aviso, Boton, Pantalla, Parrafo } from "../componentes/ui.tsx";
import { useSesion } from "../ingreso/contexto.tsx";
import { mirarMesa } from "../mesa/entrada.tsx";
import { usePrecargaDeMesa } from "../precarga/usePrecargaDeMesa.ts";
import { colores, fuentes } from "../tema.ts";
import { directorioVigente } from "./actividad.ts";
import { crearAvisoDeComunidad, discordComunidad } from "./comunidad.ts";
import { MisMesas } from "./MisMesas.tsx";
import { contar, guardadoDelDispositivo } from "./plataforma.ts";
import { useConsulta } from "./useConsulta.ts";

const avisoDeComunidad = crearAvisoDeComunidad(guardadoDelDispositivo);

/** «¿Buscás con quién jugar?», como en el salón de /jugar/. «Ahora no» lo oculta para este jugador. */
function Comunidad({ jugador }: { jugador: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let vigente = true;
    void avisoDeComunidad.visible(jugador).then(v => { if (vigente) setVisible(v); });
    return () => { vigente = false; };
  }, [jugador]);
  if (!visible) return null;
  return (
    <View aria-label="Comunidad de Discord" role="region">
      <Hoja titulo="Comunidad">
        <Parrafo suave>Sumate a la comunidad de Discord para encontrar jugadores y conversar sobre el truco.</Parrafo>
        <Boton variante="secundario" onPress={() => {
          contar("discord");
          void Linking.openURL(discordComunidad);
        }}>
          Unirme al Discord ↗
        </Boton>
        <EnlaceTexto alTocar={() => {
          setVisible(false);
          void avisoDeComunidad.ocultar(jugador);
        }}>
          Ahora no
        </EnlaceTexto>
      </Hoja>
    </View>
  );
}

export function Salon({ jugador }: { jugador: Jugador }) {
  usePrecargaDeMesa();
  const { reintentar: recargarSesion } = useSesion();
  const habilitado = jugador.salonHabilitado === true;
  // Comparar las fechas de actividad con el reloj del servidor, incluso si el teléfono está desajustado.
  const desfase = useRef(0);
  const sincronizar = useCallback((fecha: number) => { desfase.current = fecha - Date.now(); }, []);
  const { datos, estado, reintentar } = useConsulta<Pick<DirectorioSalonV2, "mesas">>(
    habilitado ? "/api/salon/mesas?vista=2" : null, 15_000, sincronizar);
  useEffect(() => {
    if (estado === "sin-sesion") recargarSesion();
  }, [estado, recargarSesion]);
  const [, actualizar] = useReducer((n: number) => n + 1, 0);
  const ajuste = desfase.current;
  const { vigentes: mesas, proximoVencimiento } = directorioVigente(datos?.mesas ?? [], Date.now() + ajuste);
  useEffect(() => {
    if (!Number.isFinite(proximoVencimiento)) return;
    const timer = setTimeout(actualizar, Math.max(0, proximoVencimiento - (Date.now() + ajuste)));
    return () => clearTimeout(timer);
  }, [proximoVencimiento, ajuste]);
  const error = estado === "error" || estado === "no-disponible";

  return (
    <Pantalla titulo="Mesas en juego" accion={<Boton onPress={() => router.push("/crear" as Href)}>Crear mesa</Boton>}>
      <View style={estilos.fila}>
        <Text style={estilos.saludo}>Hola, {jugador.nombre}</Text>
        <EnlaceTexto alTocar={() => router.push("/perfil" as Href)}>Tu perfil</EnlaceTexto>
      </View>
      <MisMesas key={jugador.id} jugadorId={jugador.id} />
      <View role="region" aria-label="Mirar en vivo">
        <Hoja titulo="Mirar en vivo">
          {habilitado ? (
            <Parrafo suave>Entrá como espectador y seguí la partida en vivo</Parrafo>
          ) : <Parrafo suave>El salón está cerrado. Podés crear una mesa privada e invitar a quien quieras.</Parrafo>}
          {habilitado && estado === "cargando" && !datos ? <Aviso>Buscando mesas…</Aviso> : null}
          {habilitado && error ? (
            <>
              <Aviso>{datos ? "Reconectando con el salón…" : "No se pudo cargar la lista de mesas."}</Aviso>
              <Boton variante="secundario" onPress={reintentar}>Reintentar</Boton>
            </>
          ) : null}
          {habilitado && estado === "listo" && mesas.length === 0 ? <Parrafo suave>Todavía no hay mesas en juego.</Parrafo> : null}
          {habilitado && mesas.length > 0 && estado !== "no-disponible" ? (
            <View role="list" aria-label="Mesas públicas" style={estilos.lista}>
              {mesas.map((mesa, i) => {
                const modo = nombreDeModo[mesa.modo];
                const participantes = participantesMesa(mesa);
                const tanteador = `Mano ${mesa.manoNumero} · ${mesa.puntos[0]} a ${mesa.puntos[1]} de ${mesa.meta}`;
                return (
                  <View role="listitem" key={mesa.id} testID={"mesa-" + mesa.id}>
                    <Pano>
                      <Text role="heading" aria-level={3} style={estilos.modo}>{modo}</Text>
                      <Text style={estilos.detalle}>{participantes}</Text>
                      <Text style={estilos.detalle}>{tanteador}</Text>
                      <View style={estilos.accion}>
                        <Boton variante="claro" etiqueta={`Mirar partida ${i + 1}, ${modo}, ${participantes}, ${tanteador}`}
                          onPress={() => mirarMesa(mesa.id)}>
                          Mirar partida
                        </Boton>
                      </View>
                    </Pano>
                  </View>
                );
              })}
            </View>
          ) : null}
        </Hoja>
      </View>
      <Comunidad jugador={jugador.id} />
    </Pantalla>
  );
}

const estilos = StyleSheet.create({
  fila: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", gap: 12 },
  saludo: { color: colores.tintaSuave, fontFamily: fuentes.texto, fontSize: 16, flexShrink: 1 },
  lista: { gap: 12 },
  modo: { color: colores.papel, fontFamily: fuentes.titulo, fontSize: 22 },
  detalle: { color: "#d8e3dc", fontFamily: fuentes.texto, fontSize: 15 },
  accion: { alignItems: "flex-start", marginTop: 4 },
});
