# Voz propia de la mesa con LiveKit — diseño

Fecha: 2026-11-29. Issue #501. Es la etapa 6 del [plan de la app](2026-11-23-app-movil-design.md) y retoma lo que quedó abierto al cerrar #102. Convive con la [voz por Discord](../../multijugador/discord/README.md).

## Intención

Hoy, para hablar con la mesa hay que salir de El Truco y abrir Discord. En el teléfono eso implica cambiar de app en medio de la mano. Esa es la fricción que motiva el cambio.

La voz tiene que andar adentro de la mesa, en la web (`/jugar/`), en iOS y en Android, con la cuenta de El Truco y sin cuenta de Discord. Funciona si la persona toca un botón, da permiso al micrófono y habla con su mesa sin salir del juego, y si sigue escuchando cuando cambia de app para contestar un mensaje.

## Objetivos

- Entrar a la voz desde la mesa, con la sesión del juego y sin otra cuenta.
- Un solo código en `app/src` para la web, iOS y Android. `/jugar/` es la exportación web de la app ([Caddyfile](../../../infra/produccion/Caddyfile)).
- Entran solo los asientos humanos activos: no cedidos y sin salida. Vale para 1v1, 2v2 y 3v3.
- Una sala por mesa con micrófono abierto, un botón para silenciarse y una señal en el asiento de quien habla.
- Cada jugador puede silenciar a otro solo para sí.
- Toda la mesa ve quién está en la voz, aunque no haya entrado. Lo decidió el responsable.
- La voz sigue con la app en segundo plano o con la pantalla bloqueada.
- En tiempo de ejecución no se usa ningún servicio externo.
- El audio no se graba ni se guarda.

## No objetivos

- Espectadores. En esta versión no escuchan ni hablan. El permiso por asiento del token deja lista la ampliación a espectadores que escuchan, que ya se habló como opción futura.
- Video, chat de texto, grabación y transcripción.
- Retirar Discord. Queda como alternativa hasta que la voz propia se pruebe con jugadores.
- Un reporte específico de voz. Para esta versión alcanza con silenciar a otro y con salir de la voz. *(Decisión de diseño.)*
- Más de un servidor de voz, Redis o LiveKit Cloud.
- Supresión de ruido con Krisp: es cerrada y solo funciona en LiveKit Cloud.

## Anti-objetivos

Habría fracasado aunque técnicamente funcione si:

- Una falla de la voz traba o demora el juego. Las cartas, los cantos y el WebSocket de jugadas no dependen de la voz.
- La IP de un jugador llega a Google o a Twilio por los servidores STUN que LiveKit usa por defecto.
- Entrar a la mesa pide el micrófono sin que la persona haya pedido entrar a la voz.
- Existe una sala por equipo. Hablar en secreto con el compañero saltearía la regla de que las señas solo las ve la pareja ([AGENTS.md](../../../AGENTS.md)).
- Alguien habla en la voz sin que el resto de la mesa lo sepa. Si los dos compañeros entran y los rivales no se enteran, en la práctica tienen un canal privado de equipo.
- Alguien que perdió el asiento sigue escuchando la mesa.
- Quien no entra a la voz nota algún cambio en el sonido actual. Por ejemplo, que se deje de respetar el interruptor de silencio del iPhone.

## Estado actual (lo que se toca)

