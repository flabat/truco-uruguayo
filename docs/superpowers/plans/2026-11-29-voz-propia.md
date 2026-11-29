# Voz propia de la mesa — plan de implementación

> **Para agentes:** sub-skill obligatoria: usá superpowers:subagent-driven-development (recomendada) o superpowers:executing-plans para implementar este plan tarea por tarea. Los pasos usan casillas (`- [ ]`) para el seguimiento.

**Objetivo:** que quienes tienen asiento hablen con su mesa adentro de El Truco, en la web, iOS y Android, sin Discord.

**Arquitectura:** LiveKit corre autoalojado como servicio `voz` de Compose, detrás de Caddy en `/voz/rtc*` y con UDP propio. La API emite tokens por asiento, recibe los webhooks de LiveKit para saber quién está en la voz y revisa las salas para sacar a quien perdió el asiento. La app usa un único módulo de voz, con versión nativa y versión web, que vive por encima de la comprobación de visibilidad de la mesa.

**Tecnología:**
- Servidor: `livekit/livekit-server` en Docker.
- API: Node sin dependencias nuevas. El JWT HS256 se firma con `node:crypto` y la API de salas se llama por Twirp con `fetch`, como `api/discord.ts`.
- App: `livekit-client`, `@livekit/react-native`, `@livekit/react-native-webrtc`, `@livekit/react-native-expo-plugin`, y un módulo local de Expo para el servicio en primer plano de Android.

**Diseño:** [docs/superpowers/specs/2026-11-29-voz-propia-design.md](../specs/2026-11-29-voz-propia-design.md). Quien ejecuta lee los dos documentos.

## Restricciones globales

- **Licencias:** todo lo que se empaqueta es compatible con `AGPL-3.0-only` (Apache-2.0, MIT, ISC o BSD).
- **Versiones:** exactas, también la de la imagen de Docker. Nunca `latest`.
- **Dependencias:** `app/package.json`, `package-lock.json` y `app.json` cambian en un PR propio y chico (Parte D).
- **Sin servicios externos en tiempo de ejecución:**
  - `rtc.node_ip` sale de `VOZ_NODE_IP` y `rtc.use_external_ip: false`.
  - `rtc.stun_servers` apunta al propio servidor en el puerto 3478.
  - Sin Redis ni Krisp.
- **Sala:**
  - Una sala por mesa, con nombre `mesa-<uuid en minúsculas>`. Nunca hay una sala por equipo.
  - La identidad es `asiento-<n>`, y el nombre visible es el de la mesa.
  - Permisos: `roomJoin`, `canPublish` solo con `canPublishSources: ["microphone"]`, `canSubscribe`, `canPublishData: false` y `canUpdateOwnMetadata: false`.
  - Máximo de participantes = asientos de la mesa (2, 4 o 6). `empty_timeout` = 300 s.
- **Sobremesa:** 30 minutos desde el evento `cierre` del chico. Después, error 410 «Terminó la sobremesa de voz de esta partida.» y la sala se cierra.
- **Puertos:**
  - Señalización 7880, solo por Caddy en `/voz/rtc*`.
  - TCP 7881, UDP 7882 (puerto único) y TURN en UDP 3478.
  - TURN sobre TLS apagado. Solo IPv4.
- **Habilitación:** `VOZ_PROPIA_HABILITADA=1` además de `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_URL_INTERNA` y `LIVEKIT_URL_PUBLICA`.
- **Espectadores:** el visor y la vista pública no cambian.
- **Presencia de juego:** estar en la voz no cuenta como presencia (`plazoEsperaMs` y `asientosQueTraban` no cambian).
- **Sonido:**
  - Mientras otro asiento habla, los cantos y los efectos suenan al 50 %.
  - En la plataforma donde la cancelación de eco no los resta, no suenan mientras la persona está en la voz.
- **Textos exactos de la interfaz:**
  - «Hablar con la mesa»
  - «Te escuchan solo quienes están sentados en esta mesa. No se graba.»
  - «Salir de la voz»
  - «Silenciar para mí»
  - «Sin permiso para el micrófono. Activalo en Ajustes.»
  - «La voz no está disponible. El juego sigue.»
  - «Reconectando la voz…»
  - «Entraste a la voz desde otro dispositivo.»
  - La notificación de Android «En la voz de la mesa».
  - El texto de permiso de iOS: «El Truco usa el micrófono para que hables con tu mesa cuando entrás a la voz.»
- **Trabajo en el repositorio:** cada Parte es un issue con su rama `codex/issue-<n>` y su worktree (`npm run trabajo -- <n>`). Las pruebas corren con `npm run check:rapido`. Antes de pedir revisión se corre `python3 infra/ci/verificar_pr.py <PR>`, según [CONTRIBUTING.md](../../../CONTRIBUTING.md).

## Puntos de revisión

