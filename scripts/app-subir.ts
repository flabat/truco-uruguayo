// `npm run app:subir -- ios|android [--prueba]`: compila la app para las tiendas, sin EAS ni cuenta de Expo (#394).
// iOS: `expo prebuild --clean`, `xcodebuild archive` y `-exportArchive` con firma automática del equipo de app.json;
// sube el build a App Store Connect con la cuenta de Apple de Xcode, o con --prueba deja el .ipa y revisa su perfil.
// Android: `gradlew app:bundleRelease` firmado con la clave de subida de app:instalar; el .aab se carga en Play Console.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { entornoDeFirma, huellaDeKeytool } from "./app-instalar-opciones.ts";
import {
  autenticacionXcodebuild, carpetaIos, type ClaveAppStoreConnect, leerArgumentos, leerClaveAppStoreConnect, rutasDeAppStoreConnect, motivoParaNoSubir, nombreDelAab, type OpcionesSubir, opcionesDeExportacion, type PerfilDeAprovisionamiento,
  problemasDelPerfil, USO,
} from "./app-subir-opciones.ts";
import { correr, salida } from "./app-dispositivos.ts";
import {
  cache, comprobarBuildIos, config, type DatosApp, datosApp, dirApp, entornoRelease, firmaAndroid, keytool, proyectoIos, raiz, regenerar, URL_VPS,
} from "./app-release.ts";

const inicio = performance.now();
const decir = (texto: string) => console.log(`[app:subir ${((performance.now() - inicio) / 1000).toFixed(1)} s] ${texto}`);

function comprobarCommit() {
  const cambios = salida("git", ["-C", raiz, "status", "--porcelain"]) !== "";
  execFileSync("git", ["-C", raiz, "fetch", "--quiet", "origin", "main"], { stdio: "ignore" });
  let enMain = true;
  try { execFileSync("git", ["-C", raiz, "merge-base", "--is-ancestor", "HEAD", "origin/main"], { stdio: "ignore" }); } catch { enMain = false; }
  const motivo = motivoParaNoSubir({ cambios, enMain });
  if (motivo) throw new Error(motivo);
}

// --- iOS ---

/**
 * La clave de la API de App Store Connect de `~/.config/truco/apple`, si está. Xcode 27 guarda la cuenta de
 * Settings › Apple Accounts donde `xcodebuild` no la ve («No Accounts»): con la clave no hace falta.
 */
function claveAppStoreConnect(): ClaveAppStoreConnect | undefined {
  const rutas = rutasDeAppStoreConnect(config);
  if (!existsSync(rutas.propiedades)) return undefined;
  const clave = leerClaveAppStoreConnect(readFileSync(rutas.propiedades, "utf8"), config);
  if (!existsSync(clave.ruta)) throw new Error(`Falta ${clave.ruta}, la clave .p8 que nombra ${rutas.propiedades}.`);
  return clave;
}