- **Voz por Discord.** `POST /api/mesas/:id/voz` ([mesas.ts:261](../../../api/mesas.ts)) llama a [voz-discord.ts](../../../api/voz-discord.ts) y devuelve una invitación de diez minutos. La vista de la mesa informa `vozDisponible`. En la app, [HojaVoz.tsx](../../../app/src/mesa/vistas/HojaVoz.tsx) muestra el enlace y reserva en la línea 49 el lugar de la voz propia. El visor de espectador ([Visor.tsx](../../../app/src/mesa/Visor.tsx)) usa la misma hoja con `espectador`.
- **Lugar en la mesa.** La pestaña **Voz** (🎙) de la [tira](../../../app/src/mesa/vistas/Tira.tsx) abre la hoja. Desde 1024 puntos de ancho, la hoja es un panel fijo a la derecha ([diseño de la mesa](2026-11-24-mesa-nueva-design.md)).
- **Asiento.** `leerMesa` ([mesas.ts:65](../../../api/mesas.ts)) solo devuelve la vista si el asiento es propio, no está cedido y no tiene salida. La salida y la cesión pasan en [partidas.ts:277-283](../../../api/partidas.ts). El cierre de sesión y la baja de cuenta cortan conexiones con `vivo.cerrarJugador`.
- **Sonido.** [app/src/sonido](../../../app/src/sonido/README.md) toca con `expo-audio` las voces de los cantos por asiento y los efectos. Configura `playsInSilentMode: false` y `interruptionMode: "mixWithOthers"`.
- **Permisos nativos.** En [app.json](../../../app/app.json), el plugin de `expo-audio` tiene `microphonePermission: false`, `recordAudioAndroid: false` y `enableBackgroundPlayback: false`. Android incluye `RECORD_AUDIO` en `blockedPermissions`. iOS no tiene texto de uso del micrófono.
- **Servidor.** Es un VPS de OVHcloud con dos CPU y 4 GB ([produccion.md](../../produccion.md)). Caddy termina TLS en 80 y 443, y solo esos puertos TCP están abiertos. Compose levanta `web`, `api`, `db`, `identidad` y `backup`.

## Enfoques considerados

Las licencias y la actividad se revisaron en GitHub y npm el 2026-11-29. Todo lo que se empaqueta en la app tiene que ser compatible con `AGPL-3.0-only`.

| Enfoque | Licencias | Qué implica |
| --- | --- | --- |
| **SDK social de Discord** | Cerrada | Tiene voz en lobbies, pero solo para C++, Unity y Unreal. No hay versión web ni de React Native. Levantar los límites exige la aprobación «Comms Access», que a su vez exige vincular cuentas de Discord. Descartado. |
| **WebRTC directo entre jugadores** (react-native-webrtc y TURN) | MIT, y BSD o Apache para el TURN | El servidor es el más liviano y alcanza para seis voces. El cliente es frágil, porque seis personas negocian entre sí y los teléfonos cambian de red. Sumar espectadores que escuchan obliga a rehacerlo. |
| **mediasoup dentro de la API** | ISC; activo, con el cliente 3.26.0 del 30 de octubre | Encaja con Node y podría usar el WebSocket de `vivo.ts`. Es una caja de herramientas: hay que escribir las salas, la señalización, la reconexión, la detección de quién habla y la sesión de audio de iOS. El TURN va aparte. El audio le compite CPU a los turnos. |
| **LiveKit autoalojado** *(elegido)* | Servidor Apache-2.0; clientes Apache-2.0 y MIT | El servidor se publicó el 28 de noviembre, el SDK de React Native 3.2.0 y el plugin oficial de Expo 1.2.0 el 17 de noviembre. Trae reconexión, detección de quién habla, manejo del audio de iOS, TURN integrado y permisos por asiento en el token. Suma un contenedor y requiere abrir puertos UDP. |
| **Servicios cerrados** (Agora, Daily, Stream, 100ms, Cloudflare RealtimeKit) | Cerradas o propias | Atan la voz a una cuenta externa. El motor nativo de Agora no se puede empaquetar con AGPL sin una excepción. |

El responsable eligió **LiveKit autoalojado**. Es el único producto terminado que cubre las tres plataformas con un plugin oficial de Expo, es el proyecto más activo del área y todas sus piezas tienen licencias compatibles. Además, quien corra una versión derivada de El Truco puede levantar la voz sin depender de un proveedor. También coincide con lo que anticipaba la etapa 6.

## Diseño

### 1. La sala

- Hay una sala de LiveKit por mesa, nombrada por el ID de la mesa. Nunca hay una sala por equipo.
- La identidad en la sala es el asiento (`asiento-<n>`), y el nombre visible es el mismo que muestra la mesa. Los IDs de cuenta no salen del servidor, igual que en la [vista espectadora](../../multijugador/salon-en-vivo/adr/0002-vista-espectadora.md). Si la misma persona entra desde otro dispositivo, LiveKit reemplaza la conexión anterior con esa identidad, y la voz pasa al dispositivo nuevo. *(Decisión de diseño.)*
- El token solo permite unirse a esa sala, publicar el micrófono y suscribirse. No permite publicar otras fuentes, datos ni metadatos propios.
- Los metadatos del token llevan una firma opaca de mesa, asiento y jugador, derivada del secreto de LiveKit. Así una conexión queda atada a la persona que ocupa el asiento, no solo al número del asiento, que se reutiliza cuando alguien deja la mesa antes del reparto.
- Solo la API crea salas (`auto_create: false`): un token viejo no revive una sala cerrada.
- La sala no admite más participantes que asientos tiene la mesa (2, 4 o 6). Se cierra sola cuando queda vacía unos minutos.
- Después del cierre del chico, la voz sigue disponible durante los mismos 30 minutos de sobremesa que usa Discord. Pasado ese plazo, la API rechaza tokens nuevos y cierra la sala. *(Decisión de diseño.)*

