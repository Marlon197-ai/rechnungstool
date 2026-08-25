/**
 * Schreibt das fertige Upsert fuer `private.gate_secrets` nach `out/gate-secret.sql`.
 *
 *   npx tsx scripts/dbg-write-gate-sql.ts
 *
 * Hintergrund: `.env` traegt seit dem 23.08.2026 ein `FINALIZE_GATE_SECRET`,
 * das **nicht** dem Wert in `private.gate_secrets` ('finalize') entspricht —
 * deshalb weist das Gate jeden `finalize_invoice`-Aufruf ab (42501), und der
 * Spec-08-E2E-Lauf kommt nicht los. Angeglichen wird die DB an `.env`, nicht
 * umgekehrt: Der Serverprozess liest `.env`, und die Datei ist fuer den Agenten
 * gesperrt.
 *
 * Das Skript laedt `.env` zur Laufzeit (erlaubt, siehe `scripts/load-env.ts`)
 * und legt das Statement in einer Datei ab. Auf stdout geht **kein** Wert —
 * weder ganz noch als Ausschnitt oder Hash (rules/security.md).
 *
 * `out/` ist per `.gitignore` ausgeschlossen. Die Datei ist trotzdem eine
 * zweite Kopie des Secrets auf der Platte: nach dem Lauf loeschen, zusammen mit
 * diesem Wegwerf-Skript.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { loadEnv } from "./load-env";

loadEnv();

const secret = process.env.FINALIZE_GATE_SECRET;

if (secret === undefined || secret.trim() === "") {
  console.error("FINALIZE_GATE_SECRET fehlt in .env — nichts zu schreiben.");
  process.exit(1);
}

if (secret !== secret.trim() || /[\r\n]/.test(secret)) {
  console.error("FINALIZE_GATE_SECRET traegt Whitespace oder Zeilenumbrueche — bitte erst in .env bereinigen.");
  process.exit(1);
}

if (secret.length < 32) {
  console.error(`FINALIZE_GATE_SECRET ist ${secret.length} Zeichen lang; der CHECK verlangt mindestens 32.`);
  process.exit(1);
}

// Postgres-Literal: einfache Anfuehrungszeichen verdoppeln.
const literal = secret.replace(/'/g, "''");

const sql = `-- Spec 08 — Gate-Secret angleichen (erzeugt von scripts/dbg-write-gate-sql.ts)
--
-- Im Supabase-Studio-SQL-Editor ausfuehren. Setzt die Zeile 'finalize' in
-- private.gate_secrets auf den Wert, den der Dev-Server ohnehin aus .env liest.
-- Danach passiert finalize_invoice/cancel_invoice das Gate.
--
-- ACHTUNG: Diese Datei enthaelt das Secret im Klartext. Nach dem Ausfuehren
-- loeschen.

insert into private.gate_secrets (name, secret)
values ('finalize', '${literal}')
on conflict (name) do update
  set secret = excluded.secret,
      updated_at = now();

-- Gegenprobe (verraet den Wert nicht):
select name, length(secret) as laenge, updated_at
from private.gate_secrets
where name = 'finalize';
`;

mkdirSync("out", { recursive: true });
const target = resolve("out", "gate-secret.sql");
writeFileSync(target, sql, "utf8");

console.log(`Geschrieben: ${target}`);
console.log(`Statement fuer private.gate_secrets ('finalize'), Wertlaenge ${secret.length} Zeichen.`);
console.log("Im Studio-SQL-Editor ausfuehren, danach die Datei loeschen.");
