/// <reference types="node" />
// Completa app.json con el número de build de las tiendas. La versión visible
// (`version`) sigue en app.json; el número de build es la cantidad de commits
// del repositorio, que solo crece en main. TRUCO_BUILD lo fija a mano, por
// ejemplo en un checkout sin historia.
import { execFileSync } from "node:child_process";
import type { ConfigContext, ExpoConfig } from "expo/config";
import { AndroidConfig, withAndroidManifest } from "expo/config-plugins";

// El WebRTC de LiveKit trae un servicio en primer plano para compartir la pantalla. La voz de la mesa no lo usa, y
// Google Play pide justificar cada tipo de servicio que declara la app: queda afuera del manifiesto final.
const PROYECCION_DE_PANTALLA = "io.livekit.reactnative.webrtc.MediaProjectionService";

export function quitarProyeccionDePantalla(manifiesto: AndroidConfig.Manifest.AndroidManifest): AndroidConfig.Manifest.AndroidManifest {
  manifiesto.manifest.$["xmlns:tools"] ??= "http://schemas.android.com/tools";
  const aplicacion = AndroidConfig.Manifest.getMainApplicationOrThrow(manifiesto);
  aplicacion.service = [
    ...(aplicacion.service ?? []).filter(s => s.$["android:name"] !== PROYECCION_DE_PANTALLA),
    { $: { "android:name": PROYECCION_DE_PANTALLA, "tools:node": "remove" } },
  ];
  return manifiesto;
}

export function numeroDeBuild(entorno: NodeJS.ProcessEnv = process.env, git: () => string = commitsDelRepositorio): number {
  const fijo = entorno.TRUCO_BUILD?.trim();
  if (fijo) {
    const numero = Number(fijo);
    if (!Number.isInteger(numero) || numero < 1) throw new Error(`TRUCO_BUILD debe ser un entero positivo: ${fijo}`);
    return numero;
  }
  try {
    const numero = Number(git().trim());
    if (Number.isInteger(numero) && numero > 0) return numero;
  } catch {
    // Sin git (por ejemplo, la imagen de Docker que exporta la web): el número no se usa.
  }
  return 1;
}

function commitsDelRepositorio(): string {
  const git = (...argumentos: string[]) =>
    execFileSync("git", argumentos, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") throw new Error("Checkout sin historia completa");
  return git("rev-list", "--count", "HEAD");
}

export default function configuracion({ config }: ConfigContext): ExpoConfig {
  const build = numeroDeBuild();
  const completa: ExpoConfig = {
    ...(config as ExpoConfig),
    ios: { ...config.ios, buildNumber: String(build) },
    android: { ...config.android, versionCode: build },
  };
  return withAndroidManifest(completa, mod => {
    quitarProyeccionDePantalla(mod.modResults);
    return mod;
  });
}