### 2. Servidor de voz

- Se suma un servicio `voz` a `compose.production.yaml`, con `livekit/livekit-server` en una versión exacta y la configuración montada en solo lectura desde `infra/produccion/`. La clave y el secreto de la API de LiveKit son un secreto más del `.env`, generado como los otros.
- **Señalización.** Caddy pasa `/voz/rtc*` del mismo dominio al puerto 7880 del servicio, incluido el WebSocket. El cliente se conecta a `wss://eltru.co/voz`. `livekit-client` conserva el prefijo de la ruta: `appendUrlPath` en `src/api/utils.ts` arma `/voz/rtc`. No se publica la API de administración (Twirp). La API del juego la usa por la red interna de Compose. Así no hacen falta DNS ni certificado nuevos.
- **Webhooks.** La configuración de LiveKit manda los webhooks a la API por la red interna de Compose, firmados con la misma clave (sección 3).
- **Medios.** Se usa UDP 7882 como puerto único y TCP 7881 como alternativa. Hay que publicarlos en el host y abrirlos en el cortafuegos de OVHcloud, sumándolos a TCP 80 y 443.
- **TURN integrado.** Se activa en UDP 3478, que además responde STUN. TURN sobre TLS queda apagado en esta versión, porque LiveKit siempre lo anuncia en el puerto 443 y ese puerto lo tiene Caddy. Se revisa si aparecen jugadores en redes que bloquean UDP y el TCP 7881. *(Decisión de diseño.)*
- **Sin servicios externos.**
  - Se fija `rtc.node_ip` con la IPv4 del VPS y `use_external_ip: false`. Así el servidor no consulta STUN externos al arrancar (`DefaultStunServers` en `livekit/mediatransportutil`, `pkg/rtcconfig/config.go`).
  - `rtc.stun_servers` apunta al propio servidor en el puerto 3478. Sin ese valor, `iceServersForParticipant` (`livekit/livekit`, `pkg/service/roommanager.go`) les manda a los clientes los STUN de Google y Twilio en el camino de reconexión solo por TLS.
  - No se usan Redis ni Krisp. La analítica de la versión abierta es nula: `analyticsService` no tiene destino.
- **Alcance de red.** En esta versión solo se usa IPv4. *(Decisión de diseño.)*
- **Recursos.** Es solo audio. Una mesa de seis envía hacia afuera unos 6 × 5 × 40 kbps, cerca de 1,2 Mbps. La CPU necesaria es marginal. Hay que fijar un límite de memoria que conviva con Keycloak y PostgreSQL en 4 GB.
- **Desarrollo local.** `compose.yaml` suma el mismo servicio con claves de desarrollo. Cada worktree usa una ranura de puertos (`scripts/trabajo.mjs`, `.env.trabajo`), así que los puertos de señalización, UDP, TCP y TURN también tienen que salir de la ranura.

### 3. API

- Hay una ruta nueva para pedir el token de la voz propia, separada de `POST /api/mesas/:id/voz`, que sigue siendo la de Discord. Devuelve la URL pública del servidor de voz, el token y su vencimiento.
- La ruta comprueba, en este orden:
  1. la sesión;
  2. el origen, con las mismas reglas que las otras rutas `POST`;
  3. el asiento activo, con `leerMesa`;
  4. que la mesa no esté cancelada;
  5. que no haya vencido la sobremesa.
