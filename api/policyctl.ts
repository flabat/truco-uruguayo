import {readFileSync} from "node:fs";
import pg from "pg";
import type { Asiento } from "@eltruco/motor/reparto.ts";
import { supportedFormats, seatsFor, type Format } from "../training/contracts/index.ts";
import { incumbent } from "../training/seat/index.ts";
import { artifactPin, openActor } from "./actor-registry.ts";
import { politicaPie } from "@eltruco/motor/bot-pie.ts";
import { politicaPieParejas } from "@eltruco/motor/modelo-pie.ts";
import { abrirPoliticaPie, esFormatoPie, formatosPie } from "./politica-pie.ts";

const [command, rawFormat, pin] = process.argv.slice(2);
const format = rawFormat as Format;
// Las claves al pie (pairs-pie, triples-pie) registran actores aprendidos que las mesas al pie usan en lugar de la política fija.
const alPie = esFormatoPie(rawFormat);
if (command !== "generacion" && !alPie && !supportedFormats.includes(format)) {
  throw new Error("Formato desconocido. Disponibles: " + [...supportedFormats, ...Object.keys(formatosPie)].join(", "));
}
const pool = new pg.Pool({connectionString: process.env.DATABASE_URL});
try {
  if (command === "register") {
    const artifact = JSON.parse(readFileSync(0, "utf8"));
    if (alPie) abrirPoliticaPie(artifact, rawFormat);
    else for (let seat = 0; seat < seatsFor(format); seat++) openActor(artifact, format, seat as Asiento);
    const pin = artifactPin(artifact);
    await pool.query("INSERT INTO juego.artefactos VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [pin, rawFormat, JSON.stringify(artifact)]);
    console.log(pin);
  } else if (command === "activate") {
    const selected = await pool.query(`INSERT INTO juego.activaciones SELECT formato,pin FROM juego.artefactos
      WHERE formato=$1 AND pin=$2 ON CONFLICT (formato) DO UPDATE SET pin=excluded.pin RETURNING pin`, [rawFormat, pin]);
    if (!selected.rowCount) throw new Error("El registro no contiene ese actor para el formato.");
    console.log(pin);
  } else if (command === "rollback") {
    await pool.query("DELETE FROM juego.activaciones WHERE formato=$1", [rawFormat]);
    console.log(rawFormat === "pairs-pie" ? politicaPieParejas : rawFormat === "triples-pie" ? politicaPie : incumbent.id);
  } else if (command === "generacion") {
    // Los modelos se nombran por la generación de su tipo (#487): un tipo nuevo necesita un apodo antes de activarse.
    // Un apodo pegado con el acento descompuesto o con espacios es el mismo apodo.
    const apodo = rawFormat?.normalize("NFC").trim(), tipo = pin?.trim();
    if (!apodo || !tipo) throw new Error("Usá generacion <apodo> <tipo>.");
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("LOCK TABLE juego.generaciones_modelo IN SHARE ROW EXCLUSIVE MODE");
      const existente = (await db.query("SELECT numero FROM juego.generaciones_modelo WHERE apodo=$1", [apodo])).rows[0];
      if (existente?.numero === 0) throw new Error("La generación 0 (Clásico) es la de los bots escritos a mano.");
      const numero: number = existente?.numero ?? (await db.query(`INSERT INTO juego.generaciones_modelo
        SELECT coalesce(max(numero), -1) + 1, $1 FROM juego.generaciones_modelo RETURNING numero`, [apodo])).rows[0].numero;
      await db.query("INSERT INTO juego.tipos_modelo VALUES ($1,$2) ON CONFLICT (tipo) DO NOTHING", [tipo, numero]);
      const { rows: [actual] } = await db.query(`SELECT g.numero, g.apodo FROM juego.tipos_modelo t
        JOIN juego.generaciones_modelo g ON g.numero = t.generacion WHERE t.tipo=$1`, [tipo]);
      if (actual.numero !== numero) throw new Error(`El tipo ${tipo} ya pertenece a la generación ${actual.numero} (${actual.apodo}).`);
      await db.query("COMMIT");
      console.log(`${apodo} = generación ${existente ? "" : "nueva "}${numero}`);
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally { db.release(); }
  } else throw new Error("Usá register, activate, rollback o generacion.");
} finally { await pool.end(); }
