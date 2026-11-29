// Corre dentro de la API de check:stack con una base nueva: migra publicaciones como las del VPS a los nombres
// por generación (#487) y comprueba el disparador que nombra las activaciones nuevas.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import pg from "pg";
import { migrate } from "./migrate.ts";

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const nombre = "nombres_" + randomUUID().replaceAll("-", "");
const url = new URL(process.env.DATABASE_URL);
url.pathname = "/" + nombre;
await admin.query("CREATE DATABASE " + nombre);
const db = new pg.Client({ connectionString: url.href });
try {
  await db.connect();
  const migraciones = new URL("./migrations/", import.meta.url);
  await db.query("CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz DEFAULT now())");
  for (const archivo of (await readdir(migraciones)).sort().filter(f => f.endsWith(".sql") && f < "032")) {
    await db.query(await readFile(new URL(archivo, migraciones), "utf8"));
    await db.query("INSERT INTO schema_migrations(name) VALUES ($1)", [archivo]);
  }

  // Las publicaciones del VPS el 28 de noviembre de 2026; las de Ceibo las siembra la 016 sin artefacto.
  const previas = [
    ["2", "duel", 2, "Duelo 2", "truco-residual-duel-odds-interactions-v1"],
    ["3", "duel", 3, "Duelo 3", "truco-regularized-v1"],
    ["4", "pairs", 2, "Parejas 2", "truco-residual-selfplay-v1"],
    ["5", "pairs-private-senas", 2, "Parejas con señas 2", "truco-residual-selfplay-v1"],
    ["6", "pairs-pie", 1, "Parejas al pie 1", "truco-regularized-v1"],
    ["7", "triples-pie", 1, "Tercetos al pie 1", "truco-regularized-v1"],
    ["8", "pairs-senas", 1, "Parejas con señas públicas 1", "experimental"],
  ];
  for (const [digito, formato, edicion, previo, kind] of previas) {
    const pin = digito.repeat(64);
    await db.query("INSERT INTO juego.artefactos VALUES ($1,$2,$3)", [pin, formato, { kind }]);
    await db.query(`INSERT INTO juego.publicaciones_modelo (pin, formato, edicion, nombre, publicada_el)
      VALUES ($1,$2,$3,$4,DATE '2026-11-23')`, [pin, formato, edicion, previo]);
  }

  const pool = new pg.Pool({ connectionString: url.href });
  try { await migrate(pool); await migrate(pool); } finally { await pool.end(); }

  const publicaciones = async () => (await db.query(`SELECT left(pin, 1) AS pin, nombre, generacion, revision,
    publicada_el::text AS fecha FROM juego.publicaciones_modelo ORDER BY formato, edicion`)).rows;
  assert.deepEqual((await publicaciones()).map(p => [p.pin, p.nombre, p.generacion, p.revision]), [
    ["d", "Ceibo · D1.0", 1, 0],
    ["2", "Coronilla · D2.0", 2, 0],
    ["3", "Ibirapitá · D3.0", 3, 0],
    ["6", "Ceibo · PN1.0", 1, 0],
    ["4", "Ceibo · PN1.1", 1, 1],
    ["6", "Ibirapitá · P3.0", 3, 0],
    ["d", "Ceibo · PS1.0", 1, 0],
    ["5", "Ceibo · PS1.1", 1, 1],
    ["8", "Parejas con señas públicas 1", null, null],
    ["7", "Ibirapitá · T3.0", 3, 0],
  ]);
  const fechas = new Map((await publicaciones()).map(p => [p.nombre, p.fecha]));
  assert.equal(fechas.get("Ceibo · D1.0"), "2026-11-20");
  assert.equal(fechas.get("Coronilla · D2.0"), "2026-11-23");

  const publicacion = async pin => (await db.query(
    "SELECT nombre, publicada_el::text AS fecha FROM juego.publicaciones_modelo WHERE pin=$1", [pin])).rows[0];
  const activar = pin => db.query(`INSERT INTO juego.activaciones VALUES ('duel',$1)
    ON CONFLICT (formato) DO UPDATE SET pin=excluded.pin`, [pin]);

  // Un reentrenamiento del mismo método suma una revisión.
  const nuevo = "9".repeat(64);
  await db.query("INSERT INTO juego.artefactos VALUES ($1,'duel',$2)", [nuevo, { kind: "truco-regularized-v1" }]);
  await activar(nuevo);
  assert.equal((await publicacion(nuevo)).nombre, "Ibirapitá · D3.1");

  // Un método sin apodo no se activa ni deja una publicación a medias.
  const desconocido = "a".repeat(64);
  await db.query("INSERT INTO juego.artefactos VALUES ($1,'duel',$2)", [desconocido, { kind: "metodo-nuevo-v1" }]);
  await assert.rejects(activar(desconocido), /no tiene generación/);
  assert.equal(await publicacion(desconocido), undefined);
  assert.equal((await db.query("SELECT pin FROM juego.activaciones WHERE formato='duel'")).rows[0].pin, nuevo);

  // Los artefactos de duelo sin kind se reconocen por su esquema.
  const sinKind = "b".repeat(64);
  await db.query("INSERT INTO juego.artefactos VALUES ($1,'duel',$2)", [sinKind, { schema: "duel-external-local-v1" }]);
  await assert.rejects(activar(sinKind), /«duel-external-local-v1» no tiene generación/);

  // Volver a un modelo publicado conserva su nombre y su fecha.
  await activar("2".repeat(64));
  assert.deepEqual(await publicacion("2".repeat(64)), { nombre: "Coronilla · D2.0", fecha: "2026-11-23" });

  // policyctl generacion: la generación 0 es de los bots escritos a mano, y un apodo con espacios o con el acento
  // descompuesto es el mismo apodo.
  const policyctl = (...args) => execFileSync(process.execPath, ["policyctl.ts", ...args],
    { encoding: "utf8", stdio: "pipe", env: { ...process.env, DATABASE_URL: url.href } }).trim();
  assert.throws(() => policyctl("generacion", "Clásico", "metodo-nuevo-v1"), /bots escritos a mano/);
  await assert.rejects(db.query("INSERT INTO juego.tipos_modelo VALUES ('otro-v1', 0)"), { code: "23514" });
  assert.equal(policyctl("generacion", " Ibirapita\u0301 ", "truco-regularized-v2"), "Ibirapitá = generación 3");
  assert.equal(policyctl("generacion", "Nuevo", "metodo-nuevo-v1"), "Nuevo = generación nueva 4");

  // Las letras de la base coinciden con las del código compartido.
  const { letraDeClave } = await import("@eltruco/cliente/modelos.ts");
  for (const [clave, letra] of Object.entries(letraDeClave))
    assert.equal((await db.query("SELECT juego.letra_modelo($1) AS letra", [clave])).rows[0].letra, letra, clave);
  console.log("Nombres por generación migrados; revisiones, rechazo sin apodo, reactivación y letras comprobados.");
} finally {
  await db.end();
  try { await admin.query("DROP DATABASE " + nombre); } finally { await admin.end(); }
}