- Tiene un límite de frecuencia por jugador.
- La vista de la mesa suma un indicador de voz propia disponible, como `vozDisponible`. Ese indicador depende de una variable de habilitación (`VOZ_PROPIA_HABILITADA`) y de la configuración de LiveKit.
- **El token dura poco.** LiveKit solo lo valida al entrar y les renueva el token a los participantes conectados. Por eso no alcanza con dejar que venza, y la revocación se hace de forma explícita:
  - Cuando el asiento tiene salida o se cede ([partidas.ts:277-283](../../../api/partidas.ts)), se saca a `asiento-<n>` de la sala.
  - Con la baja de cuenta o el cierre de sesión (donde hoy se llama a `vivo.cerrarJugador`), se lo saca de las salas de las mesas donde está sentado.
  - Con la mesa cancelada o la sobremesa vencida, se cierra la sala.
  - La revocación es de mejor esfuerzo: si falla, se registra y el juego sigue.
  - No alcanza con que `leerMesa` deje de dar tokens: quien salió conserva uno válido, porque LiveKit no lo invalida al sacarlo y le renueva el token mientras está conectado. Por eso cada entrada (webhook `participant_joined`), cada revisión de la mesa y cada reconciliación comparan la firma de los metadatos con el ocupante actual. Si el asiento quedó libre o es de otra persona, la conexión sale de la sala y la mesa no la marca. *(Corrección tras la revisión final de la Parte B.)*
- Si la voz está apagada, mal configurada o caída, la ruta lo explica con un estado claro. El resto de la mesa no se entera.
- **Quién está en la voz.**
  - LiveKit le avisa a la API con webhooks firmados cada vez que alguien entra o sale y cuando se cierra una sala.
  - La API marca cada asiento como en la voz o no, y llama a `alCambiar(mesa)`. Esa función ya les pide a los clientes conectados que relean su vista ([vivo.ts:144](../../../api/vivo.ts)).
  - La vista de la mesa suma ese dato por asiento para todos los que tienen asiento, estén o no en la voz. La vista pública del espectador no lo incluye en esta versión. *(Decisión de diseño.)*
  - El webhook llega por la red interna de Compose. Caddy pasa todo `/api/*` a la API, así que la ruta del webhook tiene que quedar fuera de lo que se publica o rechazar todo pedido que no traiga la firma de LiveKit (JWT con la clave de la API y el hash del cuerpo).
  - Si la API se reinicia o se pierde un webhook, la presencia se reconcilia con la lista de participantes del servicio de salas. Para un webhook perdido, el chequeo es periódico. La presencia nunca puede quedar marcada para siempre.

### 4. Cliente en la app

- Las dependencias son `livekit-client`, `@livekit/react-native`, `@livekit/react-native-webrtc` y `@livekit/react-native-expo-plugin`. La API suma `livekit-server-sdk`, salvo que quien construye prefiera firmar el JWT y hablar Twirp sin dependencia.
- Hay un módulo de voz con versión nativa y versión web, como `canvaskit.ts` y `canvaskit.web.ts`. En el teléfono registra el WebRTC nativo y la sesión de audio. En la web usa `livekit-client` directo con el WebRTC del navegador.
- Un único hook de la mesa expone:
  - el estado: apagada, conectando, conectada, reconectando o con error;
  - si el micrófono propio está silenciado;
  - quién habla, por asiento, a partir de `ActiveSpeakersChanged` y de la identidad `asiento-<n>`;
  - el silencio local de cada asiento.
- **Cuándo se conecta.** Solo cuando la persona toca el botón. Se desconecta al salir de la pantalla de la mesa, al perder el asiento o al tocar **Salir de la voz**. Si se recarga la página o se reabre la app, hay que volver a tocar el botón. *(Decisión de diseño.)*
- **Segundo plano y presencia.**
  - Hoy `MesaEnJuego` desmonta `MesaActiva`, con su WebSocket de jugadas, cuando la app o la pestaña no está visible ([MesaEnJuego.tsx:48](../../../app/src/mesa/MesaEnJuego.tsx), `useMesaVisible`). La conexión de voz tiene que vivir por encima de esa comprobación para seguir en segundo plano.
  - Estar en la voz no cuenta como presencia para el juego. Si la app queda en segundo plano durante el turno propio, valen las reglas actuales: `plazoEsperaMs` de 60 segundos y `asientosQueTraban`. Si el asiento se cede, la voz se corta como en la sección 3. Así la voz nunca demora la mesa. *(Decisión de diseño.)*
