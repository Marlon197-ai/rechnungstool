import { SMALL_BUSINESS_CATEGORY } from "@/lib/invoice/draft/schema";
import type { DraftBuyer, DraftLine, DraftSeller } from "@/lib/invoice/draft/schema";
import type { TaxGroup } from "@/lib/invoice/tax/engine";
import { UNTAXED_CATEGORIES } from "@/lib/invoice/tax/engine";

/**
 * Pflichtangaben einer Rechnung nach § 14 Abs. 4 UStG (Spec 13, guidelines 019).
 *
 * ## Warum es das gibt
 *
 * Der E-Rechnungs-Pfad hat mit KoSIT ein Gate, das jede Pflichtangabe der
 * EN 16931 kennt und durchsetzt. Der Ausgabepfad `pdf_only` hat das nicht — ein
 * PDF ohne XML kann KoSIT gar nicht pruefen. Ohne Ersatz waere `pdf_only` damit
 * der Bypass, den guidelines 009 ausschliesst: derselbe unumkehrbare Schritt,
 * nur ohne Pruefung.
 *
 * Der Ersatz sind zwei Dinge, und **beide** muessen gruen sein: veraPDF fuer die
 * Formatkonformitaet (PDF/A-3b) und diese Funktion fuer den Inhalt. Was KoSIT
 * fuer die E-Rechnung ist, sind die beiden zusammen fuer das PDF.
 *
 * ## Was sie ausdruecklich **nicht** tut
 *
 * Sie entscheidet nicht, ob der PDF-Pfad im Einzelfall rechtlich zulaessig ist
 * — Empfaengertyp, Betragsgrenze nach § 33 UStDV, Auslandsfaelle bleiben
 * draussen (Spec 13, Out of Scope). Die App weist auf die Konsequenz hin und
 * beraet nicht.
 *
 * Ebenfalls nicht geprueft wird der **Leistungszeitpunkt** (§ 14 Abs. 4 Nr. 6).
 * Er steht nicht in der Aufzaehlung, die Spec 13 fuer dieses Gate festlegt, und
 * der E-Rechnungs-Pfad verlangt ihn heute auch nicht (BT-72 ist in EN 16931
 * optional). Ihn nur hier zu fordern, hiesse: derselbe Beleg geht als
 * E-Rechnung durch und als PDF nicht. Das waere keine Haerte, sondern eine
 * Inkonsistenz — der Punkt gehoert entschieden, nicht nebenbei eingefuehrt.
 *
 * ## Reine Funktion
 *
 * Kein DB-Zugriff, kein Request-Kontext, keine Rechnerei: Sie bekommt den
 * fertigen Draft und die fertig gerechneten Summen. Damit ist sie im Gate und
 * im Formular-Banner dieselbe Auskunft (`rules/code-conventions.md`).
 */

/**
 * Nur die Teile eines Belegs, die § 14 UStG betreffen.
 *
 * Ein `InvoiceDraft` erfuellt diesen Typ strukturell — das Gate uebergibt ihn
 * unveraendert. Das **Formular** hat aber gar keinen gueltigen Draft: Waehrend
 * des Tippens fehlt reihum jedes Pflichtfeld, und `invoiceDraftSchema` wuerde
 * genau daran scheitern. Derselbe Grund und dasselbe Muster wie bei
 * `TaxRelevantDraft` in der Steuer-Engine: Die Funktion verlangt, was sie
 * liest, und nicht das ganze Objekt — sonst braeuchte die Live-Anzeige eine
 * zweite Implementierung derselben Regeln.
 */
export type MandatoryFieldsDraft = {
  seller: Pick<
    DraftSeller,
    "legalName" | "addressLine1" | "postalCode" | "city" | "taxNumber" | "vatId"
  >;
  buyer: Pick<DraftBuyer, "name" | "addressLine1" | "postalCode" | "city">;
  issueDate: string;
  lines: ReadonlyArray<Pick<DraftLine, "description">>;
};

/**
 * Wo die Angabe gepflegt wird — nicht, wie schwer sie wiegt.
 *
 * Fuer das Gate ist der Unterschied ohne Belang (es blockt so oder so), fuer
 * die Oberflaeche ist er alles: Eine fehlende Steuernummer korrigiert man in
 * den Stammdaten, eine fehlende Empfaenger-PLZ im Formular daneben. Ohne diese
 * Unterscheidung muesste der Banner die Feldnamen wieder auseinandersortieren
 * — also die Regeln ein zweites Mal kennen.
 */
export type MandatoryFieldSource = "seller" | "invoice";

/**
 * Maschinenlesbare Kennung je Problem.
 *
 * Die Eingangsseite (Spec 20) legt jedes Problem als Befund mit eigenem Code
 * ab. Ohne diese Kennung muesste sie die Regeln am Wortlaut von `field`
 * wiedererkennen — also ein zweites Mal kennen, und beim naechsten
 * umformulierten Satz still falsch werden.
 */