1. **El mismo jugador entra desde un segundo dispositivo.** El primero sale de la voz con «Entraste a la voz desde otro dispositivo.» y no reintenta. Prueba en la tarea E1.
2. **Webhooks duplicados o fuera de orden** (un `participant_left` antes del `participant_joined`, o un `joined` repetido). La presencia queda bien y la reconciliación la corrige. Prueba en la tarea B3.
3. **LiveKit caído al pedir un token.** Responde 503 con «La voz no está disponible. El juego sigue.» y las jugadas siguen. Prueba en la tarea B2.
4. **Quien pierde el asiento estando en la voz.** La API lo saca con la próxima revisión de la mesa, y el cliente se desconecta solo cuando su vista ya no tiene asiento. Pruebas en las tareas B3 y E1.
5. **Permiso de micrófono negado o revocado a mitad de la voz.** Pasa a error con «Sin permiso para el micrófono. Activalo en Ajustes.» y el juego no cambia. Prueba en la tarea E1.

---

## Orden de las Partes

| Parte | Issue | Depende de | Se integra |
| --- | --- | --- | --- |
| A · Servidor de voz | nuevo | — | sí |
| B · API | nuevo | A, solo para su tarea de integración | sí |
| C · Prueba descartable nativa | nuevo | — | no; los resultados quedan en el issue |
| D · Dependencias de la app | nuevo | C | sí |
| E · App | nuevo | B y D | sí |
| F · Producción y tiendas | nuevo | A, B y E | sí |

**Tarea 0.** Abrir los cinco issues con la plantilla `tarea.md`, con `area:infra` (A y F), `area:api` (B) y `area:app` (C, D y E). Cada uno declara `Depende de #n` según la tabla y enlaza #501. A, B y C se pueden trabajar en paralelo.

---

## Parte A · Servidor de voz

### Tarea A1: LiveKit en Compose sin servicios externos

**Archivos:**
- Modificar: `compose.production.yaml` (servicio `voz`, su configuración en `configs.livekit.content` y las variables de `api`), `compose.yaml` (lo mismo para el entorno local), `infra/produccion/Caddyfile`, `infra/produccion/env.ejemplo`, `scripts/trabajo.mjs`, `docs/produccion.md`
- Pruebas: `tests/unit/voz-servidor.test.ts`, `tests/unit/trabajo.test.ts`

La configuración de LiveKit va en línea en Compose (`configs: livekit: content: |`). Compose interpola las variables ahí, y LiveKit no las interpola en su YAML. Hace falta Compose 2.23 o posterior; la Mac tiene la 5.8.

**Interfaces:**
- Produce: el servicio `voz` en la red de Compose, con la API de salas en `http://voz:7880`, webhooks a `http://api:3001/interno/voz-propia` y la URL pública `wss://${SITE_HOST}/voz`.
- Produce: las variables de `api` `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_URL_INTERNA` y `LIVEKIT_URL_PUBLICA`, y `VOZ_PROPIA_HABILITADA` (predeterminada `0` en los dos Compose).
- Produce: las ranuras locales `VOZ_PORT` (base 7900), `VOZ_TCP_PORT` (7910), `VOZ_UDP_PORT` (7920) y `VOZ_TURN_PORT` (3480).

- [ ] **Paso 1: Escribir las pruebas que fallan**

```ts
// tests/unit/voz-servidor.test.ts — lee los dos Compose como texto.
for (const archivo of ["compose.production.yaml", "compose.yaml"]) test(`${archivo}: LiveKit no consulta servicios externos`, () => {
  const conf = readFileSync(archivo, "utf8");
  assert.match(conf, /node_ip:\s*"?\$\{VOZ_NODE_IP/);
  assert.match(conf, /use_external_ip:\s*false/);
  assert.match(conf, /stun_servers:\s*\n\s*-\s*"?\$\{VOZ_NODE_IP[^}]*\}:\$?\{?[A-Z_]*:?-?3478/);
  assert.doesNotMatch(conf, /^\s*redis:/m);
  assert.doesNotMatch(conf, /tls_port:\s*[1-9]/);
  assert.doesNotMatch(conf, /google|twilio|krisp/i);
  assert.match(conf, /webhook:[\s\S]*http:\/\/api:3001\/interno\/voz-propia/);
});
test("producción usa los puertos fijos de la voz", () => {
  const conf = readFileSync("compose.production.yaml", "utf8");
  assert.match(conf, /udp_port:\s*7882/);
  assert.match(conf, /tcp_port:\s*7881/);
  assert.match(conf, /"7882:7882\/udp"/);
  assert.match(conf, /"3478:3478\/udp"/);
});
test("la imagen de LiveKit tiene versión exacta", () => {
  const compose = readFileSync("compose.production.yaml", "utf8");
  assert.match(compose, /image:\s*livekit\/livekit-server:v\d+\.\d+\.\d+/);
});
test("Caddy publica solo la señalización de la voz", () => {
  const caddy = readFileSync("infra/produccion/Caddyfile", "utf8");
  assert.match(caddy, /\/voz\/rtc/);
  assert.doesNotMatch(caddy, /\/voz\/twirp|\/voz\/\*/);
});
// tests/unit/trabajo.test.ts — sumar:
assert.deepEqual(
  pick(puertos(3), ["VOZ_PORT", "VOZ_TCP_PORT", "VOZ_UDP_PORT", "VOZ_TURN_PORT"]),
  { VOZ_PORT: 7903, VOZ_TCP_PORT: 7913, VOZ_UDP_PORT: 7923, VOZ_TURN_PORT: 3483 },
);
```

