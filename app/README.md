# App de El Truco

App Expo (SDK 58, Expo Router, TypeScript) para iOS, Android y web. Usa builds de desarrollo, no Expo Go. Diseño: [plan general](../docs/superpowers/specs/2026-11-23-app-movil-design.md) y [etapa 4](../docs/superpowers/plans/2026-11-24-etapa-4-app-expo.md).

## Estructura

- `src/app/`: rutas de Expo Router. `index.tsx` es el ingreso o el perfil; `mesa.tsx` es provisoria hasta la parte 4d.
- `src/api/cliente.ts`: rutas de ingreso y perfil sobre el cliente compartido `@eltruco/cliente` (`paquetes/cliente`), que pone `Authorization: Bearer` en HTTP y en el WebSocket `truco.v1`. Expone `pedir` y `vivo` para el salón y la mesa.
- `src/ingreso/`: PKCE, retorno `eltruco://ingreso`, canje y almacenamiento de la sesión. Lo puro se prueba en `tests/unit/app-ingreso.test.ts`; `plataforma.ts` lo une con `expo-crypto`, `expo-web-browser` y `expo-secure-store`.
- `src/tema.ts`: paleta y tipografías de la mesa nueva.

## Ingreso

- **iOS y Android:** abre `/api/auth/login?app=<desafío>` en el navegador del sistema, vuelve por `eltruco://ingreso?codigo=…`, canjea el código con `POST /api/auth/canje` y guarda la sesión en el almacenamiento seguro. Cada pedido lleva `Authorization: Bearer`.
- **Web:** se sirve en `/jugar/` del mismo origen que la API y usa la cookie `truco_sesion`. Con `npm run app:web`, el proxy local hace el ingreso PKCE de la app con retorno de bucle local y guarda la sesión en la misma cookie (ver [La web con recarga en caliente](#la-web-con-recarga-en-caliente)).
- **Ingreso de prueba:** si la API anuncia `GET /api/auth/dev` (`AUTH_DEV=1`, activo en la pila local), la pantalla de ingreso muestra **Entrar como…** con los seis jugadores del realm local. En iOS y Android pide el código con el desafío y lo canjea en `/api/auth/canje`; en la web recibe la cookie. Ver [el entorno local](../docs/entorno-local.md#ingreso-de-prueba-sin-keycloak).

## Comandos (desde la raíz)

```sh
npm run app:tipos      # TypeScript
npm run app:exportar   # exportación web en app/dist, con base /jugar
npm run app:nativo -- ios                  # cliente de desarrollo en el simulador de iOS, API de eltru.co
npm run app:nativo -- android --api local  # en el emulador de Android, API de la pila local
npm run app:web                            # web con recarga en caliente en http://localhost:8083/, API de eltru.co
npm run app:web -- --api local             # lo mismo contra la pila local
npm run app:nativo -- ios --fisico         # cliente de desarrollo en el iPhone emparejado
npm run app:instalar -- ios                # build Release en el iPhone, sin Metro (ver abajo)
npm run app:instalar -- android            # build Release firmado en el teléfono o el emulador
npm run app:subir -- ios                   # build de tienda a TestFlight, desde main (ver abajo)
```

`app:nativo` calcula la huella nativa con `@expo/fingerprint` (dependencias nativas, `app.json`, plugins). Si ya hay un build con esa huella en `~/.cache/truco/builds/<plataforma>-<huella>`, lo instala en segundos; si no, compila con `expo run:<plataforma>` (requiere Xcode o Android Studio) y lo guarda. Cambios solo de JavaScript no cambian la huella. Después arranca Metro y abre la app contra él.

- **Dispositivo:** usa el simulador de iPhone encendido o el primero disponible, y el emulador de Android en marcha o el primer AVD. Para elegir uno, `--dispositivo "iPhone 17"` (nombre o UDID) o `--dispositivo Pixel_API_36` (AVD o serie de adb). `--recompilar` compila aunque haya un build guardado.
- **API:** `--api vps` (predeterminado) usa `https://eltru.co`; `--api local` usa la pila de `docker compose up --build` en `http://localhost:8081` (o `WEB_PORT` de `.env.trabajo`). Llega a la app por `EXPO_PUBLIC_API_URL`, que Metro incrusta en el JavaScript: no cambia la huella. En Android la app traduce `localhost` a `10.0.2.2`, así un mismo Metro sirve las dos plataformas.
- **Metro:** escucha en `METRO_PORT` de `.env.trabajo` o en el 8082, porque la web local ocupa el 8081. Si ya hay un Metro en ese puerto, el comando lo reusa (con la API con la que arrancó) y solo instala y abre la app. Ese mismo Metro sirve la web en `http://localhost:8082`.

### La web con recarga en caliente

`app:web` arranca `expo start --web` en un puerto interno y un proxy en `APP_WEB_PORT` de `.env.trabajo` o en el 8083. El proxy sirve la app y manda `/api` y el WebSocket `truco.v1` a la API elegida desde el mismo origen, así la cookie `truco_sesion` funciona como en eltru.co. Un cambio en `app/src/` se ve en el navegador en segundos, sin reconstruir nada.

- **API:** `--api vps` (predeterminado) usa `https://eltru.co`; `--api local`, la pila de `docker compose up --build` en `WEB_PORT` (8081). El proxy pone en cada pedido el `Host` y el `Origin` de la API, devuelve al proxy las redirecciones de la API y saca `Secure` y `Domain` de sus cookies.
- **Raíz:** en desarrollo Expo Router no aplica la base `/jugar`, así que la app vive en `http://localhost:8083/`. Los enlaces a `/jugar/…` (invitaciones, retorno del ingreso, CanvasKit, cartas) se redirigen a la misma ruta sin la base.
- **Ingreso:** Keycloak solo vuelve a `/api/auth/callback` de la API, así que la cookie de eltru.co nunca llegaría a localhost. El proxy usa el flujo PKCE de la app con retorno de bucle local ([RFC 8252](https://www.rfc-editor.org/rfc/rfc8252#section-7.3)): manda el navegador a `/api/auth/login?app=<desafío>&retorno=http://localhost:8083/api/auth/retorno-local`, la API devuelve ahí el código de un solo uso, el proxy lo canjea con su verificador y guarda la sesión como cookie de localhost. La API solo acepta ese retorno con un desafío PKCE y en `localhost` o `127.0.0.1`. Con la pila local también funciona **Entrar como…**.

La web exportada se prueba con la pila: `docker compose up --build` y `http://localhost:8081/jugar/`.

## Enlaces que abren la app

Con la app instalada, estos enlaces de `https://eltru.co` abren su pantalla en la app; sin la app siguen abriendo la web. El mapeo está en `rutaDelSistema` (`src/ingreso/retorno.ts`), que usa `+native-intent.tsx`, y se prueba en `tests/unit/app-enlaces-universales.test.ts`.

| Enlace | Pantalla |
| --- | --- |
| `/jugar/?invitacion=<token>`, `/app/?invitacion=…`, `/app/invitacion/<token>` | `/invitacion/<token>` |
| `/jugar/?mesa=<id>`, `/volver/?mesa=<id>`, `/app/sala/<id>` | `/sala/<id>` |
| `/jugar/?mirar=<id>`, `/app/?mirar=…`, `/app/mirar/<id>` | `/mirar/<id>` |

Las rutas profundas valen también bajo `/jugar/` para cuando la exportación web se mude ahí. `/aprender/`, `/reglas/`, `/api/`, `/realms/` y el resto del sitio no abren la app. En iOS, `/jugar/` y `/volver/` sin parámetros tampoco; los filtros de Android no distinguen la consulta, así que en Android esos enlaces abren el salón. Un enlace del dominio con datos inválidos abre el inicio. Safari y Chrome no entregan a la app la navegación dentro del mismo sitio: el enlace tiene que llegar desde otra app (WhatsApp, correo, notas).

- **iOS:** `ios.associatedDomains` (`applinks:eltru.co`) en `app.json`, y `/.well-known/apple-app-site-association`.
- **Android:** `android.intentFilters` con `autoVerify` para `/jugar`, `/volver` y `/app`, y `/.well-known/assetlinks.json`.

### Cargar los datos de las cuentas

La imagen web genera los dos archivos al construirse con `scripts/enlaces-app.mjs`, a partir de dos variables del archivo de entorno del servidor (`infra/produccion/env.ejemplo`). Sin una variable no existe el archivo de esa plataforma: el servidor responde 404 y los enlaces abren la web. `npm run check:production` avisa mientras falten.

1. **`APPLE_TEAM_ID`:** el Team ID de 10 caracteres de la cuenta de Apple Developer (developer.apple.com → Membership details). Es el mismo que usa Sign in with Apple. El identificador `co.eltru.app` tiene que tener la capacidad Associated Domains; la firma automática de Xcode la activa a partir de `ios.associatedDomains`.
2. **`ANDROID_CERT_SHA256`:** las huellas SHA-256 de los certificados que firman la app, separadas por comas, con o sin `:`. La de Play sale de Play Console → Prueba y lanzamiento → Integridad de la app → Firma de apps (certificado de la clave de firma de apps). Si se distribuyen APK firmados con la clave de subida (`npm run app:instalar -- android` la muestra al terminar), agregá esa huella. Para probar un build de desarrollo, la de la clave de depuración:

   ```sh
   keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android | grep SHA256
   ```

3. Reconstruí la imagen web: `docker compose -f compose.production.yaml up -d --build web`.
4. Comprobá que el servidor los entrega directo y como JSON:

   ```sh
   curl -sSI https://eltru.co/.well-known/apple-app-site-association
   curl -sS https://eltru.co/.well-known/assetlinks.json
   ```

   Apple los lee a través de su CDN, que puede tardar en actualizarse: `curl -sS https://app-site-association.cdn-apple.com/a/v1/eltru.co`. Google: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://eltru.co&relation=delegate_permission/common.handle_all_urls`.

`CHECK_STACK=1 npm run check` construye la imagen con datos inventados y comprueba los dos archivos en nginx y en Caddy (`scripts/verificar-enlaces-app.mjs`).

### Probarlos en el simulador y el emulador

El esquema `eltruco://` no depende de las cuentas:

```sh
xcrun simctl openurl booted "eltruco://invitacion/abc"
```

```sh
adb shell am start -a android.intent.action.VIEW -d "eltruco://mirar/<id>"
```

En Android, un enlace `https://` dirigido al paquete prueba el filtro y el mapeo aunque el dominio no esté verificado:

```sh
adb shell am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "https://eltru.co/jugar/?invitacion=abc" co.eltru.app
```

Con los datos cargados, sin nombrar el paquete (lo resuelve el sistema) y revisando la verificación:

```sh
adb shell am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "https://eltru.co/volver/?mesa=<id>"
```

```sh
adb shell pm verify-app-links --re-verify co.eltru.app
```

```sh
adb shell pm get-app-links co.eltru.app
```

`get-app-links` tiene que mostrar `eltru.co: verified`. En iOS, con el Team ID cargado y la app firmada por ese equipo:

```sh
xcrun simctl openurl booted "https://eltru.co/jugar/?invitacion=abc"
```

Para no esperar la CDN de Apple durante el desarrollo, se puede usar temporalmente `applinks:eltru.co?mode=developer` en un build de desarrollo, con Ajustes → Desarrollador → Associated Domains Development activado en el dispositivo.

## Release en un dispositivo

`npm run app:instalar -- ios|android` compila la app en Release, con el JavaScript adentro y la API de `https://eltru.co`, la firma y la instala en un dispositivo. No usa Metro: es la app como la recibe un tester. Tarda varios minutos, porque regenera `app/ios` o `app/android` con `expo prebuild --clean` para que el build tome `app.json` y el número de build de `app.config.ts`.

```sh
npm run app:instalar -- ios                          # el iPhone emparejado
npm run app:instalar -- android                      # el teléfono conectado por adb o el emulador en marcha
npm run app:instalar -- android --dispositivo R5CT   # una serie de adb o el nombre de un AVD
```

- **iOS:** compila y abre la app con `expo run:ios --configuration Release` en el iPhone emparejado, firmada con el certificado Apple Development. Si el iPhone está bloqueado, la app queda instalada y el comando avisa que hay que abrirla a mano. El build reemplaza al cliente de desarrollo; para volver a él, `npm run app:nativo -- ios --fisico`.
- **Android:** compila con Gradle solo para la arquitectura del dispositivo, comprueba con apksigner que el APK quedó firmado con la clave de subida, lo guarda en `~/.cache/truco/release/el-truco-<versión>-<build>.apk` y lo instala con adb. Si el teléfono tiene el cliente de desarrollo, firmado con la clave de depuración, o un build más nuevo, adb no instala encima: `--reemplazar` lo desinstala antes, y se pierde la sesión guardada en el teléfono.
- **Número de build:** la cantidad de commits de la rama. Una rama atrasada respecto del build instalado necesita `--reemplazar` en Android.

### iPhone físico

`app:nativo -- ios --fisico` y `app:instalar -- ios` necesitan lo mismo:

1. El iPhone emparejado con la Mac: conectalo por cable, aceptá «Confiar en esta computadora» y, si no aparece en `xcrun devicectl list devices`, `xcrun devicectl manage pair --device <udid>`. Después de emparejarlo también funciona por la red local.
2. El modo desarrollador activado en el iPhone (Ajustes › Privacidad y seguridad › Modo desarrollador).
3. Un certificado Apple Development válido del equipo `3RG2P6A4P4` en el llavero: `security find-identity -p codesigning -v` lo tiene que listar. Si aparece como inválido, falta el certificado intermedio Apple WWDR G3 en el llavero de inicio de sesión.
4. La primera firma pide permiso al llavero para `codesign` («Permitir siempre»). Expo avisa en la terminal si el iPhone está bloqueado.

Si el build falla en Skia después de un `npm ci`, `pod install` en `app/ios` vuelve a copiar sus bibliotecas; `app:instalar` lo hace siempre, porque regenera `app/ios`.

### Firma

| Plataforma | Qué firma | Dónde está |
| --- | --- | --- |
| iOS | Certificado Apple Development del equipo `3RG2P6A4P4` | Llavero de inicio de sesión de la Mac. Xcode lo crea y lo renueva |
| Android | Clave de subida `subida` (RSA de 4096 bits, válida 27 años) | `~/.config/truco/android/subida.jks` y su contraseña en `subida.properties`, los dos con permisos 600 |

`app:instalar -- android` crea la clave de subida la primera vez con keytool y una contraseña al azar. **Guardá una copia de `~/.config/truco/android/`** fuera de la Mac, por ejemplo en el gestor de contraseñas: sin ella no se puede instalar un APK nuevo encima del anterior sin desinstalarlo. Cuando la app esté en Google Play, Play App Signing firma lo que se publica y esta clave queda como clave de subida; si se pierde, Play permite reemplazarla. Si existe uno de los dos archivos y falta el otro, el comando se detiene en vez de crear otra clave. `TRUCO_CONFIG` cambia la carpeta `~/.config/truco`.

La firma llega a Gradle por las propiedades `android.injected.signing.*`, las mismas que usa Android Studio, pasadas por el entorno: la contraseña no queda en la lista de procesos ni en `app/android`, que `prebuild --clean` regenera. Al terminar, el comando muestra la huella SHA-256 de la clave. Si se reparten APK firmados con ella, agregala a `ANDROID_CERT_SHA256` (ver [Cargar los datos de las cuentas](#cargar-los-datos-de-las-cuentas)).

## Subir a las tiendas

`npm run app:subir -- ios|android` compila el build de tienda sin EAS ni cuenta de Expo (#394). Como `app:instalar`, regenera la carpeta nativa con `expo prebuild --clean` y apunta a `https://eltru.co`.

```sh
npm run app:subir -- ios               # archiva, firma y sube a App Store Connect; después aparece en TestFlight
npm run app:subir -- android           # .aab firmado para cargar en Play Console
npm run app:subir -- ios --prueba      # .ipa firmado para la tienda, sin subirlo, desde cualquier commit
```

- **Desde main:** sin `--prueba`, el comando exige un checkout sin cambios en un commit de `origin/main`. App Store Connect y Play rechazan un número de build repetido, y el número es la cantidad de commits: solo los de main no se repiten.
- **iOS:** `xcodebuild archive` y `xcodebuild -exportArchive` con firma automática del equipo `ios.appleTeamId` de `app.json` y `-allowProvisioningUpdates`. Se autentica con la clave de la API de App Store Connect de `~/.config/truco/apple/` (o, si no está, con la cuenta de Xcode), y la primera vez Xcode crea el certificado Apple Distribution (administrado en la nube) y el perfil de App Store. El archivo y el `.ipa` quedan en `~/.cache/truco/release/ios/<versión>-<build>/`. Con `--prueba`, además, el comando revisa que el perfil del `.ipa` sea de App Store: del equipo, sin dispositivos, sin depurador y con el dominio asociado.
- **Android:** `gradlew app:bundleRelease` firmado con la clave de subida de `app:instalar`. keytool confirma la firma del `.aab`, que queda en `~/.cache/truco/release/el-truco-<versión>-<build>.aab`. Se carga a mano en Play Console › Prueba y lanzamiento › Prueba interna (o cerrada) › Crear versión. La primera vez, Play App Signing genera la clave de firma de la app, y la de `~/.config/truco/android` queda como clave de subida.
- **Sin actualizaciones OTA:** cada cambio, aunque sea de JavaScript, es un build nuevo por la tienda. EAS Update se puede sumar más adelante.

### Antes de la primera subida de iOS

1. **App Store Connect › Apps › Nueva app:** plataforma iOS, nombre «El Truco», idioma principal Español (México), bundle ID `co.eltru.app` y un SKU cualquiera (por ejemplo, `eltruco`). Sin esa ficha, la subida falla.
2. **Clave de la API de App Store Connect.** Xcode 27 guarda la cuenta de Settings › Apple Accounts en un lugar que `xcodebuild` no lee, así que la exportación falla con «No Accounts» aunque Xcode muestre la cuenta. En App Store Connect › Usuarios y acceso › Integraciones › API de App Store Connect › Claves del equipo, generá una clave con acceso **Admin**: hace falta para que Xcode cree el certificado de distribución administrado en la nube. Bajá el `.p8`, que se puede bajar una sola vez, y dejalo como `~/.config/truco/apple/AuthKey_<KEY_ID>.p8` (permisos 600). Al lado, en `app-store-connect.properties`, poné:

   ```sh
   KEY_ID=<Key ID de 10 caracteres>
   ISSUER_ID=<Issuer ID, el UUID que aparece arriba de la lista de claves>
   ```

   `app:subir` pasa la clave a `xcodebuild` con `-authenticationKeyPath`, `-authenticationKeyID` y `-authenticationKeyIssuerID`. Sin ese archivo, prueba con la cuenta de Xcode. Guardá una copia de `~/.config/truco/apple/`, igual que la de Android.
3. **TestFlight › Pruebas internas:** un grupo con los testers del equipo. Los builds internos no pasan por revisión; los externos, por una revisión corta de Apple.

## Versión, íconos y pantalla de inicio

- **Versión:** la visible (`version`) está en `app.json` y se cambia a mano. El número de build (`ios.buildNumber` y `android.versionCode`) lo agrega `app.config.ts` con `git rev-list --count HEAD`, así que crece con cada commit de `main`. En un checkout sin historia completa, definí `TRUCO_BUILD=<número>`; sin git (la imagen de Docker de la web) queda en 1 y no se usa.
- **Íconos:** `npm run app:iconos` (desde la raíz) genera `assets/icono/` a partir de `public/favicon.svg` con `scripts/app-iconos.mjs` y sharp, sin servicios externos. Salen el ícono de iOS (1024×1024, opaco), el adaptativo de Android (frente, fondo y monocromático), el favicon de la web y la carta de la pantalla de inicio. Si cambia la marca, editá el SVG y volvé a generar; `tests/unit/app-builds.test.ts` comprueba tamaños y transparencia.
- **Pantalla de inicio:** `expo-splash-screen` muestra la carta sobre el papel crema y `src/app/_layout.tsx` la mantiene hasta que cargan las tipografías.
- **Permisos:** `android.blockedPermissions` saca almacenamiento, superposición, micrófono, cámara, ubicación y biometría; `expo-audio` va sin micrófono ni audio en segundo plano y `expo-secure-store` sin Face ID. En Release, Android queda con `INTERNET`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, `VIBRATE` (hápticos) y `MODIFY_AUDIO_SETTINGS` (sonido), que no piden confirmación; el build de depuración agrega los del cliente de desarrollo. Para revisar lo que pide un build: `npx expo prebuild --clean` en una copia descartable y mirá `AndroidManifest.xml` e `Info.plist`.
- Si `pod install` falla con `Unicode Normalization not appropriate for ASCII-8BIT`, exportá `LANG=en_US.UTF-8`.
