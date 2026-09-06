import { describe, expect, test } from "vitest";

import { serviceDateHint, SERVICE_DATE_AHEAD_HINT } from "@/lib/invoice/hints";

/**
 * Unverbindliche Hinweise am Entwurf — hier: das Leistungsdatum in der Zukunft.
 *
 * Warum ein Hinweis und kein Riegel (Frage vom 04.09.2026): BT-72 ist in
 * EN 16931 optional, das KoSIT-Schematron prueft den Zeitbezug nicht, und es
 * gibt legitime Faelle — Voraus- und Anzahlungsrechnungen, Miete oder Wartung
 * im Voraus. Ein Block waere eine Hauserfindung und wuerde sie unmoeglich
 * machen. Was bleibt, ist der haeufigste echte Fehler: der Vertipper im
 * Jahr oder Monat, der sonst erst auffaellt, wenn der Beleg unveraenderbar ist.
 *
 * Die harte Grenze bleibt daneben bestehen und gehoert nicht hierher:
 * `serviceDateSchema` weist alles ab, was weiter als das Folgejahr voraus
 * liegt (`draft/schema.ts`). Dieser Hinweis fuellt den Bereich davor.
 *
 * Grundsatz fuer alle Faelle unten: Der Hinweis ist **keine zweite Auslegung
 * der Feldvalidierung**. Was kein gueltiges Datum ist, meldet das Feld selbst —
 * hier schweigt er dann, statt eine zweite Meldung danebenzustellen.
 */
describe("serviceDateHint", () => {
  test("meldet sich, wenn das Leistungsdatum nach dem Rechnungsdatum liegt", () => {
    expect(serviceDateHint("2026-09-04", "2026-09-05")).toBe(SERVICE_DATE_AHEAD_HINT);
  });

  test("schweigt, wenn beide Daten gleich sind — der Regelfall", () => {
    expect(serviceDateHint("2026-09-04", "2026-09-04")).toBeNull();
  });

  test("schweigt bei einer nachberechneten Leistung in der Vergangenheit", () => {
    expect(serviceDateHint("2026-09-04", "2026-07-20")).toBeNull();
  });

  test("schweigt ohne Leistungsdatum — das Feld ist optional (BT-72)", () => {
    expect(serviceDateHint("2026-09-04", "")).toBeNull();
    expect(serviceDateHint("2026-09-04", null)).toBeNull();
  });

  test("schweigt ohne Rechnungsdatum — ohne Bezugspunkt gibt es nichts zu vergleichen", () => {
    expect(serviceDateHint("", "2027-01-01")).toBeNull();
    expect(serviceDateHint(null, "2027-01-01")).toBeNull();
  });

  test("schweigt bei unvollstaendiger Eingabe, statt beim Tippen aufzublitzen", () => {
    // Ein `type="date"`-Feld liefert waehrend der Eingabe Teilwerte.
    expect(serviceDateHint("2026-09-04", "2026-09")).toBeNull();
    expect(serviceDateHint("2026-09-04", "0002-01-01")).toBeNull();
  });

  test("schweigt bei einem Datum, das es nicht gibt — das meldet die Feldvalidierung", () => {
    expect(serviceDateHint("2026-09-04", "2026-02-30")).toBeNull();
    expect(serviceDateHint("2026-09-04", "2026-13-01")).toBeNull();
    expect(serviceDateHint("2026-02-30", "2027-01-01")).toBeNull();
  });

  test("greift auch am Jahreswechsel und ueber die Monatsgrenze", () => {
    expect(serviceDateHint("2026-12-31", "2027-01-01")).toBe(SERVICE_DATE_AHEAD_HINT);
    expect(serviceDateHint("2026-01-31", "2026-02-01")).toBe(SERVICE_DATE_AHEAD_HINT);
    // Gegenprobe zur reinen Zeichenkettenordnung: kleinerer Tag, groesserer Monat.
    expect(serviceDateHint("2026-09-30", "2026-10-01")).toBe(SERVICE_DATE_AHEAD_HINT);
  });

  test("nennt den Grund, statt nur zu warnen", () => {
    // Der Text traegt die Entscheidung: Vorausrechnung ist zulaessig, deshalb
    // ist das hier eine Rueckfrage und keine Fehlermeldung.
    expect(SERVICE_DATE_AHEAD_HINT).toMatch(/Vorausrechnung/);
  });
});
