import type { IncomingFindingSeverity, IncomingStatus } from "@/lib/incoming/schema";

/**
 * Was die Pruefstufe aus Spec 20 erzeugt — und was nicht.
 *
 * Ein Befund traegt **keinen Dokumentinhalt**: kein Betrag, kein Name, keine
 * Nummer. `code` ist ein Bezeichner (DB-CHECK `^[a-z][a-z0-9_]{0,63}$`),
 * `fieldPath` ein Pfad ins Modell, `legalBasis` ein Text aus diesem Code. Damit
 * gilt `rules/security.md` (keine PII, keine Betraege) fuer jeden Befund
 * strukturell, auch wenn er angezeigt, exportiert oder protokolliert wird.
 */

/**
 * Die Befundarten, die **diese** Stufe besitzt.
 *
 * Die Persistenz ersetzt genau diese Arten und laesst die anderen stehen —
 * `validation` gehoert Spec 18 (KoSIT), `po_mismatch` Spec 21. Eine Pruefung,
 * die fremde Befunde mitloescht, haette sie beim naechsten Lauf still entfernt.
 */
export const CHECK_FINDING_TYPES = ["duplicate", "missing_field", "calc_mismatch", "supplier_mismatch"] as const;
export type CheckFindingType = (typeof CHECK_FINDING_TYPES)[number];

export type CheckFinding = {
  type: CheckFindingType;
  severity: IncomingFindingSeverity;
  code: string;
  /** Pfad ins `IncomingInvoice`, z. B. `lines.2.lineNet`; `null` = Beleg als Ganzes. */
  fieldPath: string | null;
  /** Rechtsgrundlage bzw. Norm, z. B. `§ 14 Abs. 4 Nr. 6 UStG` oder `EN 16931 BR-CO-15`. */
  legalBasis: string | null;
  /** Der andere Beleg — bei Duplikaten der Erstbeleg bzw. der Verdachtsfall. */
  relatedInvoiceId: string | null;
};

/**
 * Ein anderer Beleg desselben Mandanten, gegen den auf Duplikat geprueft wird.
 *
 * Der Aufrufer liefert ihn aus der Datenbank; die Pruefung selbst liest nichts
 * (reine Funktion). Dass er im selben Mandanten liegt, ist Sache der Abfrage
 * **und** der RLS — die Funktion vertraut nicht darauf, sie vergleicht nur.
 */
export type DuplicateCandidate = {
  id: string;
  status: IncomingStatus;
  supplierKey: string | null;
  externalNumberNormalized: string | null;
  /** ISO-Datum (BT-2) oder `null`. */
  issueDate: string | null;
  /** BT-112 wie geliefert, Dezimal-String oder `null`. */
  grandTotal: string | null;
  duplicateOfId: string | null;
};

export type CheckContext = {
  /** Die eigene Firmierung aus den Stammdaten (`seller_profiles.legal_name`). */
  ownCompanyName: string | null;
  /**
   * Alle **anderen** Belege des Mandanten mit demselben `supplier_key`.
   * Der Beleg selbst darf nicht darunter sein.
   */
  candidates: readonly DuplicateCandidate[];
  /**
   * IBAN aus dem Lieferanten-Stammsatz (`suppliers.iban`) desselben
   * `supplier_key`, oder `null` (kein Stammsatz, keine IBAN). Review Spec 17, S1.
   */
  supplierMasterIban: string | null;
  /**
   * IBANs (wie gespeichert) anderer Belege **desselben** `supplier_key` im
   * Status `approved`/`exported`. Eine IBAN gilt als bestaetigt, sobald ein
   * Beleg mit ihr freigegeben wurde (Security-Review M4, 07.11.2026).
   */
  confirmedIbans: readonly string[];
  /**
   * Die **anderen** Lieferanten-Stammsaetze des Mandanten — fuer den Verdacht
   * „gleiche IBAN“ und „gleicher Kernname“ unter anderem Schluessel (M4).
   */
  otherSuppliers: readonly OtherSupplier[];
};

/** Ein anderer Stammsatz des Mandanten (`suppliers`), nur die Vergleichsfelder. */
export type OtherSupplier = {
  supplierKey: string;
  name: string | null;
  iban: string | null;
};
