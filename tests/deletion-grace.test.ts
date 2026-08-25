import { describe, expect, test } from "vitest";

import {
  DELETION_STATUS_PATH,
  GRACE_DAYS,
  daysUntil,
  isAllowedDuringGrace,
} from "@/lib/account/grace";

/**
 * Die Karenz-Helfer aus Spec 14.
 *
 * Beide Funktionen entscheiden ueber etwas, das man einer Oberflaeche nicht
 * ansieht: `isAllowedDuringGrace` ist die Liste dessen, was ein gesperrtes
 * Konto noch erreichen darf, `daysUntil` die Restzeit, die dem Nutzer als
 * Zusage angezeigt wird. Ein Fehler in der einen oeffnet eine Route, ein
 * Fehler in der anderen verspricht eine Frist, die es nicht gibt.
 */

describe("isAllowedDuringGrace", () => {
  test("laesst die Statusseite und ihre Unterpfade durch", () => {
    expect(isAllowedDuringGrace(DELETION_STATUS_PATH)).toBe(true);
    expect(isAllowedDuringGrace(`${DELETION_STATUS_PATH}/status`)).toBe(true);
  });

  test("sperrt jede andere App-Route", () => {
    for (const pfad of [
      "/dashboard",
      "/rechnungen",
      "/rechnungen/neu",
      "/umsatz",
      "/stammdaten",
      "/import",
      "/konto",
      "/api/invoices/export",
    ]) {
      expect(isAllowedDuringGrace(pfad)).toBe(false);
    }
  });

  /**
   * Der Praefix-Vergleich darf nicht auf einer Zeichenkette haengenbleiben:
   * `/konto/loeschungXY` ist eine andere Route und muss gesperrt sein.
   */
  test("erkennt einen angehaengten Pfad nicht als Unterpfad", () => {
    expect(isAllowedDuringGrace(`${DELETION_STATUS_PATH}-alt`)).toBe(false);
    expect(isAllowedDuringGrace(`${DELETION_STATUS_PATH}xyz`)).toBe(false);
  });
});

describe("daysUntil", () => {
  const jetzt = new Date("2026-08-13T12:00:00.000Z");

  test("rundet auf, damit die Anzeige die Frist nie zu kurz verspricht", () => {
    // 1,4 Tage sind "noch 2 Tage", nicht "noch 1 Tag".
    expect(daysUntil("2026-08-14T21:36:00.000Z", jetzt)).toBe(2);
  });

  test("zaehlt die volle Karenzfrist", () => {
    const faellig = new Date(jetzt.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000);
    expect(daysUntil(faellig.toISOString(), jetzt)).toBe(GRACE_DAYS);
  });

  test("ein faelliger oder ueberfaelliger Antrag hat null Tage, nie negative", () => {
    expect(daysUntil(jetzt.toISOString(), jetzt)).toBe(0);
    expect(daysUntil("2026-08-01T12:00:00.000Z", jetzt)).toBe(0);
  });
});