- [ ] **Paso 2:** `node --test tests/unit/voz-servidor.test.ts tests/unit/trabajo.test.ts`. Esperado: FALLA porque falta el servicio `voz` y faltan los puertos de voz.

- [ ] **Paso 3: Escribir la configuración**

- **Contenido de `configs.livekit`:**
  - `port: 7880`.
  - `rtc`: `node_ip: ${VOZ_NODE_IP}`, `use_external_ip: false`, `tcp_port`, `udp_port` y `stun_servers` con `${VOZ_NODE_IP}:<puerto TURN>`.
  - `turn`: `enabled: true`, `udp_port` y sin `tls_port`.
  - `room`: `empty_timeout: 300`.
  - `webhook`: `api_key` y `urls: [http://api:3001/interno/voz-propia]`.
  - `keys`: `${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}`.
- **Producción:** puertos fijos 7881, 7882 y 3478.
- **Compose local:** los puertos que anuncia el contenedor tienen que coincidir con los publicados, porque los candidatos ICE llevan el puerto interno. Por eso la configuración local usa las variables de la ranura con esos valores por defecto. `VOZ_NODE_IP` local vale `127.0.0.1` por defecto. Para el iPhone físico, se usa la IP de la Mac en la red local. Las claves locales son fijas de desarrollo.
- **Caddy:** un matcher `@voz path /voz/rtc /voz/rtc/*`, `uri strip_prefix /voz` y `reverse_proxy voz:7880`.
- **Producción:** se publican `7881/tcp`, `7882/udp` y `3478/udp`, y se fija un límite de memoria al servicio.
- **`docs/produccion.md`:**
  - abrir en el cortafuegos de OVHcloud TCP 7881, UDP 7882 y UDP 3478;
  - generar `LIVEKIT_API_SECRET` con `openssl rand -hex 32`;
  - poner la IPv4 del VPS en `VOZ_NODE_IP`;
  - cómo comprobar el servidor.

- [ ] **Paso 4:** `node --test tests/unit/voz-servidor.test.ts tests/unit/trabajo.test.ts`. Esperado: PASA.

- [ ] **Paso 5: Comprobar el servidor local**

Correr `docker compose up -d voz` y, dentro de la red, `curl -s http://voz:7880/`. Esperado: `OK`.

Revisar `docker compose logs voz`: no hay intentos de contactar `stun.l.google.com` ni `global.stun.twilio.com`, y aparece la IP de `VOZ_NODE_IP`.

`docker compose -f compose.production.yaml config` resuelve sin errores con `infra/produccion/env.ejemplo`.

- [ ] **Paso 6:** `npm run check:rapido`. Esperado: verde. Después, commit, PR y `verificar_pr.py`.

---

## Parte B · API

### Tarea B1: cliente mínimo de LiveKit

**Archivos:**
- Crear: `api/livekit.ts`
- Prueba: `tests/unit/livekit.test.ts`

**Interfaces:**
- Produce:

```ts
export interface ConfigLiveKit { clave: string; secreto: string; interna: URL; publica: string }
export function configLiveKit(env: NodeJS.ProcessEnv): ConfigLiveKit | undefined; // undefined si falta algo o VOZ_PROPIA_HABILITADA !== "1"
export interface PermisosSala { room: string; roomJoin?: true; canPublish?: boolean; canPublishSources?: string[];
  canSubscribe?: boolean; canPublishData?: boolean; canUpdateOwnMetadata?: boolean; roomCreate?: true; roomList?: true; roomAdmin?: true }
export function firmarToken(c: ConfigLiveKit, d: { identidad?: string; nombre?: string; video: Partial<PermisosSala>; segundos: number }, ahora?: number): string;
export interface Salas {
  crear(sala: string, maximo: number): Promise<void>;          // CreateRoom {name, empty_timeout: 300, max_participants}
  listar(): Promise<string[]>;                                  // ListRooms → nombres
  participantes(sala: string): Promise<string[]>;               // ListParticipants → identidades
  sacar(sala: string, identidad: string): Promise<void>;        // RemoveParticipant; un 404 cuenta como éxito
  cerrar(sala: string): Promise<void>;                          // DeleteRoom; un 404 cuenta como éxito
}
export function crearSalas(c: ConfigLiveKit, transporte?: typeof fetch): Salas;
export class FalloLiveKit extends Error {}                      // sin detalles del proveedor en el mensaje
export function verificarWebhook(c: ConfigLiveKit, autorizacion: string | undefined, cuerpo: string): EventoSala | null;
export type EventoSala = { tipo: "entro" | "salio"; sala: string; identidad: string } | { tipo: "cerrada"; sala: string };
```

