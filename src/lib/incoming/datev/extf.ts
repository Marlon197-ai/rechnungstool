import type { BookingBatchWriter } from "@/lib/incoming/datev/types";

/**
 * Schreiber fuer den DATEV-Buchungsstapel (Spec 22) — **noch nicht gebaut**.
 *
 * Spec 22 verlangt, dass Header-Aufbau, Feldreihenfolge, Pflichtfelder,
 * Zeichenkodierung, Trenn- und Dezimalzeichen, Datumsformat und die
 * Belegverknuepfung aus der **offiziellen DATEV-Entwicklerdokumentation**
 * stammen, mit Quelle und Formatversion im Kommentar — nichts aus dem
 * Gedaechtnis. Bei der Umsetzung (04.10.2026) waren developer.datev.de,
 * datev.de und apps.datev.de von der Egress-Policy der Umgebung gesperrt; nur
 * Sekundaerquellen (Blogs) waren erreichbar, und die genuegen nicht.
 *
 * Solange hier `null` steht, ist der Export gesperrt: Route und Seite melden
 * es, und `runDatevExport` bricht vor jedem Schreibzugriff ab. Alles andere —
 * Buchungszeilen, Paket, Ablage, Exportlauf — ist gebaut und getestet und
 * nimmt den Schreiber ueber `BookingBatchWriter` entgegen.
 *
 * Zu klaeren beim Bauen (aus der Formatquelle): Header und Spaltenzeile,
 * Kodierung von Betrag und Soll/Haben, Konto/Gegenkonto, BU-Schluessel-Feld,
 * Belegdatum und Belegfeld 1, Buchungstext (Laenge, Zeichensatz), Beleglink
 * bzw. Belegverzeichnis (`document.xml`?), Formel-Praefixe entschaerfen.
 */
export const EXTF_WRITER: BookingBatchWriter | null = null;