- Se piden la cancelación de eco, la supresión de ruido y el control automático de ganancia del navegador o del sistema.

### 5. Interfaz

Todos los textos van en español rioplatense.

- **Hoja y panel Voz.** Arriba, en el lugar reservado, va el botón **Hablar con la mesa** y una nota de alcance: «Te escuchan solo quienes están sentados en esta mesa. No se graba.» Abajo sigue el bloque de Discord, sin cambios.
- **En la voz.** Un control de micrófono queda a un toque durante el juego, sin abrir la hoja. No puede chocar con los gestos de las cartas ni con la hoja de cantos. La pestaña Voz muestra el estado. En la misma hoja va la lista de asientos en la voz, cada uno con «Silenciar para mí».
- **Asientos.**
  - Cada asiento que está en la voz lleva un micrófono chico, y lo ve toda la mesa aunque no haya entrado. Sale de la presencia de la API.
  - Quien está en la voz ve además, por su propia conexión, qué asiento habla (el rótulo se ilumina) y quién se silenció (micrófono tachado).
- **Invitación a entrar.** Si alguien de la mesa está en la voz y vos no, la pestaña Voz muestra un punto. *(Decisión de diseño.)*
- **Espectadores.** El visor no muestra nada nuevo.
- **Estados.**
  - Sin permiso: «Sin permiso para el micrófono. Activalo en Ajustes.»
  - Servidor caído: «La voz no está disponible. El juego sigue.»
  - Reconectando.
  - Sobremesa vencida.
  - Todos tienen etiquetas de accesibilidad.

### 6. Audio del dispositivo

- **iOS.**
  - Mientras dura la voz, LiveKit maneja la sesión de audio: `playAndRecord`, modo de chat de voz, salida por el parlante y no por el auricular, y Bluetooth permitido.
  - `app/src/sonido` no la reconfigura mientras la voz está activa y restaura su modo al salir.
  - Durante la voz el sonido sale aunque el interruptor de silencio esté activado, como en una llamada. Fuera de la voz no cambia nada.
- **Segundo plano.**
  - En iOS se usa el modo de fondo `audio`.
  - En Android, un servicio en primer plano de tipo micrófono con su notificación («En la voz de la mesa») y los permisos `RECORD_AUDIO` (se quita de `blockedPermissions`), `FOREGROUND_SERVICE` y `FOREGROUND_SERVICE_MICROPHONE`. Google Play pide declarar ese tipo de servicio.
  - En la web, una pestaña de escritorio en segundo plano sigue sonando. Si Safari en el teléfono suspende la página, se acepta.
- **Cantos y eco.** El teléfono toca los cantos, y el micrófono no los tiene que devolver a la mesa. En algunas plataformas, la cancelación de eco solo resta el audio que pasa por WebRTC y no el de `expo-audio` o un `<audio>` del navegador. Si pasa eso, los demás oyen el canto dos veces, con retraso. En la plataforma donde la cancelación de eco no resta los cantos ni los efectos, no suenan mientras la persona está en la voz. Los globos siguen mostrando cada canto. Lo decidió el responsable. Sobre cómo comprobarlo, ver los riesgos.
- **Atenuación.** Mientras alguien habla, los cantos bajan más o menos a la mitad. `reproducirVoz` hoy no recibe volumen y lo tiene que sumar. *(Decisión de diseño.)*
- **Efectos.** El naipe, el reparto, la ficha y el festejo siguen las mismas reglas que los cantos, tanto para el eco como para la atenuación. *(Decisión de diseño.)*
- **Texto de permiso en iOS.** «El Truco usa el micrófono para que hables con tu mesa cuando entrás a la voz.»

### 7. Privacidad y tiendas

- El servidor de voz reenvía el audio y no lo guarda. Las IP de los jugadores llegan solo al VPS.
- Hay que actualizar la página de [privacidad](../../../src/pages/privacidad.astro), las etiquetas de privacidad de la App Store y la sección de seguridad de datos de Google Play. Como el audio no se retiene, se espera declararlo como no recopilado. Quien publica tiene que confirmarlo en cada formulario.

### 8. Pruebas