- [ ] **Paso 1: Escribir las pruebas que fallan**

```ts
test("configLiveKit exige la habilitación y las cuatro variables", ...);
// env completo con VOZ_PROPIA_HABILITADA "1" → objeto; "0", vacío o sin secreto → undefined
test("el token de asiento lleva solo micrófono y vence en 600 s", () => {
  const t = firmarToken(c, { identidad: "asiento-2", nombre: "Ana", segundos: 600,
    video: { room: "mesa-abc", roomJoin: true, canPublish: true, canPublishSources: ["microphone"],
      canSubscribe: true, canPublishData: false, canUpdateOwnMetadata: false } }, 1_000);
  const [cab, carga, firma] = t.split(".");
  assert.deepEqual(json(cab), { alg: "HS256", typ: "JWT" });
  assert.deepEqual(pick(json(carga), ["iss", "sub", "name", "nbf", "exp"]), { iss: c.clave, sub: "asiento-2", name: "Ana", nbf: 1_000, exp: 1_600 });
  assert.equal(firma, hmacBase64Url(c.secreto, cab + "." + carga));
});
test("las salas llaman a Twirp con un token de administración", async () => {
  // transporte falso: registra URL, Authorization y cuerpo
  // crear → POST {interna}/twirp/livekit.RoomService/CreateRoom, cuerpo {name:"mesa-abc", empty_timeout:300, max_participants:4}
  // sacar → RemoveParticipant {room, identity}; un 404 no rechaza
});
test("un fallo del proveedor no filtra detalles", ...); // fetch que tira Error("privado") → FalloLiveKit sin "privado"
test("verificarWebhook acepta solo la firma y el hash del cuerpo", () => {
  // JWT de prueba con iss=clave y sha256=base64(sha256(cuerpo)) → evento
  // cuerpo alterado, otra clave, sin encabezado o vencido → null
  // participant_joined → entro; participant_left y participant_connection_aborted → salio; room_finished → cerrada
});
```

- [ ] **Paso 2:** `node --test tests/unit/livekit.test.ts`. Esperado: FALLA porque el módulo no existe.
- [ ] **Paso 3:** Implementar `api/livekit.ts` con `node:crypto` (HMAC SHA-256, `timingSafeEqual`) y `fetch`. Los tokens de administración duran 60 s y llevan `roomCreate`, `roomList` o `roomAdmin` con `room` según el método.
- [ ] **Paso 4:** `node --test tests/unit/livekit.test.ts`. Esperado: PASA.
- [ ] **Paso 5:** commit.

### Tarea B2: token por asiento y vista de la mesa

**Archivos:**
- Crear: `api/sobremesa.ts` (mover acá el fragmento `fin` de `api/voz-discord.ts:7` como `finDeSobremesa` y usarlo desde los dos lados)
- Crear: `api/voz-propia.ts`
- Modificar: `api/mesas.ts` (`rutaMesa` suma `|\/voz-propia`; ruta `POST`; decorar el `GET`), `paquetes/cliente/src/cliente.ts` (`Asiento.enVoz?: boolean`, `Mesa.vozPropiaDisponible?: boolean`)
- Prueba: `tests/unit/voz-propia.test.ts`

**Interfaces:**
- Consume: `Salas`, `firmarToken` y `ConfigLiveKit` de B1, y `leerMesa` (`api/mesas.ts:65`).
- Produce:

```ts
export function crearVozPropia(pool: Pool, c: ConfigLiveKit, salas: Salas, alCambiar: (mesa: string) => void): VozPropia;
export interface VozPropia {
  token(mesa: VistaMesa, jugador: string): Promise<{ url: string; token: string; vence: string }>;
  enVoz(mesa: string): ReadonlySet<number>;
  evento(e: EventoSala): void;                // B3
  revisarMesa(mesa: string): Promise<void>;   // B3
  sacarJugador(jugador: string): Promise<void>; // B3
  iniciarRevision(): () => void;              // B3; cada 30 s
}
```

- `POST /api/mesas/:id/voz-propia` responde 200 `{ url, token, vence }`. El `GET /api/mesas/:id` suma `vozPropiaDisponible` y `asientos[i].enVoz`, solo cuando hay voz propia.

- [ ] **Paso 1: Escribir las pruebas que fallan**

Mismo estilo que `scripts/verificar-voz.mjs`: base descartable y `Salas` en memoria.

