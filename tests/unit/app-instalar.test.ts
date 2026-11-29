import assert from "node:assert/strict";
import test from "node:test";
import {
  appDeDevicectl, arquitectura, conDosPuntos, entornoDeFirma, escribirPropiedades, hayQueDesinstalar, huellaDeApksigner, huellaDeKeytool, leerArgumentos,
  leerPropiedades, nombreDelApk, rutasDeFirma, ultimaVersion,
} from "../../scripts/app-instalar-opciones.ts";

test("app:instalar lee la plataforma, el dispositivo y --reemplazar", () => {
  assert.deepEqual(leerArgumentos(["ios"]), { plataforma: "ios", dispositivo: undefined, reemplazar: false });
  assert.deepEqual(leerArgumentos(["android", "--dispositivo", "R5CT", "--reemplazar"]),
    { plataforma: "android", dispositivo: "R5CT", reemplazar: true });
  assert.equal(leerArgumentos(["--dispositivo=0x4c", "ios"]).dispositivo, "0x4c");
});

test("app:instalar rechaza argumentos incompletos, desconocidos o de la otra plataforma", () => {
  assert.throws(() => leerArgumentos([]), /Falta la plataforma/);
  assert.throws(() => leerArgumentos(["ios", "android"]), /una sola plataforma/);
  assert.throws(() => leerArgumentos(["ios", "--dispositivo"]), /Falta el valor de --dispositivo/);
  assert.throws(() => leerArgumentos(["ios", "--dispositivo="]), /Falta el valor de --dispositivo/);
  assert.throws(() => leerArgumentos(["ios", "--api", "local"]), /Argumento desconocido: --api/);
  assert.throws(() => leerArgumentos(["ios", "--reemplazar"]), /--reemplazar es solo para Android/);
});

test("la clave de subida vive en la carpeta de configuración, fuera del repositorio", () => {
  assert.deepEqual(rutasDeFirma("/Users/x/.config/truco"), {
    carpeta: "/Users/x/.config/truco/android",
    almacen: "/Users/x/.config/truco/android/subida.jks",
    propiedades: "/Users/x/.config/truco/android/subida.properties",
  });
});

test("subida.properties guarda el alias y la contraseña y se vuelve a leer igual", () => {
  const clave = { alias: "subida", contrasena: "a1b2c3" };
  const texto = escribirPropiedades(clave);
  assert.match(texto, /^# Clave de subida/);
  assert.deepEqual(leerPropiedades(texto), clave);
  assert.throws(() => leerPropiedades("ALIAS=subida\n"), /ALIAS y CONTRASENA/);
  assert.throws(() => leerPropiedades("# vacío\n"), /ALIAS y CONTRASENA/);
});

test("la firma de Gradle va por el entorno, con las propiedades inyectadas de Android Studio", () => {
  const env = entornoDeFirma("/c/subida.jks", { alias: "subida", contrasena: "secreta" });
  assert.deepEqual(env, {
    "ORG_GRADLE_PROJECT_android.injected.signing.store.file": "/c/subida.jks",
    "ORG_GRADLE_PROJECT_android.injected.signing.store.password": "secreta",
    "ORG_GRADLE_PROJECT_android.injected.signing.key.alias": "subida",
    "ORG_GRADLE_PROJECT_android.injected.signing.key.password": "secreta",
  });
});

test("el build de Android sale solo para la arquitectura del dispositivo", () => {
  assert.equal(arquitectura("arm64-v8a\n"), "arm64-v8a");
  assert.equal(arquitectura("x86_64"), "x86_64");
  assert.throws(() => arquitectura(""), /desconocida: \(vacía\)/);
  assert.throws(() => arquitectura("mips"), /desconocida: mips/);
});

test("apksigner sale de la versión más nueva de build-tools", () => {
  assert.equal(ultimaVersion(["36.0.0", "37.0.0", "9.0.0"]), "37.0.0");
  assert.equal(ultimaVersion(["35.0.1", "35.0.0", "35.0.10"]), "35.0.10");
  assert.equal(ultimaVersion(["37.0.0-rc1", ".DS_Store", "36.1.0"]), "36.1.0");
  assert.equal(ultimaVersion([]), undefined);
});

test("la huella del APK y la de la clave se comparan en el mismo formato", () => {
  const hex = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
  const conPuntos = conDosPuntos(hex);
  assert.equal(conPuntos, "A1:B2:C3:D4:E5:F6:07:18:29:3A:4B:5C:6D:7E:8F:90:A1:B2:C3:D4:E5:F6:07:18:29:3A:4B:5C:6D:7E:8F:90");
  const deApksigner = huellaDeApksigner([
    "Signer #1 certificate DN: CN=El Truco, O=El Truco, C=UY",
    `Signer #1 certificate SHA-256 digest: ${hex}`,
    "Signer #1 certificate SHA-1 digest: 0011223344556677889900112233445566778899",
  ].join("\n"));
  const deKeytool = huellaDeKeytool([
    "Alias name: subida",
    "Certificate fingerprints:",
    "\t SHA1: 00:11:22:33:44:55:66:77:88:99:00:11:22:33:44:55:66:77:88:99",
    `\t SHA256: ${conPuntos}`,
  ].join("\n"));
  const deApksigner37 = huellaDeApksigner([
    "V2 Signer: certificate DN: CN=El Truco, O=El Truco, C=UY",
    `V2 Signer: certificate SHA-256 digest: ${hex}`,
    "V2 Signer: certificate SHA-1 digest: 0011223344556677889900112233445566778899",
  ].join("\n"));
  assert.equal(deApksigner, conPuntos);
  assert.equal(deApksigner37, conPuntos);
  assert.equal(deKeytool, conPuntos);
  assert.equal(huellaDeApksigner("DOES NOT VERIFY"), undefined);
  assert.equal(huellaDeKeytool("keytool error"), undefined);
});

test("adb pide desinstalar si la app instalada tiene otra firma o un build mayor", () => {
  assert.ok(hayQueDesinstalar("Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package co.eltru.app signatures do not match newer version]"));
  assert.ok(hayQueDesinstalar("Failure [INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected]"));
  assert.ok(!hayQueDesinstalar("Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]"));
  assert.ok(!hayQueDesinstalar("Success"));
});

test("el APK guardado lleva la versión y el número de build", () => {
  assert.equal(nombreDelApk("0.1.0", 1234), "el-truco-0.1.0-1234.apk");
});

test("devicectl dice qué build del iPhone está instalado y en qué carpeta", () => {
  const lista = { result: { apps: [
    { bundleIdentifier: "com.otra.app", bundleVersion: "9", url: "file:///private/var/containers/Bundle/Application/AAA/Otra.app/" },
    { bundleIdentifier: "co.eltru.app", bundleVersion: "420", url: "file:///private/var/containers/Bundle/Application/5D23/ElTruco.app/" },
  ] } };
  assert.deepEqual(appDeDevicectl(lista, "co.eltru.app"),
    { version: "420", ubicacion: "file:///private/var/containers/Bundle/Application/5D23/ElTruco.app/" });
  assert.equal(appDeDevicectl({ result: { apps: [] } }, "co.eltru.app"), undefined);
  assert.equal(appDeDevicectl({}, "co.eltru.app"), undefined);
});