- **Unitarias de la API.**
  - El token se rechaza:
    - sin asiento;
    - con el asiento cedido o con salida;
    - con la mesa cancelada;
    - con la sobremesa vencida.
  - Los permisos y la identidad del token son correctos.
  - El límite de frecuencia funciona.
  - La revocación llama al servicio de salas cuando el asiento tiene salida, se cede o hay baja de cuenta. Se prueba con un servicio de salas en memoria, como el Discord simulado de `scripts/verificar-voz.mjs`.
  - Un webhook sin firma válida se rechaza.
  - Entrar y salir cambia la presencia del asiento y avisa a la mesa.
  - La reconciliación corrige la presencia después de un reinicio.
- **Integración con el servidor real** en el Compose local:
  - Dos jugadores de la misma mesa, en Chromium con micrófono simulado (`--use-fake-device-for-media-stream`), reciben el audio del otro.
  - Un jugador de otra mesa no puede entrar.
  - Quien cede el asiento queda afuera.
  - Una caída de la voz no cambia las jugadas.
- **Nativas, a mano.** Con el iPhone físico y Android: segundo plano, pantalla bloqueada, interruptor de silencio dentro y fuera de la voz, Bluetooth y eco de los cantos.

### 9. Orden de entrega

Cada paso es un issue y un PR, en este orden:

1. **Servidor de voz.** Compose de desarrollo y de producción, Caddy, configuración sin servicios externos, puertos en el cortafuegos y la guía en `docs/produccion.md`.
2. **API.** Token, revocación, webhooks y presencia por asiento, e indicador de disponibilidad, detrás de `VOZ_PROPIA_HABILITADA`.
3. **Dependencias de la app.** `app/package.json`, `package-lock.json` y `app.json` (micrófono, segundo plano y plugins) van en un PR propio y chico, como pide [CONTRIBUTING.md](../../../CONTRIBUTING.md#puntos-de-conflicto).
4. **App.** Cliente, interfaz, sesión de audio, atenuación y pruebas.
5. **Producción.** Encender la voz en producción, publicar compilaciones nativas nuevas (no alcanza con una actualización por aire) y actualizar la privacidad.

Cada plataforma sale cuando está lista, y la web puede salir primero. Las compilaciones nativas viejas no tienen el módulo de voz y no muestran el botón, así que encender `VOZ_PROPIA_HABILITADA` antes de publicar en las tiendas solo afecta a la web. Si el fork de WebRTC de LiveKit no compila con la versión de React Native de la app, se reporta allá y se espera la corrección. Mantener un parche propio queda afuera. *(Decisión de diseño.)*

## Restricciones

- Todo lo que se empaqueta en la app tiene que ser compatible con `AGPL-3.0-only` (Apache-2.0, MIT, ISC o BSD). Las versiones van fijas, también la de la imagen de Docker.
- Las dependencias van en su propio PR antes de la funcionalidad.
- El VPS de 4 GB se comparte con Keycloak, PostgreSQL y la API.
- El camino de Discord sigue funcionando sin cambios.
- La voz nunca es por equipo.

## Riesgos para comprobar temprano

Conviene una prueba descartable antes del paso 4.

1. **Eco de los cantos.** Comprobar si la cancelación de eco resta los cantos y los efectos de `expo-audio` en iOS y Android, y los de `<audio>` en Chrome, Safari y Firefox. En cada plataforma donde no los resta, se aplica el silencio de la sección 6.
2. **Sesión de audio en iOS.** Comprobar que `expo-audio` y LiveKit conviven: los cantos se oyen fuerte por el parlante durante la voz, y el modo anterior vuelve al salir.
3. **Compilación nativa.** Comprobar que `@livekit/react-native-webrtc` compila con React Native 0.88 y Expo 58 en la nueva arquitectura. Ese fork va por la versión 150 de WebRTC, contra la 155 del proyecto principal.
4. **Puertos UDP.** Comprobar el mapeo de UDP de Docker y el cortafuegos de OVHcloud desde una red móvil real.

## Queda a criterio de quien construye

- Los nombres de la ruta, las variables, el servicio y los archivos de configuración.
- La duración del token, los números del límite de frecuencia, el tiempo de cierre de una sala vacía y el límite de memoria.
- Usar `livekit-server-sdk` o firmar el JWT a mano.
- El lugar exacto del control de micrófono en la mesa, dentro de las restricciones de la sección 5.
- Las herramientas de la prueba de integración.
