// Lo que comparten `npm run app:nativo` y `npm run app:instalar` para correr comandos y encontrar el simulador, el
// iPhone físico o el dispositivo de Android. Lo puro (elegir entre listas) está en app-nativo-opciones.ts.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { elegirDispositivoFisico, elegirSimulador } from "./app-nativo-opciones.ts";

export type Aviso = (texto: string) => void;

export const sdkAndroid = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(homedir(), "Library", "Android", "sdk");
const adbRuta = existsSync(join(sdkAndroid, "platform-tools", "adb")) ? join(sdkAndroid, "platform-tools", "adb") : "adb";
const emuladorRuta = existsSync(join(sdkAndroid, "emulator", "emulator")) ? join(sdkAndroid, "emulator", "emulator") : "emulator";

export const salida = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
export const esperar = (ms: number) => new Promise(r => setTimeout(r, ms));

export function correr(cmd: string, args: string[], opciones: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  return new Promise((ok, mal) => {
    const hijo = spawn(cmd, args, { stdio: "inherit", ...opciones });
    hijo.on("error", mal);
    hijo.on("exit", codigo => codigo === 0 ? ok() : mal(new Error(`${cmd} ${args.join(" ")} terminó con ${codigo}`)));
  });
}

/** CocoaPods falla con "Unicode Normalization not appropriate for ASCII-8BIT" si el entorno no tiene locale UTF-8. */
export const entornoUtf8 = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  /utf-?8/i.test(env.LC_ALL ?? env.LANG ?? "") ? env : { ...env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" };

export interface Destino { id: string; nombre: string }

export async function simulador(pedido: string | undefined, decir: Aviso): Promise<Destino> {
  const lista = JSON.parse(salida("xcrun", ["simctl", "list", "devices", "available", "--json"]));
  const sim = elegirSimulador(lista, pedido);
  if (!sim) throw new Error(pedido ? `No hay un simulador de iOS "${pedido}".` : "No hay simuladores de iOS disponibles.");
  if (sim.state !== "Booted") {
    decir(`Arrancando el simulador ${sim.name}…`);
    salida("xcrun", ["simctl", "boot", sim.udid]);
  }
  try {
    // Muestra la ventana del simulador; sin ella el simulador igual funciona (por ejemplo, en el panel de Claude).
    const app = join(salida("xcode-select", ["-p"]), "Applications", "Simulator.app");
    const cual = existsSync(app) ? [app] : ["-a", "Simulator"];
    execFileSync("open", ["-g", ...cual, "--args", "-CurrentDeviceUDID", sim.udid], { stdio: "ignore" });
  } catch {}
  salida("xcrun", ["simctl", "bootstatus", sim.udid, "-b"]);
  return { id: sim.udid, nombre: sim.name };
}

export function iphoneFisico(pedido?: string): Destino {
  const dir = mkdtempSync(join(tmpdir(), "truco-devicectl-"));
  try {
    const archivo = join(dir, "dispositivos.json");
    salida("xcrun", ["devicectl", "list", "devices", "--json-output", archivo]);
    const iphone = elegirDispositivoFisico(JSON.parse(readFileSync(archivo, "utf8")), pedido);
    if (!iphone) {
      throw new Error(pedido
        ? `No hay un iPhone físico emparejado "${pedido}". Revisá \`xcrun devicectl list devices\`.`
        : "No hay un iPhone físico emparejado. Conectalo por cable, aceptá «Confiar en esta computadora» y activá el modo desarrollador.");
    }
    return { id: iphone.udid, nombre: iphone.name };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const adb = (serie: string | undefined, ...args: string[]) => salida(adbRuta, [...(serie ? ["-s", serie] : []), ...args]);

function nombreAvd(serie: string): string {
  try { return adb(serie, "emu", "avd", "name").split(/\r?\n/)[0].trim(); } catch { return serie; }
}

/**
 * Un dispositivo de Android listo para instalar: el pedido (serie de adb o nombre del AVD), el primero conectado por
 * adb (teléfono o emulador) o, si no hay ninguno, el primer AVD, que arranca.
 */
export async function emulador(pedido: string | undefined, decir: Aviso): Promise<Destino> {
  const enMarcha = () => adb(undefined, "devices").split(/\r?\n/).slice(1)
    .map(l => l.split(/\s+/)).filter(([, estado]) => estado === "device").map(([serie]) => serie);
  let serie = enMarcha().find(s => !pedido || s === pedido || nombreAvd(s) === pedido);
  if (!serie) {
    const avds = salida(emuladorRuta, ["-list-avds"]).split(/\r?\n/).filter(Boolean);
    const avd = pedido ?? avds[0];
    if (!avd || !avds.includes(avd)) throw new Error(pedido ? `No hay un AVD "${pedido}".` : "No hay emuladores de Android (AVD). Creá uno en Android Studio.");
    decir(`Arrancando el emulador ${avd}…`);
    spawn(emuladorRuta, ["-avd", avd], { detached: true, stdio: "ignore" }).unref();
    for (let i = 0; i < 180 && !serie; i++) {
      await esperar(1000);
      serie = enMarcha().find(s => nombreAvd(s) === avd);
    }
    if (!serie) throw new Error(`El emulador ${avd} no arrancó.`);
  }
  for (let i = 0; i < 180; i++) {
    try { if (adb(serie, "shell", "getprop", "sys.boot_completed") === "1") return { id: serie, nombre: nombreAvd(serie) }; } catch {}
    await esperar(1000);
  }
  throw new Error(`El emulador ${serie} no terminó de arrancar.`);
}
