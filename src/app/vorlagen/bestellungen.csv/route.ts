import { CSV_TEMPLATE } from "@/lib/incoming/po-source/csv";

/**
 * Vorlage fuer den Bestellimport (Spec 21) — oeffentlich wie die
 * Markdown-Vorlage (`/vorlagen` im Proxy): Sie enthaelt nur Beispielwerte.
 * Mit BOM, damit Excel die Umlaute als UTF-8 erkennt.
 */
export const runtime = "nodejs";

export function GET() {
  return new Response("﻿" + CSV_TEMPLATE, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="bestellungen-vorlage.csv"',
      "Cache-Control": "public, max-age=3600",
    },
  });
}
