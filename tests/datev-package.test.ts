import JSZip from "jszip";
import { describe, expect, test } from "vitest";

import { EXTF_WRITER } from "@/lib/incoming/datev/extf";
import { buildDatevPackage, type PackageDocument } from "@/lib/incoming/datev/package";
import type { Booking, BookingBatchWriter, DatevSettings } from "@/lib/incoming/datev/types";

/**
 * Das DATEV-Paket (Spec 22) mit einem **Test-Schreiber**. Den echten Schreiber
 * prueft `datev-extf.test.ts`; hier geht es um alles um ihn herum: Originale unveraendert im ZIP, Verknuepfung Buchung ↔ Beleg,
 * Determinismus, vollstaendig oder gar nicht.
 */

const SETTINGS: DatevSettings = {
  consultantNumber: 1234567,
  clientNumber: 10001,
  fiscalYearStart: "2026-01-01",
  glAccountLength: 4,
  chartOfAccounts: "SKR03",
};

const BOOKING: Booking = {
  invoiceId: "inv-1",
  documentId: "11111111-1111-4111-8111-111111111111",
  amount: "119.00",
  side: "expense_debit",
  basis: "100.00",
  tax: "19.00",
  taxCategory: "S",
  taxRate: "19",
  taxKey: "T19",
  expenseAccount: "4930",
  creditorAccount: "70001",
  documentDate: "2026-09-15",
  documentNumber: "R-1",
  text: "Büro Müller GmbH",
};

const XML = new TextEncoder().encode('<?xml version="1.0"?><Invoice>Ä</Invoice>');
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0x10]);

const testWriter: BookingBatchWriter = {
  formatVersion: "test",
  importVerified: true,
  render: ({ bookings }) => ({
    ok: true,
    files: [{ path: "stapel.txt", bytes: new TextEncoder().encode(bookings.map((b) => `${b.documentId};${b.amount}`).join("\n")) }],
  }),
  documentPath: (documentId, extension) => `belege/${documentId}.${extension}`,
};

const CREATED_AT = "2026-10-04T09:00:00.000Z";

function docs(): PackageDocument[] {
  return [
    { invoiceId: "inv-1", documentId: "11111111-1111-4111-8111-111111111111", extension: "xml", bytes: XML },
    { invoiceId: "inv-2", documentId: "22222222-2222-4222-8222-222222222222", extension: "pdf", bytes: PDF },
  ];
}

describe("buildDatevPackage", () => {
  test("Stapel des Schreibers plus Originale, byte-gleich", async () => {
    const result = await buildDatevPackage(testWriter, {
      settings: SETTINGS,
      bookings: [BOOKING, { ...BOOKING, invoiceId: "inv-2", documentId: "22222222-2222-4222-8222-222222222222", amount: "53.50" }],
      documents: docs(),
      createdAt: CREATED_AT,
    });
    if (!result.ok) throw new Error("Paket erwartet");
    expect(result.fileCount).toBe(3);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);

    const zip = await JSZip.loadAsync(result.bytes);
    expect(Object.keys(zip.files).sort()).toEqual(["belege/11111111-1111-4111-8111-111111111111.xml", "belege/22222222-2222-4222-8222-222222222222.pdf", "stapel.txt"]);
    expect(await zip.file("belege/11111111-1111-4111-8111-111111111111.xml")!.async("uint8array")).toEqual(XML);
    expect(await zip.file("belege/22222222-2222-4222-8222-222222222222.pdf")!.async("uint8array")).toEqual(PDF);
    expect(await zip.file("stapel.txt")!.async("string")).toBe("11111111-1111-4111-8111-111111111111;119.00\n22222222-2222-4222-8222-222222222222;53.50");
  });

  test("dieselbe Eingabe ergibt dasselbe Archiv (SHA-256)", async () => {
    const run = () =>
      buildDatevPackage(testWriter, { settings: SETTINGS, bookings: [BOOKING], documents: docs(), createdAt: CREATED_AT });
    const [a, b] = await Promise.all([run(), run()]);
    if (!a.ok || !b.ok) throw new Error("Paket erwartet");
    expect(a.sha256).toBe(b.sha256);
  });

  test("Buchung ohne Belegdatei → kein Paket", async () => {
    const result = await buildDatevPackage(testWriter, {
      settings: SETTINGS,
      bookings: [{ ...BOOKING, invoiceId: "inv-9", documentId: "99999999-9999-4999-8999-999999999999" }],
      documents: docs(),
      createdAt: CREATED_AT,
    });
    expect(result).toEqual({ ok: false, failures: [{ invoiceId: "inv-9", code: "document_missing" }] });
  });

  test("Schreiber meldet einen nicht darstellbaren Beleg → kein Paket (guidelines 024)", async () => {
    const failing: BookingBatchWriter = {
      ...testWriter,
      render: () => ({ ok: false, failures: [{ invoiceId: "inv-1", code: "charset" }] }),
    };
    const result = await buildDatevPackage(failing, {
      settings: SETTINGS,
      bookings: [BOOKING],
      documents: docs(),
      createdAt: CREATED_AT,
    });
    expect(result).toEqual({ ok: false, failures: [{ invoiceId: "inv-1", code: "charset" }] });
  });

  test("doppelter Pfad im Paket → kein Paket statt Ueberschreiben", async () => {
    const colliding: BookingBatchWriter = { ...testWriter, documentPath: () => "beleg" };
    const result = await buildDatevPackage(colliding, {
      settings: SETTINGS,
      bookings: [BOOKING],
      documents: docs(),
      createdAt: CREATED_AT,
    });
    expect(result.ok).toBe(false);
  });

  test("Beleg-ID ist keine UUID → kein Paket, kein Pfad aus dem Belegordner", async () => {
    const result = await buildDatevPackage(testWriter, {
      settings: SETTINGS,
      bookings: [{ ...BOOKING, documentId: "../../etc/passwd" }],
      documents: [{ invoiceId: "inv-1", documentId: "../../etc/passwd", extension: "xml", bytes: XML }],
      createdAt: CREATED_AT,
    });
    expect(result).toEqual({ ok: false, failures: [{ invoiceId: "inv-1", code: "document_id_invalid" }] });
  });

  test("der DATEV-Schreiber ist gebaut, aber nicht freigegeben", () => {
    // Import-Probe in DATEV steht aus (guidelines 030). Wird sie bestanden,
    // wird `importVerified` gesetzt und dieser Test angepasst.
    expect(EXTF_WRITER.importVerified).toBe(false);
    expect(EXTF_WRITER.formatVersion).toBe("EXTF 700 / Buchungsstapel 13");
  });
});
