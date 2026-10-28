/**
 * Ids kommen aus dem Netz, nicht aus der Tabelle.
 *
 * Ohne diese Pruefung landet ein beliebiger String in `.eq("id", …)` und Postgres
 * antwortet mit `22P02 invalid input syntax for type uuid` — beim Nutzer als
 * "Bitte erneut versuchen", was hier schlicht falsch waere.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/**
 * Die Auswahl aus der Rechnungsliste — so viele, wie eine Seite zeigen kann,
 * mit Luft. Mehr ist kein Bedienfehler mehr, sondern ein gebauter Aufruf.
 */
export const MAX_SELECTION = 500;

/**
 * Argument einer Server Action → gueltige, eindeutige Ids.
 *
 * Server Actions sind oeffentliche Endpunkte; die Typangabe `string[]` gilt nur
 * fuer die eigene UI. Ein manipulierter Aufruf mit einem Nicht-Array lief
 * vorher in `ids.filter(...)` und endete als 500er (Review 02.10.2026, N3).
 */
export function selectedIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_SELECTION) return [];
  return [...new Set(value.filter(isUuid).map((id) => id.toLowerCase()))];
}