```ts
test("solo un asiento activo recibe token", ...);
// sin sesión 401; otro origen 403; sin asiento, cedido o con salida 404 «No se encontró tu mesa.»
test("el token apunta a la sala de la mesa con la identidad del asiento", ...);
// salas.crear("mesa-<id>", capacidad); sub "asiento-<miAsiento>"; video.room "mesa-<id>"; url === c.publica
test("la mesa cancelada o la sobremesa vencida no dan token", ...);
// cancelada 409 «La mesa se canceló.»; cierre hace 31 min 410 «Terminó la sobremesa de voz de esta partida.»; hace 29 min 200
test("más de seis pedidos por minuto del mismo jugador esperan", ...); // 429 con Retry-After
test("si LiveKit falla, la ruta responde 503 y la mesa sigue", ...);
// salas.crear rechaza → 503 «La voz no está disponible. El juego sigue.»; GET de la mesa sigue en 200
test("sin configuración no hay ruta ni campos nuevos", ...);
// 503 «La voz de la mesa está desactivada.»; el GET no tiene vozPropiaDisponible ni enVoz
```

- [ ] **Paso 2:** `node --test tests/unit/voz-propia.test.ts`. Esperado: FALLA.
- [ ] **Paso 3:** Implementar `token`. El límite es en memoria por jugador, en una ventana de 60 s. La sobremesa usa `finDeSobremesa`. `vence` es `now + 600 s` en ISO.
- [ ] **Paso 4:** `node --test tests/unit/voz-propia.test.ts tests/unit/discord.test.ts`. Esperado: PASA. La de Discord sigue verde después de mover `fin`.
- [ ] **Paso 5:** commit.

### Tarea B3: presencia, revocación y webhook

**Archivos:**
- Modificar: `api/voz-propia.ts`, `api/server.ts`
- Prueba: `tests/unit/voz-propia.test.ts`

**Interfaces:**
- Consume: `verificarWebhook` de B1 y `alCambiar` y `cerrarJugador` de `api/server.ts`.
- Produce: la ruta `POST /interno/voz-propia` en el servidor de la API. Queda fuera de `/api/`, así que Caddy no la publica. El cuerpo tiene un máximo de 64 KiB y responde 401 sin firma válida.

**Cableado en `server.ts`:**
- `alCambiar` llama también a `voz?.revisarMesa(mesa)`. Solo consulta la base si la mesa tiene alguien en la voz.
- Donde hoy se llama a `vivo.cerrarJugador(jugador)` (auth, bajas y Apple), se llama también a `voz?.sacarJugador(jugador)`.
- `iniciarRevision()` arranca con el servidor y se detiene en `SIGTERM`.

- [ ] **Paso 1: Escribir las pruebas que fallan**

```ts
test("entrar y salir cambia la presencia y avisa a la mesa", ...);
// evento entro asiento-1 → enVoz = {1} y alCambiar("<id>") una vez; salio → {} y otro aviso
test("los webhooks repetidos o fuera de orden no rompen la presencia", ...);
// salio antes de entro → {}; entro dos veces → {1} y un solo aviso
test("la revisión saca a quien ya no tiene asiento activo", ...);
// participantes ["asiento-0","asiento-1"], asiento 1 cedido → salas.sacar("mesa-<id>","asiento-1")
test("la revisión cierra la sala de una mesa cancelada o con la sobremesa vencida", ...);
test("la reconciliación reemplaza la presencia con lo que dice LiveKit", ...);
// presencia {0,1}, LiveKit lista solo asiento-0 → {0} y aviso
test("sacarJugador saca al jugador de todas sus mesas", ...);
test("una revocación que falla se registra y no lanza", ...);
test("el webhook sin firma válida responde 401 y no cambia nada", ...);
```

- [ ] **Paso 2:** `node --test tests/unit/voz-propia.test.ts`. Esperado: FALLA.
- [ ] **Paso 3:** Implementar la presencia como un `Map<mesa, Set<asiento>>` en memoria. Se reconstruye con `salas.listar()` y `salas.participantes()` al arrancar y cada 30 s. Las salas que no se llaman `mesa-<uuid>` se ignoran y nunca se cierran.
- [ ] **Paso 4:** `node --test tests/unit/voz-propia.test.ts`. Esperado: PASA.
- [ ] **Paso 5:** commit.

### Tarea B4: integración con el servidor real

**Archivos:**
- Crear: `scripts/verificar-voz-propia.mjs` (mismo estilo que `scripts/verificar-voz.mjs`, con la pila local de la Parte A)

- [ ] **Paso 1:** Escribir el script. Con `VOZ_PROPIA_HABILITADA=1`:
  1. Dos jugadores sentados piden un token.
  2. Entran con la imagen `livekit/livekit-cli` en versión fija (`lk room join --token`).
  3. Comprobar que `enVoz` muestra los dos asientos en el `GET` de ambos.
  4. Un jugador de otra mesa recibe 404.
  5. Al ceder un asiento, LiveKit lo deja de listar en menos de 30 s.
- [ ] **Paso 2:** Correrlo. Esperado: `ok` en cada comprobación.
- [ ] **Paso 3:** `npm run check:rapido` en verde. Después, commit, PR y `verificar_pr.py`.

---

## Parte C · Prueba descartable nativa

Va en una rama propia que no se integra. Las pruebas son a mano. El resultado es una tabla en el issue de la Parte C, que alimenta a D y E.