export type MandatoryFieldCode =
  | "seller_name"
  | "seller_address_line1"
  | "seller_postal_code"
  | "seller_city"
  | "buyer_name"
  | "buyer_address_line1"
  | "buyer_postal_code"
  | "buyer_city"
  | "seller_tax_id"
  | "issue_date"
  | "invoice_number"
  | "line_description"
  | "tax_breakdown"
  | "exemption_note";

export type MandatoryFieldProblem = {
  /** Menschenlesbare Bezeichnung — sie erscheint unveraendert in der Oberflaeche. */
  field: string;
  /** Die Rechtsgrundlage, damit der Nutzer die Forderung einordnen kann. */
  rule: string;
  source: MandatoryFieldSource;
  code: MandatoryFieldCode;
  /** Bei `line_description`: Index der Position (0-basiert). */
  lineIndex?: number;
  /** Bei `exemption_note`: die betroffene Steuerkategorie. */
  taxCategory?: string;
};

function blank(value: string | null | undefined): boolean {
  return !value || value.trim() === "";
}

/**
 * Fehlende Pflichtangaben eines Belegs — leere Liste heisst vollstaendig.
 *
 * `invoiceNumber` kommt als Parameter und nicht aus dem Draft: Zum Zeitpunkt
 * des Preflights ist es die Platzhalter-Nummer aus Spec 07, beim Festschreiben
 * die echte. Geprueft wird beides gleich — dass ueberhaupt eine da ist. Die
 * *Fortlaufigkeit* ist keine Eigenschaft, die eine Funktion am Einzelbeleg
 * pruefen koennte; sie entsteht in `finalize_invoice` und ist dort gegen
 * Luecken abgesichert (guidelines 007).
 */
/**
 * Was die Pruefung von den Summen liest: nur die Gruppen, und von ihnen nur
 * Kategorie und Befreiungshinweis. Ein `InvoiceTotals` erfuellt das
 * strukturell; die Eingangsseite (Spec 20) uebergibt die **gelieferte**
 * Aufschluesselung, ohne Summen erfinden zu muessen, die sie nicht hat.
 */
export type MandatoryFieldsTotals = {
  groups: ReadonlyArray<Pick<TaxGroup, "taxCategory" | "exemptionReason">>;
};

