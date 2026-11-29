// Lo puro de `npm run app:instalar`: argumentos, la clave de subida de Android, la firma de Gradle y las huellas.
// El script que compila, firma e instala está en app-instalar.ts.
import { join } from "node:path";
import { leerEnv, type Plataforma } from "./app-nativo-opciones.ts";

export interface OpcionesInstalar {
  plataforma: Plataforma;
  dispositivo?: string;
  /** Android: desinstala antes la app si está firmada con otra clave (el cliente de desarrollo). */
  reemplazar: boolean;
}

export const USO = `Uso: npm run app:instalar -- ios|android [--dispositivo <nombre o id>] [--reemplazar]

Compila la app en Release contra https://eltru.co, la firma y la instala en un dispositivo.

  ios             un iPhone emparejado (por cable o en la misma red). Firma con el certificado Apple Development
                  del llavero, como app:nativo -- ios --fisico
  android         el teléfono conectado por adb o el emulador en marcha; si no hay ninguno, arranca el primer AVD.
                  Firma con la clave de subida de ~/.config/truco/android, que crea la primera vez
  --dispositivo   nombre o UDID del iPhone; serie de adb o nombre del AVD
  --reemplazar    Android: si la app instalada tiene otra firma (el cliente de desarrollo), la desinstala antes.
                  Se pierde la sesión guardada en el teléfono`;

export function leerArgumentos(argv: string[]): OpcionesInstalar {
  let plataforma: Plataforma | undefined;
  let dispositivo: string | undefined;
  let reemplazar = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [nombre, enLinea] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (nombre === "ios" || nombre === "android") {
      if (plataforma && plataforma !== nombre) throw new Error("Indicá una sola plataforma: ios o android.");
      plataforma = nombre;
    } else if (nombre === "--dispositivo") {
      const v = enLinea ?? argv[++i];
      if (v === undefined || v === "") throw new Error("Falta el valor de --dispositivo.");
      dispositivo = v;
    } else if (nombre === "--reemplazar") {
      reemplazar = true;
    } else {
      throw new Error(`Argumento desconocido: ${arg}`);
    }
  }
  if (!plataforma) throw new Error("Falta la plataforma: ios o android.");
  if (reemplazar && plataforma !== "android") throw new Error("--reemplazar es solo para Android.");
  return { plataforma, dispositivo, reemplazar };
}

/** La clave de subida vive fuera del repositorio: `<config>/android/subida.jks` y su contraseña al lado. */
export const rutasDeFirma = (config: string) => ({
  carpeta: join(config, "android"),
  almacen: join(config, "android", "subida.jks"),
  propiedades: join(config, "android", "subida.properties"),
});

export interface ClaveDeSubida { alias: string; contrasena: string }

export function escribirPropiedades({ alias, contrasena }: ClaveDeSubida): string {
  return [
    "# Clave de subida de El Truco para Android (npm run app:instalar). Guardá una copia de esta carpeta fuera de",
    "# la Mac: sin subida.jks y esta contraseña no se puede actualizar la app instalada con esta firma.",
    `ALIAS=${alias}`,
    `CONTRASENA=${contrasena}`,
    "",
  ].join("\n");
}

export function leerPropiedades(texto: string): ClaveDeSubida {
  const { ALIAS: alias, CONTRASENA: contrasena } = leerEnv(texto);
  if (!alias || !contrasena) throw new Error("subida.properties tiene que definir ALIAS y CONTRASENA.");
  return { alias, contrasena };
}

/**
 * Las propiedades `android.injected.signing.*` de Android Gradle, las mismas que usa Android Studio para firmar,
 * reemplazan la firma de depuración que deja `expo prebuild` en el build Release. Van por el entorno
 * (`ORG_GRADLE_PROJECT_<propiedad>`) para que la contraseña no aparezca en la lista de procesos.
 */
export function entornoDeFirma(almacen: string, { alias, contrasena }: ClaveDeSubida): Record<string, string> {
  const prefijo = "ORG_GRADLE_PROJECT_android.injected.signing";
  return {
    [`${prefijo}.store.file`]: almacen,
    [`${prefijo}.store.password`]: contrasena,
    [`${prefijo}.key.alias`]: alias,
    [`${prefijo}.key.password`]: contrasena,
  };
}

const ABIS = ["arm64-v8a", "armeabi-v7a", "x86_64", "x86"];

/** Compila solo para la arquitectura del dispositivo (`ro.product.cpu.abi`): el build tarda y pesa menos. */
export function arquitectura(abi: string): string {
  const limpia = abi.trim();
  if (!ABIS.includes(limpia)) throw new Error(`Arquitectura de Android desconocida: ${limpia || "(vacía)"}.`);
  return limpia;
}

/** La versión más nueva de `build-tools` del SDK de Android, donde está apksigner. */
export function ultimaVersion(carpetas: string[]): string | undefined {
  const numeros = (v: string) => v.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  return carpetas.filter(c => /^\d+(\.\d+)*$/.test(c)).sort((a, b) => {
    const [x, y] = [numeros(a), numeros(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
    return 0;
  })[0];
}

/** `AB:CD:…` en mayúsculas, como la piden `assetlinks.json` y Play Console. */
export const conDosPuntos = (hex: string) => hex.replace(/[^0-9a-f]/gi, "").toUpperCase().match(/../g)?.join(":") ?? "";

/**
 * La huella SHA-256 del primer firmante en la salida de `apksigner verify --print-certs`: `Signer #1 certificate …`
 * hasta build-tools 36 y `V2 Signer: certificate …` desde la 37.
 */
export function huellaDeApksigner(texto: string): string | undefined {
  const m = /Signer(?: #1)?:? certificate SHA-256 digest:\s*([0-9a-f:]+)/i.exec(texto);
  return m ? conDosPuntos(m[1]) : undefined;
}

/** La huella SHA-256 del certificado en la salida de `keytool -list -v`. */
export function huellaDeKeytool(texto: string): string | undefined {
  const m = /SHA-?256:\s*([0-9A-F:]+)/i.exec(texto);
  return m ? conDosPuntos(m[1]) : undefined;
}

/** adb rechaza instalar encima de la misma app firmada con otra clave o con un número de build mayor. */
export const hayQueDesinstalar = (texto: string) =>
  /INSTALL_FAILED_UPDATE_INCOMPATIBLE|INSTALL_FAILED_VERSION_DOWNGRADE|signatures do not match/i.test(texto);

export interface AppInstalada { version?: string; ubicacion?: string }

/**
 * De la salida de `xcrun devicectl device info apps --json-output`, el build instalado de la app y su carpeta.
 * iOS mueve la app a otra carpeta en cada instalación: si cambia, el build es nuevo aunque el número se repita.
 */
export function appDeDevicectl(
  lista: { result?: { apps?: { bundleIdentifier?: string; bundleVersion?: string; url?: string }[] } },
  bundle: string,
): AppInstalada | undefined {
  const app = lista.result?.apps?.find(a => a.bundleIdentifier === bundle);
  return app && { version: app.bundleVersion, ubicacion: app.url };
}

export const nombreDelApk = (version: string, build: number) => `el-truco-${version}-${build}.apk`;
