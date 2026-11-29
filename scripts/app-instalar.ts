// `npm run app:instalar -- ios|android`: compila la app en Release contra https://eltru.co, la firma y la instala
// en un dispositivo, sin Metro. Regenera la carpeta nativa con `expo prebuild --clean` para que el build tome
// app.json y el número de build de app.config.ts (la cantidad de commits). iOS compila y abre con
// `expo run:ios --configuration Release` en el iPhone emparejado. Android compila con Gradle, firma con la clave de
// subida de ~/.config/truco/android (la crea la primera vez), comprueba la firma e instala con adb.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AppInstalada, appDeDevicectl, arquitectura, entornoDeFirma, hayQueDesinstalar, huellaDeApksigner, leerArgumentos, nombreDelApk,
  type OpcionesInstalar, ultimaVersion, USO,
} from "./app-instalar-opciones.ts";
import { adb, correr, type Destino, emulador, iphoneFisico, salida, sdkAndroid } from "./app-dispositivos.ts";
import {
  cache, comprobarBuildIos, type DatosApp, datosApp, dirApp, entornoRelease, firmaAndroid, regenerar, URL_VPS,
} from "./app-release.ts";

const inicio = performance.now();
const decir = (texto: string) => console.log(`[app:instalar ${((performance.now() - inicio) / 1000).toFixed(1)} s] ${texto}`);

interface Resultado { destino: Destino; abierta: boolean }

// --- iOS ---

function appEnIphone(destino: Destino, bundle: string): AppInstalada | undefined {
  const dir = mkdtempSync(join(tmpdir(), "truco-devicectl-"));
  try {
    const archivo = join(dir, "apps.json");
    salida("xcrun", ["devicectl", "device", "info", "apps", "--device", destino.id, "--bundle-id", bundle, "--json-output", archivo]);
    return appDeDevicectl(JSON.parse(readFileSync(archivo, "utf8")), bundle);
  } catch {
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function instalarIos(opciones: OpcionesInstalar, app: DatosApp): Promise<Resultado> {
  const destino = iphoneFisico(opciones.dispositivo);
  decir(`Destino: ${destino.nombre} (${destino.id})`);
  const env = entornoRelease();
  await regenerar("ios", env, decir);
  comprobarBuildIos(app);
  const antes = appEnIphone(destino, app.bundle);
  try {
    // Con el UDID del iPhone, Expo compila firmado con el certificado Apple Development, instala y abre la app.
    await correr("npx", ["expo", "run:ios", "--configuration", "Release", "--device", destino.id, "--no-bundler"], { cwd: dirApp, env });
    return { destino, abierta: true };
  } catch (e) {
    // Expo falla también cuando instaló bien pero no pudo abrir la app, casi siempre porque el iPhone está bloqueado.
    const despues = appEnIphone(destino, app.bundle);
    if (despues?.version !== String(app.build) || !despues.ubicacion || despues.ubicacion === antes?.ubicacion) throw e;
    try {
      salida("xcrun", ["devicectl", "device", "process", "launch", "--device", destino.id, "--terminate-existing", app.bundle]);
      return { destino, abierta: true };
    } catch {
      decir("La app quedó instalada, pero no la pude abrir: desbloqueá el iPhone y abrila a mano.");
      return { destino, abierta: false };
    }
  }
}

// --- Android ---

function apksigner(): string {
  const dir = join(sdkAndroid, "build-tools");
  const version = existsSync(dir) ? ultimaVersion(readdirSync(dir)) : undefined;
  if (!version) throw new Error(`No encontré build-tools en ${dir}. Instalalas con el SDK Manager de Android Studio.`);
  return join(dir, version, "apksigner");
}

function instalarApk(destino: Destino, apk: string, paquete: string, reemplazar: boolean) {
  try {
    adb(destino.id, "install", "-r", apk);
  } catch (e) {
    const texto = [(e as { stdout?: string }).stdout, (e as { stderr?: string }).stderr, (e as Error).message].join("\n");
    if (!hayQueDesinstalar(texto)) throw e;
    if (!reemplazar) {
      throw new Error(`${destino.nombre} tiene ${paquete} con otra firma o con un build más nuevo (por ejemplo, el cliente de `
        + "desarrollo de app:nativo). Volvé a correr con --reemplazar para desinstalarla antes; se pierde la sesión guardada.");
    }
    decir(`Desinstalo ${paquete} de ${destino.nombre}: tiene otra firma o un build más nuevo.`);
    adb(destino.id, "uninstall", paquete);
    adb(destino.id, "install", apk);
  }
}

async function instalarAndroid(opciones: OpcionesInstalar, app: DatosApp): Promise<Resultado> {
  const destino = await emulador(opciones.dispositivo, decir);
  const abi = arquitectura(adb(destino.id, "shell", "getprop", "ro.product.cpu.abi"));
  decir(`Destino: ${destino.nombre} (${destino.id}, ${abi})`);
  const { almacen, clave, huella: huellaClave } = firmaAndroid(decir);

  const env = entornoRelease();
  await regenerar("android", env, decir);
  await correr("./gradlew", ["app:assembleRelease", `-PreactNativeArchitectures=${abi}`], {
    cwd: join(dirApp, "android"), env: { ...env, ...entornoDeFirma(almacen, clave) },
  });
  const compilado = join(dirApp, "android", "app", "build", "outputs", "apk", "release", "app-release.apk");
  if (!existsSync(compilado)) throw new Error(`Gradle no dejó el APK en ${compilado}.`);
  const huellaApk = huellaDeApksigner(salida(apksigner(), ["verify", "--print-certs", compilado]));
  if (huellaApk !== huellaClave) {
    throw new Error(`El APK quedó firmado con ${huellaApk ?? "una firma que no pude leer"}, no con la clave de subida (${huellaClave}).`);
  }

  const apk = join(cache, "release", nombreDelApk(app.version, app.build));
  mkdirSync(dirname(apk), { recursive: true });
  copyFileSync(compilado, apk);
  decir(`APK firmado con la clave de subida: ${apk}`);
  instalarApk(destino, apk, app.paquete, opciones.reemplazar);
  adb(destino.id, "shell", "am", "start", "-n", `${app.paquete}/.MainActivity`);
  decir(`Huella SHA-256 de la clave de subida, para ANDROID_CERT_SHA256 si se reparte este APK: ${huellaClave}`);
  return { destino, abierta: true };
}

// --- Principal ---

async function main() {
  let opciones: OpcionesInstalar;
  try {
    opciones = leerArgumentos(process.argv.slice(2));
  } catch (e) {
    console.error(`${(e as Error).message}\n\n${USO}`);
    process.exit(2);
  }
  const app = datosApp();
  decir(`El Truco ${app.version} (build ${app.build}) en Release para ${opciones.plataforma}, contra ${URL_VPS}.`);
  const { destino, abierta } = opciones.plataforma === "ios" ? await instalarIos(opciones, app) : await instalarAndroid(opciones, app);
  decir(`Listo: El Truco ${app.version} (${app.build}) instalado${abierta ? " y abierto" : ""} en ${destino.nombre}.`);
}

main().catch(e => {
  console.error(`[app:instalar] ${(e as Error).message}`);
  process.exit(1);
});
