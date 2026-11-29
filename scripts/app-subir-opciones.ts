// Lo puro de `npm run app:subir`: argumentos, las opciones de exportación de Xcode, cuándo se puede subir y la
// revisión del perfil de aprovisionamiento. El script que compila y sube está en app-subir.ts.
import { join } from "node:path";
import { leerEnv, type Plataforma } from "./app-nativo-opciones.ts";

export interface OpcionesSubir {
  plataforma: Plataforma;
  /** Acepta cualquier commit y no sube nada: deja el .ipa o el .aab en la caché. */
  prueba: boolean;
}

export const USO = `Uso: npm run app:subir -- ios|android [--prueba]

Compila la app para las tiendas, en Release contra https://eltru.co, desde un commit de main sin cambios locales.

  ios        archiva con Xcode, firma para App Store Connect y sube el build a TestFlight con la clave de la API
             de App Store Connect de ~/.config/truco/apple (ver app/README.md) o la cuenta de Xcode
  android    genera el .aab firmado con la clave de subida, para cargarlo en Play Console
  --prueba   acepta cualquier commit y no sube nada: deja el .ipa o el .aab en ~/.cache/truco/release`;

export function leerArgumentos(argv: string[]): OpcionesSubir {
  let plataforma: Plataforma | undefined;
  let prueba = false;
  for (const arg of argv) {
    if (arg === "ios" || arg === "android") {
      if (plataforma && plataforma !== arg) throw new Error("Indicá una sola plataforma: ios o android.");
      plataforma = arg;
    } else if (arg === "--prueba") {
      prueba = true;
    } else {
      throw new Error(`Argumento desconocido: ${arg}`);
    }
  }
  if (!plataforma) throw new Error("Falta la plataforma: ios o android.");
  return { plataforma, prueba };
}

/**
 * App Store Connect y Play rechazan un número de build repetido, y el número es la cantidad de commits: solo un
 * commit de main da un número que no se repite. Los cambios sin guardar no estarían en ningún commit.
 */
export function motivoParaNoSubir({ cambios, enMain }: { cambios: boolean; enMain: boolean }): string | undefined {
  if (cambios) return "Hay cambios sin guardar en el checkout. Subí desde main limpio, o usá --prueba para un build local.";
  if (!enMain) return "Este commit no está en origin/main y su número de build se repetiría. Subí desde main, o usá --prueba.";
  return undefined;
}

const escapar = (texto: string) => texto.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * ExportOptions.plist de `xcodebuild -exportArchive`: firma automática para App Store Connect con el equipo de
 * app.json. `upload` sube el build; `export` deja el .ipa en la carpeta. El número de build es el de app.config.ts.
 */
export function opcionesDeExportacion({ equipo, subir }: { equipo: string; subir: boolean }): string {
  if (!/^[A-Z0-9]{10}$/.test(equipo)) throw new Error(`El Team ID de Apple tiene 10 letras o números: ${equipo}`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>app-store-connect</string>
  <key>destination</key>
  <string>${subir ? "upload" : "export"}</string>
  <key>teamID</key>
  <string>${escapar(equipo)}</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>uploadSymbols</key>
  <true/>
  <key>manageAppVersionAndBuildNumber</key>
  <false/>
</dict>
</plist>
`;
}

export interface PerfilDeAprovisionamiento {
  Name?: string;
  TeamIdentifier?: string[];
  ProvisionedDevices?: string[];
  ProvisionsAllDevices?: boolean;
  Entitlements?: Record<string, unknown>;
}

/**
 * Qué le falta al perfil del .ipa para ser de App Store: sin lista de dispositivos, del equipo de app.json, sin
 * depurador (`get-task-allow`) y con el dominio asociado de los enlaces de invitación.
 */
export function problemasDelPerfil(perfil: PerfilDeAprovisionamiento, equipo: string): string[] {
  const problemas: string[] = [];
  if (perfil.ProvisionedDevices?.length || perfil.ProvisionsAllDevices) problemas.push("es de desarrollo o ad hoc: lista dispositivos");
  if (!perfil.TeamIdentifier?.includes(equipo)) problemas.push(`no es del equipo ${equipo}`);
  if (perfil.Entitlements?.["get-task-allow"] !== false) problemas.push("permite el depurador (get-task-allow)");
  const dominios = perfil.Entitlements?.["com.apple.developer.associated-domains"];
  if (!(Array.isArray(dominios) ? dominios.includes("*") || dominios.includes("applinks:eltru.co") : dominios === "*")) {
    problemas.push("no tiene el dominio asociado applinks:eltru.co");
  }
  return problemas;
}

/** Clave de la API de App Store Connect: `xcodebuild` la usa para firmar y subir sin la cuenta de Xcode. */
export interface ClaveAppStoreConnect { ruta: string; id: string; emisor: string }

/** `<config>/apple/app-store-connect.properties` y, al lado, el `AuthKey_<KEY_ID>.p8` tal como lo baja Apple. */
export const rutasDeAppStoreConnect = (config: string) => ({
  carpeta: join(config, "apple"),
  propiedades: join(config, "apple", "app-store-connect.properties"),
  clave: (id: string) => join(config, "apple", `AuthKey_${id}.p8`),
});

export function leerClaveAppStoreConnect(texto: string, config: string): ClaveAppStoreConnect {
  const { KEY_ID: id, ISSUER_ID: emisor } = leerEnv(texto);
  if (!id || !/^[A-Z0-9]{10}$/.test(id)) throw new Error("app-store-connect.properties: KEY_ID tiene que ser el Key ID de 10 caracteres.");
  if (!emisor || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(emisor)) {
    throw new Error("app-store-connect.properties: ISSUER_ID tiene que ser el Issuer ID (un UUID) de App Store Connect.");
  }
  return { ruta: rutasDeAppStoreConnect(config).clave(id), id, emisor };
}

/** Los argumentos de `xcodebuild` para autenticarse con la clave; sin clave, usa la cuenta de Xcode. */
export const autenticacionXcodebuild = (clave?: ClaveAppStoreConnect) => clave
  ? ["-authenticationKeyPath", clave.ruta, "-authenticationKeyID", clave.id, "-authenticationKeyIssuerID", clave.emisor]
  : [];

export const carpetaIos = (cache: string, version: string, build: number) => join(cache, "release", "ios", `${version}-${build}`);

export const nombreDelAab = (version: string, build: number) => `el-truco-${version}-${build}.aab`;