- [ ] **C1. Compilación.**
  - Sumar las cuatro dependencias y el plugin en la rama descartable.
  - Compilar el cliente de desarrollo para iOS (`npm run app:nativo -- ios --fisico`) y para Android.
  - Si `@livekit/react-native-webrtc` no compila con React Native 0.88 y Expo 58, reportarlo en su repositorio y frenar D y E para nativo. La web sigue sola.
- [ ] **C2. Eco.**
  - Con dos dispositivos en una sala de prueba, tocar cantos y efectos en uno y escuchar en el otro.
  - Plataformas: iOS, Android y la web en Chrome, Safari y Firefox de escritorio.
  - Anotar por plataforma si se oyen.
- [ ] **C3. Sesión de audio en iOS.**
  - Durante la voz, los cantos tienen que oírse fuerte por el parlante.
  - Al salir, tiene que volver `playsInSilentMode: false` con `mixWithOthers`.
  - Anotar si `setAudioModeAsync` de `expo-audio` pisa la sesión de LiveKit.
- [ ] **C4. Segundo plano en Android.**
  - Confirmar que sin servicio en primer plano el micrófono se corta al cambiar de app (Android 14 o posterior).
  - Confirmar que un servicio de tipo `microphone` lo mantiene.
- [ ] **C5. Red móvil.** Desde un teléfono con datos móviles, contra el servidor de la Parte A en el VPS, comprobar que la voz conecta por UDP 7882 y, con UDP bloqueado, por TCP 7881.

---

## Parte D · Dependencias de la app

### Tarea D1: dependencias, permisos y módulo de Android

**Archivos:**
- Modificar: `app/package.json`, `package-lock.json`, `app/app.json`
- Crear: `app/modules/servicio-voz/` (módulo local de Expo, solo Android): `iniciar(texto: string): Promise<void>` y `detener(): Promise<void>`, con un servicio en primer plano de tipo `microphone`.
- Prueba: `tests/unit/app-builds.test.ts` (sumar)

- [ ] **Paso 1: Escribir la prueba que falla**

```ts
test("la app declara el micrófono y la voz en segundo plano", () => {
  const { expo } = JSON.parse(readFileSync("app/app.json", "utf8"));
  assert.ok(!expo.android.blockedPermissions.includes("android.permission.RECORD_AUDIO"));
  assert.ok(expo.android.permissions.includes("android.permission.FOREGROUND_SERVICE_MICROPHONE"));
  assert.deepEqual(expo.ios.infoPlist.UIBackgroundModes, ["audio"]);
  assert.equal(expo.ios.infoPlist.NSMicrophoneUsageDescription,
    "El Truco usa el micrófono para que hables con tu mesa cuando entrás a la voz.");
  assert.ok(expo.plugins.some(p => (Array.isArray(p) ? p[0] : p) === "@livekit/react-native-expo-plugin"));
});
```

- [ ] **Paso 2:** `node --test tests/unit/app-builds.test.ts`. Esperado: FALLA.
- [ ] **Paso 3:** Instalar con versión exacta las últimas publicadas que pasaron C1. Al 2026-11-29 eran `livekit-client` 2.25.0, `@livekit/react-native` 3.2.0, `@livekit/react-native-webrtc` 150.2.0 y `@livekit/react-native-expo-plugin` 1.2.0. Ajustar `app.json` y crear el módulo.
- [ ] **Paso 4:** `node --test tests/unit/app-builds.test.ts` en verde, `npm run app:tipos` y una compilación de desarrollo en iOS y Android. Esperado: compila y la mesa sigue igual.
- [ ] **Paso 5:** `npm run check:rapido`. Después, commit y PR.

---

## Parte E · App

### Tarea E1: estado de la voz y conexión

**Archivos:**
- Crear: `app/src/voz/estado.ts` (puro), `app/src/voz/sala.ts` y `app/src/voz/sala.web.ts`, `app/src/voz/ContextoVoz.tsx`, `app/src/voz/eco.ts`
- Modificar: `app/src/mesa/MesaEnJuego.tsx:48` (el proveedor envuelve el resultado de `useMesaVisible`, que queda adentro)
- Prueba: `tests/unit/app-voz-estado.test.ts`

**Interfaces:**
- Consume: `POST <ruta>/voz-propia` de B2, `Mesa.vozPropiaDisponible` y `Asiento.enVoz`, y `servicio-voz` de D1.
- Produce:

```ts
// estado.ts
export type Fase = "apagada" | "conectando" | "conectada" | "reconectando" | "error";
export interface EstadoVoz { fase: Fase; aviso: string; silenciado: boolean; hablando: number[]; silenciadosParaMi: number[]; seSilenciaron: number[] }
export type EventoVoz =
  | { tipo: "entrar" } | { tipo: "conectada" } | { tipo: "reconectando" } | { tipo: "salir" } | { tipo: "sin-asiento" }
  | { tipo: "otro-dispositivo" } | { tipo: "error"; causa: "permiso" | "servidor" | "sobremesa" | "otra"; mensaje?: string }
  | { tipo: "silenciar"; si: boolean } | { tipo: "silenciar-para-mi"; asiento: number; si: boolean }
  | { tipo: "hablando"; asientos: number[] } | { tipo: "se-silenciaron"; asientos: number[] };
export function reducirVoz(e: EstadoVoz, ev: EventoVoz): EstadoVoz;
export const vozApagada: EstadoVoz;
// sala.ts / sala.web.ts
export interface SalaVoz { silenciar(si: boolean): Promise<void>; silenciarParaMi(asiento: number, si: boolean): void; salir(): Promise<void> }
export function conectarSala(url: string, token: string, avisar: (ev: EventoVoz) => void): Promise<SalaVoz>;
// eco.ts — se completa con la tabla de C2
export function silenciaSonidosEnVoz(plataforma: "ios" | "android" | "chrome" | "safari" | "firefox" | "otra"): boolean;
// ContextoVoz.tsx
export function ProveedorVoz(p: { ruta: string; mesa: Mesa | undefined; children: ReactNode }): JSX.Element;
export function useVoz(): { estado: EstadoVoz; disponible: boolean; entrar(): void; salir(): void; silenciar(si: boolean): void; silenciarParaMi(asiento: number, si: boolean): void };
```

- **Versión nativa:** `registerGlobals()`, `AudioSession.startAudioSession()` al entrar y `stopAudioSession()` al salir, y `servicio-voz` en Android.
- **Versión web:** `livekit-client` directo.
- **Las dos:** piden `echoCancellation`, `noiseSuppression` y `autoGainControl`. La identidad `asiento-<n>` se traduce a número.

- [ ] **Paso 1: Escribir las pruebas que fallan**

```ts
test("entrar pasa por conectando y conectada", ...);
test("el permiso negado deja la voz en error con su texto", () => {
  const e = reducirVoz({ ...vozApagada, fase: "conectando" }, { tipo: "error", causa: "permiso" });
  assert.equal(e.fase, "error"); assert.equal(e.aviso, "Sin permiso para el micrófono. Activalo en Ajustes.");
});
test("una falla del servidor avisa que el juego sigue", ...); // aviso «La voz no está disponible. El juego sigue.»
test("reconectando muestra su aviso", ...);                    // «Reconectando la voz…»
test("otro dispositivo apaga la voz con su aviso y sin reintento", ...); // fase apagada, «Entraste a la voz desde otro dispositivo.»
test("perder el asiento apaga la voz", ...);                   // sin-asiento → apagada
test("silenciar para mí no toca el micrófono propio", ...);
test("solo silencian los sonidos las plataformas con eco", ...); // según la tabla de C2
```

- [ ] **Paso 2:** `node --test tests/unit/app-voz-estado.test.ts`. Esperado: FALLA.
- [ ] **Paso 3:** Implementar. `ProveedorVoz` despacha `sin-asiento` cuando la mesa llega sin `miAsiento` o con 404. Desconecta al desmontarse, cuando se sale de la pantalla de la mesa. El cliente traduce cada motivo de desconexión de LiveKit a un evento; el duplicado de identidad es `otro-dispositivo`.
- [ ] **Paso 4:** `node --test tests/unit/app-voz-estado.test.ts` y `npm run app:tipos`. Esperado: PASA.
- [ ] **Paso 5:** commit.

### Tarea E2: interfaz de la voz

**Archivos:**
- Modificar: `app/src/mesa/vistas/HojaVoz.tsx:49` (el lugar reservado), `app/src/mesa/vistas/Asientos.tsx`, `app/src/mesa/vistas/Tira.tsx`, `app/src/mesa/modelo.ts:20` (`AsientoVisible.enVoz: boolean`)
- Crear: `app/src/mesa/vistas/BotonMicrofono.tsx`
- Pruebas: `tests/unit/app-mesa-modelo.test.ts` y `tests/unit/app-mesa-hoja.test.ts` (sumar)

**Interfaces:**
- Consume: `useVoz()` de E1 y `Asiento.enVoz` de B2.

**Qué muestra:**
- **Hoja Voz:** el botón «Hablar con la mesa» y la nota de alcance. Cuando está conectada, «Salir de la voz» y la lista de asientos en la voz, cada uno con «Silenciar para mí». Debajo, el bloque de Discord sin cambios.
- **`BotonMicrofono`:** queda visible durante el juego mientras la fase no es `apagada`. Alterna el silencio propio y no se superpone con la mano ni con la hoja de cantos.
- **Asientos:** un micrófono chico si `enVoz`. Si soy parte de la voz, el rótulo se ilumina en los asientos de `hablando` y lleva un micrófono tachado en los de `seSilenciaron`.
- **Pestaña Voz:** un punto si algún otro asiento tiene `enVoz` y mi fase es `apagada`.
- **Espectador:** `Visor.tsx` no cambia.

- [ ] **Paso 1: Escribir las pruebas que fallan**

