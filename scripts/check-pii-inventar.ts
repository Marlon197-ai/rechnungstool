/**
 * Abgleich des PII-Inventars: Dokument gegen Migration (Spec 14).
 *
 *   npx tsx scripts/check-pii-inventar.ts
 *
 * Es gibt zwei Fassungen desselben Inventars, und beide werden gebraucht:
 * `private.pii_inventory` ist die maschinenlesbare, gegen die der Drift-Test
 * laeuft (`supabase/tests/14-pii-inventar.test.sql`), `references/pii-inventar.md`
 * die menschliche mit Begruendung. Zwei Fassungen heisst zwei Gelegenheiten
 * auseinanderzulaufen — genau die Sorte stiller Drift, gegen die Spec 14
 * ueberhaupt gebaut ist.
 *
 * Verglichen wird das Dokument gegen die **Migrationen**, nicht gegen die
 * laufende Datenbank: `private` ist nicht ueber PostgREST erreichbar (und soll
 * es nicht sein, `learning.md` 23.07.2026). Die Kette bleibt trotzdem
 * geschlossen — die Migration hat die Tabelle gefuellt, und der Drift-Test
 * misst die Tabelle gegen das Schema.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const MIGRATIONS_DIR = "supabase/migrations";
const DOCUMENT = "references/pii-inventar.md";

type Row = {
  schema: string;
  table: string;
  column: string;
  classification: string;
  basis: string;
};

const key = (r: Row) => `${r.schema}.${r.table}.${r.column}`;

/**
 * Ende der Anweisung, die bei `from` beginnt.
 *
 * Nicht `indexOf(";")`: Begruendungen enthalten Semikolons ("Anschrift des
 * Verkaeufers; wird geleert"), und ein naiver Schnitt endet dann mitten im
 * ersten Tupel — der Parser haette dann nichts gefunden und geschwiegen.
 */
function statementEnd(sql: string, from: number, file: string): number {
  let inString = false;

  for (let i = from; i < sql.length; i += 1) {
    const c = sql[i];

    if (inString) {
      if (c !== "'") continue;
      // '' ist ein Apostroph im Wert, kein Stringende.
      if (sql[i + 1] === "'") i += 1;
      else inString = false;
      continue;
    }

    if (c === "'") inString = true;
    else if (c === ";") return i;
  }

  throw new Error(`${file}: insert into private.pii_inventory ohne abschliessendes ;`);
}

/**
 * Liest die Inventar-Zeilen aus allen Migrationen.
 *
 * Bewusst streng: Was der Parser nicht versteht, meldet er, statt es zu
 * ueberspringen. Eine stillschweigend ignorierte Zeile waere hier dasselbe wie
 * eine fehlende Klassifikation.
 */
function rowsFromMigrations(): Row[] {
  const rows: Row[] = [];

  for (const file of readdirSync(MIGRATIONS_DIR).sort()) {
    if (!file.endsWith(".sql")) continue;

    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    let start = sql.indexOf("insert into private.pii_inventory");

    while (start !== -1) {
      const valuesAt = sql.indexOf("values", start);
      if (valuesAt === -1) throw new Error(`${file}: insert into private.pii_inventory ohne values`);

      const body = sql.slice(valuesAt + "values".length, statementEnd(sql, valuesAt, file));

      // Fuenf einfach gequotete Werte je Tupel; '' ist ein Apostroph im Wert.
      const tuple = /\(\s*((?:'(?:[^']|'')*'\s*,\s*){4}'(?:[^']|'')*')\s*\)/g;
      let match: RegExpExecArray | null;
      let found = 0;

      while ((match = tuple.exec(body)) !== null) {
        const parts = match[1].split(/'\s*,\s*'/).map((p, i, all) => {
          const raw = i === 0 ? p.slice(1) : i === all.length - 1 ? p.slice(0, -1) : p;
          return raw.replace(/''/g, "'");
        });

        if (parts.length !== 5) throw new Error(`${file}: Tupel mit ${parts.length} Werten`);

        rows.push({
          schema: parts[0],
          table: parts[1],
          column: parts[2],
          classification: parts[3],
          basis: parts[4],
        });
        found += 1;
      }

      if (found === 0) throw new Error(`${file}: insert gefunden, aber kein Tupel gelesen`);

      start = sql.indexOf("insert into private.pii_inventory", valuesAt);
    }
  }

  return rows;
}

/**
 * Liest die Inventar-Zeilen aus dem Dokument.
 *
 * Gelesen werden ausschliesslich Abschnitte der Form "## `schema.table`" —
 * die erklaerenden Tabellen am Anfang (Klassen, Artefakte) haben zwei Spalten
 * und liegen ausserhalb jedes solchen Abschnitts.
 */
function rowsFromDocument(): Row[] {
  const rows: Row[] = [];
  let current: { schema: string; table: string } | null = null;

  for (const line of readFileSync(DOCUMENT, "utf8").split(/\r?\n/)) {
    const heading = /^##\s+`([a-z_]+)\.([a-z_]+)`\s*$/.exec(line);
    if (heading) {
      current = { schema: heading[1], table: heading[2] };
      continue;
    }
    if (/^##\s/.test(line)) {
      current = null;
      continue;
    }
    if (!current) continue;

    const cells = /^\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*(.+?)\s*\|\s*$/.exec(line);
    if (!cells) continue;

    rows.push({
      schema: current.schema,
      table: current.table,
      column: cells[1],
      classification: cells[2],
      basis: cells[3],
    });
  }

  return rows;
}

function main(): void {
  const migration = rowsFromMigrations();
  const document = rowsFromDocument();

  console.log(`Migrationen: ${migration.length} Zeilen`);
  console.log(`Dokument:    ${document.length} Zeilen`);

  const byKey = new Map(migration.map((r) => [key(r), r]));
  const problems: string[] = [];

  for (const doc of document) {
    const mig = byKey.get(key(doc));
    if (!mig) {
      problems.push(`nur im Dokument: ${key(doc)}`);
      continue;
    }
    if (mig.classification !== doc.classification) {
      problems.push(
        `${key(doc)}: Klassifikation "${doc.classification}" im Dokument, "${mig.classification}" in der Migration`,
      );
    }
    if (mig.basis !== doc.basis) {
      problems.push(`${key(doc)}: Begruendung weicht ab`);
    }
    byKey.delete(key(doc));
  }

  for (const rest of byKey.keys()) problems.push(`nur in der Migration: ${rest}`);

  if (problems.length > 0) {
    console.log("");
    for (const p of problems) console.log(`  FEHLT ${p}`);
    console.log(`\n${problems.length} Abweichung(en) — Dokument und Inventar laufen auseinander.`);
    process.exit(1);
  }

  console.log("\nOK — Dokument und Inventar sind deckungsgleich.");
}

main();
