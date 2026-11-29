// Lo que comparten `npm run app:instalar` y `npm run app:subir` para compilar la app en Release: los datos de
// app.json, el entorno contra https://eltru.co, `expo prebuild --clean` y la clave de subida de Android.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ClaveDeSubida, escribirPropiedades, huellaDeKeytool, leerPropiedades, rutasDeFirma } from "./app-instalar-opciones.ts";
import { type Plataforma, URL_VPS } from "./app-nativo-opciones.ts";
import type { PerfilDeAprovisionamiento } from "./app-subir-opciones.ts";
import { type Aviso, correr, entornoUtf8, salida } from "./app-dispositivos.ts";
import { numeroDeBuild } from "../app/app.config.ts";

export const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const dirApp = join(raiz, "app");
export const config = process.env.TRUCO_CONFIG ?? join(homedir(), ".config", "truco");
export const cache = process.env.TRUCO_CACHE ?? join(homedir(), ".cache", "truco");

export interface DatosApp { version: string; build: number; bundle: string; paquete: string; equipo?: string }

export function datosApp(): DatosApp {
  const { version, ios, android } = JSON.parse(readFileSync(join(dirApp, "app.json"), "utf8")).expo as {
    version: string; ios: { bundleIdentifier: string; appleTeamId?: string }; android: { package: string };
  };
  return { version, build: numeroDeBuild(), bundle: ios.bundleIdentifier, paquete: android.package, equipo: ios.appleTeamId };
}

/** El entorno de los builds: la API de producción incrustada en el JavaScript y prebuild sin preguntar por git. */
export const entornoRelease = (): NodeJS.ProcessEnv => ({ ...entornoUtf8(), EXPO_PUBLIC_API_URL: URL_VPS, EXPO_NO_GIT_STATUS: "1" });

/**
 * `expo run:*` solo hace prebuild si falta la carpeta nativa: una carpeta vieja conserva el número de build y los
 * cambios de app.json de la última vez. Para un build Release se regenera siempre.
 */
export async function regenerar(plataforma: Plataforma, env: NodeJS.ProcessEnv, decir: Aviso) {
  decir(`Regenero app/${plataforma} con expo prebuild --clean.`);
  await correr("npx", ["expo", "prebuild", "--platform", plataforma, "--clean"], { cwd: dirApp, env });
}

/** El proyecto de Xcode que generó prebuild (`ElTruco`), con su Info.plist. */
export function proyectoIos(): string {
  const dirIos = join(dirApp, "ios");
  const proyecto = existsSync(dirIos) ? readdirSync(dirIos).find(c => c !== "Pods" && existsSync(join(dirIos, c, "Info.plist"))) : undefined;
  if (!proyecto) throw new Error(`No encontré el proyecto de Xcode en ${dirIos}.`);
  return proyecto;
}

/** Confirma que el Info.plist que dejó prebuild lleva el número de build de app.config.ts. */
export function comprobarBuildIos(app: DatosApp) {
  let enPlist: string | undefined;
  try { enPlist = salida("plutil", ["-extract", "CFBundleVersion", "raw", join(dirApp, "ios", proyectoIos(), "Info.plist")]); } catch {}
  if (enPlist !== String(app.build)) throw new Error(`Info.plist quedó con el build ${enPlist ?? "(ninguno)"} en vez de ${app.build}.`);
}

/**
 * Las claves que revisa `problemasDelPerfil` del perfil de aprovisionamiento que Xcode metió en el .ipa. Se leen una
 * por una con `plutil -extract`: el perfil entero no pasa a JSON porque tiene fechas y datos binarios.
 */
export function perfilDelIpa(ipa: string, proyecto: string): PerfilDeAprovisionamiento {
  const dir = mkdtempSync(join(tmpdir(), "truco-ipa-"));
  try {
    execFileSync("unzip", ["-q", "-o", ipa, `Payload/${proyecto}.app/embedded.mobileprovision`, "-d", dir], { stdio: "ignore" });
    const plist = join(dir, "perfil.plist");
    execFileSync("security", ["cms", "-D", "-i", join(dir, "Payload", `${proyecto}.app`, "embedded.mobileprovision"), "-o", plist], { stdio: "ignore" });
    const leer = (clave: string) => {
      try { return JSON.parse(salida("plutil", ["-extract", clave, "json", "-o", "-", plist])); } catch { return undefined; }
    };
    let nombre: string | undefined;
    try { nombre = salida("plutil", ["-extract", "Name", "raw", "-o", "-", plist]); } catch {}
    return {
      Name: nombre, TeamIdentifier: leer("TeamIdentifier"), ProvisionedDevices: leer("ProvisionedDevices"),
      ProvisionsAllDevices: leer("ProvisionsAllDevices"), Entitlements: leer("Entitlements"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- Clave de subida de Android ---

export const keytool = () => {
  const enJava = process.env.JAVA_HOME && join(process.env.JAVA_HOME, "bin", "keytool");
  return enJava && existsSync(enJava) ? enJava : "keytool";
};

/** keytool lee la contraseña de una variable de entorno (`-storepass:env`), así no aparece en la lista de procesos. */
function keytoolConClave(args: string[], contrasena: string): string {
  return execFileSync(keytool(), [...args, "-storepass:env", "TRUCO_CLAVE_SUBIDA"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TRUCO_CLAVE_SUBIDA: contrasena },
  });
}

function crearClave(decir: Aviso): ClaveDeSubida {
  const rutas = rutasDeFirma(config);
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

export interface FirmaAndroid { almacen: string; clave: ClaveDeSubida; huella: string }

/** La clave de subida de `~/.config/truco/android` y la huella SHA-256 de su certificado. La crea si no existe. */
export function firmaAndroid(decir: Aviso): FirmaAndroid {
  const rutas = rutasDeFirma(config);
  const hayAlmacen = existsSync(rutas.almacen);
  const hayPropiedades = existsSync(rutas.propiedades);
  if (hayAlmacen !== hayPropiedades) {
    throw new Error(`Falta ${hayAlmacen ? rutas.propiedades : rutas.almacen}. No creo otra clave para no pisar la que hay: `
      + `recuperala de tu copia, o borrá ${rutas.carpeta} para empezar con una clave nueva.`);
  }
  const clave = hayAlmacen ? leerPropiedades(readFileSync(rutas.propiedades, "utf8")) : crearClave(decir);
  const huella = huellaDeKeytool(keytoolConClave(["-list", "-v", "-keystore", rutas.almacen, "-alias", clave.alias], clave.contrasena));
  if (!huella) throw new Error(`No pude leer la huella de ${rutas.almacen}.`);
  return { almacen: rutas.almacen, clave, huella };
}

export { URL_VPS };