```ts
test("el modelo marca los asientos que están en la voz", ...);       // asientos[i].enVoz desde la mesa
test("la hoja ofrece hablar con la mesa solo con voz propia", ...);  // texto del botón y nota exacta; sin vozPropiaDisponible no aparece
test("la pestaña Voz avisa cuando otros hablan y yo no", ...);
test("el visor del espectador no muestra la voz propia", ...);
```

- [ ] **Paso 2:** Correr las pruebas. Esperado: FALLA.
- [ ] **Paso 3:** Implementar con las etiquetas de accesibilidad de cada control.
- [ ] **Paso 4:** Correr las pruebas y `npm run app:tipos`. Esperado: PASA.
- [ ] **Paso 5:** commit.

### Tarea E3: sonido de la mesa durante la voz

**Archivos:**
- Modificar: `app/src/sonido/reproductor.ts`, `app/src/sonido/index.ts`, `app/src/voz/ContextoVoz.tsx`
- Prueba: `tests/unit/app-mesa-sonido.test.ts` (sumar)

**Interfaces:**
- Produce, en `sonido/index.ts`:
  - `fijarVolumenDeMesa(factor: number): void`: multiplica voces y efectos y acepta de 0 a 1.
  - `cederSesionDeAudio(si: boolean): void`: con `true` no llama a `setAudioModeAsync`; con `false` restaura el modo de juego.
- Consume: `silenciaSonidosEnVoz` de E1.

- [ ] **Paso 1: Escribir las pruebas que fallan**

```ts
test("los cantos y los efectos bajan a la mitad mientras otro habla", ...); // volumen efectivo 0.5 y 1 al terminar
test("en una plataforma con eco no suenan durante la voz", ...);           // factor 0 mientras la fase no es apagada
test("al salir de la voz vuelve el modo de audio del juego", ...);          // setAudioModeAsync({ playsInSilentMode: false, interruptionMode: "mixWithOthers" })
test("quien no entra a la voz oye todo igual", ...);
```

- [ ] **Paso 2:** Correr las pruebas. Esperado: FALLA.
- [ ] **Paso 3:** Implementar. `ProveedorVoz` llama a `cederSesionDeAudio(true)` al entrar y a `fijarVolumenDeMesa` según `hablando` (sin contar el asiento propio) y `silenciaSonidosEnVoz`.
- [ ] **Paso 4:** Correr las pruebas. Esperado: PASA.
- [ ] **Paso 5:** commit.

### Tarea E4: prueba de punta a punta en la web

**Archivos:**
- Crear: `scripts/verificar-app-voz.mjs` (mismo estilo que `scripts/verificar-app-salon.mjs`)

- [ ] **Paso 1:** Escribir el script.
  - Chromium con `--use-fake-device-for-media-stream` y `--use-fake-ui-for-media-stream`.
  - Dos jugadores de una mesa 2v2 entran a la voz desde la exportación web. Cada uno recibe la pista de audio del otro, y los cuatro asientos ven el micrófono de los dos.
  - Un `addInitScript` registra los `iceServers` de cada `RTCPeerConnection`. Ninguno contiene `google` ni `twilio`.
  - Al ceder el asiento de uno, se desconecta solo y desaparece su micrófono.
  - Con el servicio `voz` detenido, «Hablar con la mesa» muestra «La voz no está disponible. El juego sigue.» y una carta se juega igual.
- [ ] **Paso 2:** Correrlo con la pila local. Esperado: `ok` en cada comprobación.
- [ ] **Paso 3:** Probar a mano en el iPhone físico y en Android: segundo plano, pantalla bloqueada, interruptor de silencio dentro y fuera de la voz, Bluetooth y eco.
- [ ] **Paso 4:** `npm run check:rapido` en verde. Después, PR y `verificar_pr.py`.

---

## Parte F · Producción y tiendas

- [ ] **F1. VPS.**
  - Cargar las claves en el `.env` del VPS y abrir los puertos en el cortafuegos de OVHcloud.
  - Fijar `VOZ_NODE_IP` y desplegar `main`.
  - Comprobar `/api/version` y que `wss://eltru.co/voz/rtc` responde. Repetir C5 contra producción.
- [ ] **F2. Web.** Poner `VOZ_PROPIA_HABILITADA=1` y recrear la API. Correr `scripts/verificar-app-voz.mjs` contra `eltru.co` con dos cuentas de prueba.
- [ ] **F3. Privacidad.**
  - Sumar la voz a `src/pages/privacidad.astro`: el audio pasa por el servidor de El Truco, no se graba y las IP no salen del VPS.
  - Actualizar las etiquetas de privacidad de la App Store y la seguridad de datos de Google Play.
  - Declarar en Google Play el servicio en primer plano de tipo micrófono.
- [ ] **F4. Tiendas.** Publicar compilaciones nativas nuevas y confirmar en un teléfono de cada tienda que aparece «Hablar con la mesa».
- [ ] **F5. Cierre.** Cerrar los issues de las Partes (#501 se cierra al integrar el diseño y este plan) y anotar en `docs/multijugador/discord/README.md` que Discord convive con la voz propia.
