// `npm run app:instalar -- ios|android`: compila la app en Release contra https://eltru.co, la firma y la instala
// en un dispositivo, sin Metro. Regenera la carpeta nativa con `expo prebuild --clean` para que el build tome
// app.json y el número de build de app.config.ts (la cantidad de commits). iOS compila y abre con
// `expo run:ios --configuration Release` en el iPhone emparejado. Android compila con Gradle, firma con la clave de
// subida de ~/.config/truco/android (la crea la primera vez), comprueba la firma e instala con adb.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AppInstalada, appDeDevicectl, arquitectura, type ClaveDeSubida, entornoDeFirma, escribirPropiedades, hayQueDesinstalar, huellaDeApksigner, huellaDeKeytool,
  leerArgumentos, leerPropiedades, nombreDelApk, type OpcionesInstalar, rutasDeFirma, ultimaVersion, USO,
} from "./app-instalar-opciones.ts";
import { URL_VPS } from "./app-nativo-opciones.ts";
import { adb, correr, type Destino, emulador, entornoUtf8, iphoneFisico, salida, sdkAndroid } from "./app-dispositivos.ts";
import { numeroDeBuild } from "../app/app.config.ts";

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dirApp = join(raiz, "app");
const config = process.env.TRUCO_CONFIG ?? join(homedir(), ".config", "truco");
const cache = process.env.TRUCO_CACHE ?? join(homedir(), ".cache", "truco");

const inicio = performance.now();
const decir = (texto: string) => console.log(`[app:instalar ${((performance.now() - inicio) / 1000).toFixed(1)} s] ${texto}`);

interface DatosApp { version: string; build: number; bundle: string; paquete: string }
interface Resultado { destino: Destino; abierta: boolean }

function datosApp(): DatosApp {
  const { version, ios, android } = JSON.parse(readFileSync(join(dirApp, "app.json"), "utf8")).expo as {
    version: string; ios: { bundleIdentifier: string }; android: { package: string };
  };
  return { version, build: numeroDeBuild(), bundle: ios.bundleIdentifier, paquete: android.package };
}

/** El entorno de los builds: la API de producción incrustada en el JavaScript y prebuild sin preguntar por git. */
const entornoRelease = (): NodeJS.ProcessEnv => ({ ...entornoUtf8(), EXPO_PUBLIC_API_URL: URL_VPS, EXPO_NO_GIT_STATUS: "1" });

async function regenerar(plataforma: OpcionesInstalar["plataforma"], env: NodeJS.ProcessEnv) {
  decir(`Regenero app/${plataforma} con expo prebuild --clean.`);
  await correr("npx", ["expo", "prebuild", "--platform", plataforma, "--clean"], { cwd: dirApp, env });
}

// --- iOS ---

/** El CFBundleVersion que dejó prebuild, para confirmar que el build lleva el número de commits. */
function buildDeInfoPlist(): string | undefined {
  const dirIos = join(dirApp, "ios");
  const proyecto = readdirSync(dirIos).find(c => c !== "Pods" && existsSync(join(dirIos, c, "Info.plist")));
  if (!proyecto) return undefined;
  try { return salida("plutil", ["-extract", "CFBundleVersion", "raw", join(dirIos, proyecto, "Info.plist")]); } catch { return undefined; }
}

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
  await regenerar("ios", env);
  const enPlist = buildDeInfoPlist();
  if (enPlist !== String(app.build)) throw new Error(`Info.plist quedó con el build ${enPlist ?? "(ninguno)"} en vez de ${app.build}.`);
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

const keytool = () => {
  const enJava = process.env.JAVA_HOME && join(process.env.JAVA_HOME, "bin", "keytool");
  return enJava && existsSync(enJava) ? enJava : "keytool";
};

function apksigner(): string {
  const dir = join(sdkAndroid, "build-tools");
  const version = existsSync(dir) ? ultimaVersion(readdirSync(dir)) : undefined;
  if (!version) throw new Error(`No encontré build-tools en ${dir}. Instalalas con el SDK Manager de Android Studio.`);
  return join(dir, version, "apksigner");
}

/** keytool lee la contraseña de una variable de entorno (`-storepass:env`), así no aparece en la lista de procesos. */
function keytoolConClave(args: string[], contrasena: string): string {
  return execFileSync(keytool(), [...args, "-storepass:env", "TRUCO_CLAVE_SUBIDA"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TRUCO_CLAVE_SUBIDA: contrasena },
  });
}

function claveDeSubida(): ClaveDeSubida {
  const rutas = rutasDeFirma(config);
  const hayAlmacen = existsSync(rutas.almacen);
  const hayPropiedades = existsSync(rutas.propiedades);
  if (hayAlmacen && hayPropiedades) return leerPropiedades(readFileSync(rutas.propiedades, "utf8"));
  if (hayAlmacen || hayPropiedades) {
    throw new Error(`Falta ${hayAlmacen ? rutas.propiedades : rutas.almacen}. No creo otra clave para no pisar la que hay: `
      + `recuperala de tu copia, o borrá ${rutas.carpeta} para empezar con una clave nueva.`);
  }
  mkdirSync(rutas.carpeta, { recursive: true, mode: 0o700 });
  const clave: ClaveDeSubida = { alias: "subida", contrasena: randomBytes(24).toString("hex") };
  writeFileSync(rutas.propiedades, escribirPropiedades(clave), { mode: 0o600, flag: "wx" });
  try {
    keytoolConClave([
      "-genkeypair", "-storetype", "PKCS12", "-keystore", rutas.almacen, "-alias", clave.alias, "-keyalg", "RSA", "-keysize", "4096",
      "-validity", "10000", "-dname", "CN=El Truco, O=El Truco, C=UY", "-keypass:env", "TRUCO_CLAVE_SUBIDA",
    ], clave.contrasena);
  } catch (e) {
    rmSync(rutas.propiedades, { force: true });
    rmSync(rutas.almacen, { force: true });
    throw new Error(`keytool no pudo crear la clave de subida: ${(e as { stderr?: string }).stderr?.trim() || (e as Error).message}`);
  }
  chmodSync(rutas.almacen, 0o600);
  decir(`Creé la clave de subida en ${rutas.carpeta}. Guardá una copia de esa carpeta fuera de la Mac.`);
  return clave;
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
  const clave = claveDeSubida();
  const { almacen } = rutasDeFirma(config);
  const huellaClave = huellaDeKeytool(keytoolConClave(["-list", "-v", "-keystore", almacen, "-alias", clave.alias], clave.contrasena));
  if (!huellaClave) throw new Error(`No pude leer la huella de ${almacen}.`);

  const env = entornoRelease();
  await regenerar("android", env);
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
