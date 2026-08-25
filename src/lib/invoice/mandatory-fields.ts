import type { DraftBuyer, DraftLine, DraftSeller } from "@/lib/invoice/draft/schema";
import type { InvoiceTotals } from "@/lib/invoice/tax/engine";
import { EXEMPT_CATEGORIES } from "@/lib/invoice/tax/engine";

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

export type MandatoryFieldProblem = {
  /** Menschenlesbare Bezeichnung — sie erscheint unveraendert in der Oberflaeche. */
  field: string;
  /** Die Rechtsgrundlage, damit der Nutzer die Forderung einordnen kann. */
  rule: string;
  source: MandatoryFieldSource;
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
export function checkMandatoryFields(
  draft: MandatoryFieldsDraft,
  totals: InvoiceTotals,
  invoiceNumber: string | null,
): MandatoryFieldProblem[] {
  const problems: MandatoryFieldProblem[] = [];
  const add = (source: MandatoryFieldSource, field: string, rule: string) =>
    problems.push({ field, rule, source });

  // --- Nr. 1: Name und Anschrift des leistenden Unternehmers ---------------
  const seller = draft.seller;
  const sellerRule = "§ 14 Abs. 4 Nr. 1 UStG";
  if (blank(seller.legalName)) add("seller", "Name des Rechnungsstellers", sellerRule);
  if (blank(seller.addressLine1)) add("seller", "Straße des Rechnungsstellers", sellerRule);
  if (blank(seller.postalCode)) add("seller", "PLZ des Rechnungsstellers", sellerRule);
  if (blank(seller.city)) add("seller", "Ort des Rechnungsstellers", sellerRule);

  // --- Nr. 2: Name und Anschrift des Leistungsempfaengers ------------------
  const buyer = draft.buyer;
  if (blank(buyer.name)) add("invoice", "Name des Empfängers", "§ 14 Abs. 4 Nr. 1 UStG");
  if (blank(buyer.addressLine1)) add("invoice", "Straße des Empfängers", "§ 14 Abs. 4 Nr. 1 UStG");
  if (blank(buyer.postalCode)) add("invoice", "PLZ des Empfängers", "§ 14 Abs. 4 Nr. 1 UStG");
  if (blank(buyer.city)) add("invoice", "Ort des Empfängers", "§ 14 Abs. 4 Nr. 1 UStG");

  // --- Nr. 2: Steuernummer **oder** USt-IdNr. ------------------------------
  // Ausdruecklich ein Oder: Das Gesetz verlangt eines von beiden, nicht beides.
  // Dieselbe Regel gilt im E-Rechnungs-Pfad als BR-DE-16.
  if (blank(seller.taxNumber) && blank(seller.vatId)) {
    add("seller", "Steuernummer oder USt-IdNr. des Rechnungsstellers", "§ 14 Abs. 4 Nr. 2 UStG");
  }

  // --- Nr. 3: Ausstellungsdatum -------------------------------------------
  if (blank(draft.issueDate)) add("invoice", "Rechnungsdatum", "§ 14 Abs. 4 Nr. 3 UStG");

  // --- Nr. 4: Fortlaufende Rechnungsnummer ---------------------------------
  if (blank(invoiceNumber)) add("invoice", "Rechnungsnummer", "§ 14 Abs. 4 Nr. 4 UStG");

  // --- Nr. 5: Menge und handelsuebliche Bezeichnung ------------------------
  // Die Menge selbst kann nicht fehlen (das Schema erzwingt sie) und darf beim
  // Storno negativ sein; die Bezeichnung dagegen kann leer durchrutschen, wenn
  // eine Importquelle sie nicht geliefert hat.
  draft.lines.forEach((line, index) => {
    if (blank(line.description)) {
      add(
        "invoice",
        `Bezeichnung der Leistung in Position ${index + 1}`,
        "§ 14 Abs. 4 Nr. 5 UStG",
      );
    }
  });

  // --- Nr. 7: Entgelt, aufgeschluesselt nach Steuersaetzen ------------------
  if (totals.groups.length === 0) {
    add("invoice", "Aufschlüsselung des Entgelts nach Steuersätzen", "§ 14 Abs. 4 Nr. 7 UStG");
  }

  // --- Nr. 8: Steuerbetrag **oder** Hinweis auf die Steuerbefreiung ---------
  // Der Kleinunternehmer weist keinen Steuerbetrag aus — dann ist der Hinweis
  // die Pflichtangabe, und zwar genau der, der auch als BT-120 ins XML ginge
  // (guidelines 019a). Ein hier hartkodierter § 19-Text waere eine zweite
  // Quelle neben `small_business_note` und damit die naechste Stelle, an der
  // Beleg und Stammdaten auseinanderlaufen.
  //
  // Quelle des Textes ist `small_business_note` aus den Stammdaten — deshalb
  // `seller`: Wer diesen Punkt sieht, muss in die Stammdaten, nicht ins
  // Rechnungsformular.
  for (const group of totals.groups) {
    if (EXEMPT_CATEGORIES.has(group.taxCategory) && blank(group.exemptionReason)) {
      add(
        "seller",
        `Hinweis auf die Steuerbefreiung (Steuergruppe ${group.taxCategory})`,
        "§ 14 Abs. 4 Nr. 8 UStG",
      );
    }
  }

  return problems;
}