/** El perfil de aprovisionamiento que Xcode metió en el .ipa, como JSON. */
function perfilDelIpa(ipa: string, proyecto: string): PerfilDeAprovisionamiento {
  const dir = mkdtempSync(join(tmpdir(), "truco-ipa-"));
  try {
    execFileSync("unzip", ["-q", "-o", ipa, `Payload/${proyecto}.app/embedded.mobileprovision`, "-d", dir], { stdio: "ignore" });
    const firmado = join(dir, "Payload", `${proyecto}.app`, "embedded.mobileprovision");
    const plist = join(dir, "perfil.plist");
    execFileSync("security", ["cms", "-D", "-i", firmado, "-o", plist], { stdio: "ignore" });
    return JSON.parse(salida("plutil", ["-convert", "json", "-o", "-", plist])) as PerfilDeAprovisionamiento;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function ios(opciones: OpcionesSubir, app: DatosApp) {
  if (!app.equipo) throw new Error("Falta ios.appleTeamId en app/app.json: es el equipo que firma para App Store Connect.");
  const env = entornoRelease();
  await regenerar("ios", env, decir);
  comprobarBuildIos(app);
  const proyecto = proyectoIos();
  const dir = carpetaIos(cache, app.version, app.build);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archivo = join(dir, `${proyecto}.xcarchive`);
  const clave = claveAppStoreConnect();
  const autenticacion = autenticacionXcodebuild(clave);
  decir(clave ? `Firmo con la clave ${clave.id} de la API de App Store Connect.` : "Firmo con la cuenta de Apple de Xcode.");

  decir(`Archivo ${proyecto} con Xcode (tarda varios minutos; -quiet muestra solo avisos y errores).`);
  await correr("xcodebuild", [
    "archive", "-workspace", join(dirApp, "ios", `${proyecto}.xcworkspace`), "-scheme", proyecto, "-configuration", "Release",
    "-destination", "generic/platform=iOS", "-archivePath", archivo, "-allowProvisioningUpdates", "-quiet",
    ...autenticacion, `DEVELOPMENT_TEAM=${app.equipo}`, "CODE_SIGN_STYLE=Automatic",
  ], { cwd: dirApp, env });

  const opcionesPlist = join(dir, "ExportOptions.plist");
  writeFileSync(opcionesPlist, opcionesDeExportacion({ equipo: app.equipo, subir: !opciones.prueba }));
  const exportado = join(dir, "exportado");
  decir(opciones.prueba
    ? "Firmo para App Store Connect y exporto el .ipa, sin subirlo."
    : "Firmo para App Store Connect y subo el build con la cuenta de Apple de Xcode.");
  try {
    await correr("xcodebuild", [
      "-exportArchive", "-archivePath", archivo, "-exportPath", exportado, "-exportOptionsPlist", opcionesPlist, "-allowProvisioningUpdates",
      ...autenticacion,
    ], { cwd: dirApp, env });
  } catch (e) {
    throw new Error(`${(e as Error).message}. Si xcodebuild dijo «No Accounts», no ve la cuenta de Apple de Xcode (Xcode 27 la guarda `
      + `donde xcodebuild no la encuentra). Configurá la clave de la API de App Store Connect en ${rutasDeAppStoreConnect(config).carpeta} `
      + `(ver app/README.md). El archivo ya compilado queda en ${archivo}.`);
  }

  if (!opciones.prueba) {
    decir(`Subido El Truco ${app.version} (${app.build}). App Store Connect lo procesa en unos minutos; después aparece en TestFlight.`);
    return;
  }
  const ipa = existsSync(exportado) ? readdirSync(exportado).find(f => f.endsWith(".ipa")) : undefined;
  if (!ipa) throw new Error(`Xcode no dejó el .ipa en ${exportado}.`);
  const perfil = perfilDelIpa(join(exportado, ipa), proyecto);
  const problemas = problemasDelPerfil(perfil, app.equipo);
  if (problemas.length) throw new Error(`El perfil «${perfil.Name ?? "?"}» del .ipa no sirve para App Store Connect: ${problemas.join("; ")}.`);
  decir(`Perfil de App Store «${perfil.Name}» del equipo ${app.equipo}, sin dispositivos ni depurador.`);
  decir(`.ipa listo, sin subir: ${join(exportado, ipa)}`);
}

// --- Android ---

async function android(_opciones: OpcionesSubir, app: DatosApp) {
  const firma = firmaAndroid(decir);
  const env = entornoRelease();
  await regenerar("android", env, decir);
  await correr("./gradlew", ["app:bundleRelease"], { cwd: join(dirApp, "android"), env: { ...env, ...entornoDeFirma(firma.almacen, firma.clave) } });
  const compilado = join(dirApp, "android", "app", "build", "outputs", "bundle", "release", "app-release.aab");
  if (!existsSync(compilado)) throw new Error(`Gradle no dejó el .aab en ${compilado}.`);
  const huella = huellaDeKeytool(salida(keytool(), ["-printcert", "-jarfile", compilado]));
  if (huella !== firma.huella) {
    throw new Error(`El .aab quedó firmado con ${huella ?? "una firma que no pude leer"}, no con la clave de subida (${firma.huella}).`);
  }
  const aab = join(cache, "release", nombreDelAab(app.version, app.build));
  mkdirSync(dirname(aab), { recursive: true });
  copyFileSync(compilado, aab);
  decir(`.aab firmado con la clave de subida (${firma.huella}): ${aab}`);
  decir("Cargalo en Play Console › Prueba y lanzamiento › Prueba interna (o cerrada) › Crear versión.");
}

// --- Principal ---

async function main() {
  let opciones: OpcionesSubir;
  try {
    opciones = leerArgumentos(process.argv.slice(2));
  } catch (e) {
    console.error(`${(e as Error).message}\n\n${USO}`);
    process.exit(2);
  }
  if (!opciones.prueba) comprobarCommit();
  const app = datosApp();
  decir(`El Truco ${app.version} (build ${app.build}) para la tienda de ${opciones.plataforma}, contra ${URL_VPS}`
    + `${opciones.prueba ? ", de prueba: no sube nada" : ""}.`);
  await (opciones.plataforma === "ios" ? ios(opciones, app) : android(opciones, app));
}

main().catch(e => {
  console.error(`[app:subir] ${(e as Error).message}`);
  process.exit(1);
});