export function checkMandatoryFields(
  draft: MandatoryFieldsDraft,
  totals: MandatoryFieldsTotals,
  invoiceNumber: string | null,
): MandatoryFieldProblem[] {
  const problems: MandatoryFieldProblem[] = [];
  const add = (
    source: MandatoryFieldSource,
    code: MandatoryFieldCode,
    field: string,
    rule: string,
    extra: Pick<MandatoryFieldProblem, "lineIndex" | "taxCategory"> = {},
  ) => problems.push({ field, rule, source, code, ...extra });

  // --- Nr. 1: Name und Anschrift des leistenden Unternehmers ---------------
  const seller = draft.seller;
  const sellerRule = "§ 14 Abs. 4 Nr. 1 UStG";
  if (blank(seller.legalName)) add("seller", "seller_name", "Name des Rechnungsstellers", sellerRule);
  if (blank(seller.addressLine1)) add("seller", "seller_address_line1", "Straße des Rechnungsstellers", sellerRule);
  if (blank(seller.postalCode)) add("seller", "seller_postal_code", "PLZ des Rechnungsstellers", sellerRule);
  if (blank(seller.city)) add("seller", "seller_city", "Ort des Rechnungsstellers", sellerRule);

  // --- Nr. 2: Name und Anschrift des Leistungsempfaengers ------------------
  const buyer = draft.buyer;
  if (blank(buyer.name)) add("invoice", "buyer_name", "Name des Empfängers", "§ 14 Abs. 4 Nr. 1 UStG");
  if (blank(buyer.addressLine1)) add("invoice", "buyer_address_line1", "Straße des Empfängers", "§ 14 Abs. 4 Nr. 1 UStG");
  if (blank(buyer.postalCode)) add("invoice", "buyer_postal_code", "PLZ des Empfängers", "§ 14 Abs. 4 Nr. 1 UStG");
  if (blank(buyer.city)) add("invoice", "buyer_city", "Ort des Empfängers", "§ 14 Abs. 4 Nr. 1 UStG");

  // --- Nr. 2: Steuernummer **oder** USt-IdNr. ------------------------------
  // Ausdruecklich ein Oder: Das Gesetz verlangt eines von beiden, nicht beides.
  // Dieselbe Regel gilt im E-Rechnungs-Pfad als BR-DE-16.
  if (blank(seller.taxNumber) && blank(seller.vatId)) {
    add("seller", "seller_tax_id", "Steuernummer oder USt-IdNr. des Rechnungsstellers", "§ 14 Abs. 4 Nr. 2 UStG");
  }

  // --- Nr. 3: Ausstellungsdatum -------------------------------------------
  if (blank(draft.issueDate)) add("invoice", "issue_date", "Rechnungsdatum", "§ 14 Abs. 4 Nr. 3 UStG");

  // --- Nr. 4: Fortlaufende Rechnungsnummer ---------------------------------
  if (blank(invoiceNumber)) add("invoice", "invoice_number", "Rechnungsnummer", "§ 14 Abs. 4 Nr. 4 UStG");

  // --- Nr. 5: Menge und handelsuebliche Bezeichnung ------------------------
  // Die Menge selbst kann nicht fehlen (das Schema erzwingt sie) und darf beim
  // Storno negativ sein; die Bezeichnung dagegen kann leer durchrutschen, wenn
  // eine Importquelle sie nicht geliefert hat.
  draft.lines.forEach((line, index) => {
    if (blank(line.description)) {
      add(
        "invoice",
        "line_description",
        `Bezeichnung der Leistung in Position ${index + 1}`,
        "§ 14 Abs. 4 Nr. 5 UStG",
        { lineIndex: index },
      );
    }
  });

  // --- Nr. 7: Entgelt, aufgeschluesselt nach Steuersaetzen ------------------
  if (totals.groups.length === 0) {
    add("invoice", "tax_breakdown", "Aufschlüsselung des Entgelts nach Steuersätzen", "§ 14 Abs. 4 Nr. 7 UStG");
  }

  // --- Nr. 8: Steuerbetrag **oder** Hinweis auf die Steuerbefreiung ---------
  // Das Gesetz stellt zwei Zweige nebeneinander: „den anzuwendenden Steuersatz
  // sowie den … Steuerbetrag **oder** im Fall einer Steuerbefreiung einen
  // Hinweis darauf". Welcher Zweig gilt, entscheidet die Kategorie — und genau
  // an dieser Unterscheidung stand hier bis zum 03.09.2026 `EXEMPT_CATEGORIES`
  // statt `UNTAXED_CATEGORIES` (Review 03.09.2026, Befund S1):
  //
  //   `Z`  ist mit 0 % **besteuert**. Satz und Betrag stehen auf dem Beleg,
  //        der erste Zweig ist erfuellt, ein Hinweis ist nicht verlangt — und
  //        waere im XML sogar unzulaessig (BR-Z-10). Die alte Fassung forderte
  //        ihn trotzdem, waehrend `exemptionReasonFor` ihn fuer `Z` bewusst nie
  //        liefert: Eine `Z`-Rechnung als „sonstige Rechnung" liess sich damit
  //        nie festschreiben, und dieselbe Rechnung ging als E-Rechnung glatt
  //        durch. Genau die Inkonsistenz, die oben beim Leistungszeitpunkt
  //        ausdruecklich vermieden wird.
  //
  //   `E`, `AE`, `K`, `G` erheben keine Steuer. Hier ist der Hinweis die
  //        Pflichtangabe.
  for (const group of totals.groups) {
    if (!UNTAXED_CATEGORIES.has(group.taxCategory) || !blank(group.exemptionReason)) continue;

    // Der § 19-Fall ist der einzige, den die App heute erzeugt, und sein Text
    // kommt aus `small_business_note` in den Stammdaten — deshalb `seller`:
    // Wer diesen Punkt liest, muss dorthin. Ein hier hartkodierter § 19-Text
    // waere eine zweite Quelle daneben und die naechste Stelle, an der Beleg
    // und Stammdaten auseinanderlaufen.
    if (group.taxCategory === SMALL_BUSINESS_CATEGORY) {
      add(
        "seller",
        "exemption_note",
        `Hinweis auf die Steuerbefreiung (Steuergruppe ${group.taxCategory})`,
        "§ 14 Abs. 4 Nr. 8 UStG",
        { taxCategory: group.taxCategory },
      );
      continue;
    }

    // Reverse Charge, innergemeinschaftliche Lieferung, Ausfuhr: Fuer diese
    // Kategorien gibt es noch keinen Ort, an dem der Hinweis gepflegt wird
    // (Spec 13, Out of Scope). Blockieren ist trotzdem richtig — ein Beleg ohne
    // den vorgeschriebenen Hinweis waere unvollstaendig. Was sich aendert, ist
    // die Auskunft: `invoice` statt `seller`, und der Satz sagt, dass die
    // Kategorie noch nicht unterstuetzt wird, statt in Stammdaten zu schicken,
    // die dieses Feld nicht haben.
    add(
      "invoice",
      "exemption_note",
      `Hinweis auf die Steuerbefreiung für Steuergruppe ${group.taxCategory} — diese Kategorie wird noch nicht unterstützt`,
      "§ 14 Abs. 4 Nr. 8 UStG",
      { taxCategory: group.taxCategory },
    );
  }

  return problems;
}
