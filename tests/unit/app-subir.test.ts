import assert from "node:assert/strict";
import test from "node:test";
import {
  autenticacionXcodebuild, leerClaveAppStoreConnect, rutasDeAppStoreConnect, carpetaIos, leerArgumentos, motivoParaNoSubir, nombreDelAab, opcionesDeExportacion, problemasDelPerfil,
} from "../../scripts/app-subir-opciones.ts";

test("app:subir lee la plataforma y --prueba", () => {
  assert.deepEqual(leerArgumentos(["ios"]), { plataforma: "ios", prueba: false });
  assert.deepEqual(leerArgumentos(["--prueba", "android"]), { plataforma: "android", prueba: true });
  assert.throws(() => leerArgumentos([]), /Falta la plataforma/);
  assert.throws(() => leerArgumentos(["ios", "android"]), /una sola plataforma/);
  assert.throws(() => leerArgumentos(["ios", "--dispositivo", "x"]), /Argumento desconocido: --dispositivo/);
});

test("solo se sube desde un commit de main sin cambios locales", () => {
  assert.equal(motivoParaNoSubir({ cambios: false, enMain: true }), undefined);
  assert.match(motivoParaNoSubir({ cambios: true, enMain: true }) ?? "", /cambios sin guardar/);
  assert.match(motivoParaNoSubir({ cambios: false, enMain: false }) ?? "", /no está en origin\/main/);
});

test("las opciones de exportación firman para App Store Connect y suben o exportan", () => {
  const subir = opcionesDeExportacion({ equipo: "3RG2P6A4P4", subir: true });
  assert.match(subir, /<key>method<\/key>\s*<string>app-store-connect<\/string>/);
  assert.match(subir, /<key>destination<\/key>\s*<string>upload<\/string>/);
  assert.match(subir, /<key>teamID<\/key>\s*<string>3RG2P6A4P4<\/string>/);
  assert.match(subir, /<key>signingStyle<\/key>\s*<string>automatic<\/string>/);
  assert.match(subir, /<key>manageAppVersionAndBuildNumber<\/key>\s*<false\/>/);
  assert.match(opcionesDeExportacion({ equipo: "3RG2P6A4P4", subir: false }), /<key>destination<\/key>\s*<string>export<\/string>/);
  assert.throws(() => opcionesDeExportacion({ equipo: "3RG2<P6A4", subir: true }), /Team ID/);
});

test("el perfil del .ipa tiene que ser de App Store y del equipo de app.json", () => {
  const deTienda = {
    Name: "iOS Team Store Provisioning Profile: co.eltru.app",
    TeamIdentifier: ["3RG2P6A4P4"],
    Entitlements: { "get-task-allow": false, "com.apple.developer.associated-domains": "*" },
  };
  assert.deepEqual(problemasDelPerfil(deTienda, "3RG2P6A4P4"), []);
  assert.deepEqual(problemasDelPerfil({ ...deTienda, Entitlements: { ...deTienda.Entitlements, "com.apple.developer.associated-domains": ["applinks:eltru.co"] } }, "3RG2P6A4P4"), []);
  const deDesarrollo = {
    TeamIdentifier: ["OTRO123456"],
    ProvisionedDevices: ["00008140-001639AA3ABB001C"],
    Entitlements: { "get-task-allow": true },
  };
  assert.deepEqual(problemasDelPerfil(deDesarrollo, "3RG2P6A4P4"), [
    "es de desarrollo o ad hoc: lista dispositivos",
    "no es del equipo 3RG2P6A4P4",
    "permite el depurador (get-task-allow)",
    "no tiene el dominio asociado applinks:eltru.co",
  ]);
});

test("los builds para las tiendas quedan en la caché con su versión y número", () => {
  assert.equal(carpetaIos("/c", "0.1.0", 430), "/c/release/ios/0.1.0-430");
  assert.equal(nombreDelAab("0.1.0", 430), "el-truco-0.1.0-430.aab");
});

test("la clave de App Store Connect sale de ~/.config/truco/apple y llega a xcodebuild", () => {
  const texto = "# App Store Connect API\nKEY_ID=AB12CD34EF\nISSUER_ID=69a6de7e-1234-47e3-e053-5b8c7c11a4d1\n";
  const clave = leerClaveAppStoreConnect(texto, "/c");
  assert.deepEqual(clave, { ruta: "/c/apple/AuthKey_AB12CD34EF.p8", id: "AB12CD34EF", emisor: "69a6de7e-1234-47e3-e053-5b8c7c11a4d1" });
  assert.equal(rutasDeAppStoreConnect("/c").propiedades, "/c/apple/app-store-connect.properties");
  assert.deepEqual(autenticacionXcodebuild(clave), [
    "-authenticationKeyPath", "/c/apple/AuthKey_AB12CD34EF.p8", "-authenticationKeyID", "AB12CD34EF",
    "-authenticationKeyIssuerID", "69a6de7e-1234-47e3-e053-5b8c7c11a4d1",
  ]);
  assert.deepEqual(autenticacionXcodebuild(undefined), []);
  assert.throws(() => leerClaveAppStoreConnect("KEY_ID=corto\nISSUER_ID=69a6de7e-1234-47e3-e053-5b8c7c11a4d1", "/c"), /KEY_ID/);
  assert.throws(() => leerClaveAppStoreConnect("KEY_ID=AB12CD34EF\n", "/c"), /ISSUER_ID/);
});
