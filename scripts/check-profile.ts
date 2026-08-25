/**
 * Stammdaten-Logik: Readiness und Feldvalidierung (Spec 04, Validation).
 *
 *   npx tsx scripts/check-profile.ts
 *
 * Nachgereicht im Review vom 02.08.2026. Spec 04 war das einzige verifizierte
 * Paket ohne dauerhafte Pruefung — die "25 Logik-Checks" vom 26.07.2026 liefen
 * ad hoc und waren danach weg. `getProfileReadiness` ist inzwischen die
 * kanonische Sperre in Spec 05 und Spec 07: Wenn sie sich verschiebt, aendert
 * sich, welche Rechnung ueberhaupt finalisiert werden darf.
 *
 * Der DB-Teil (RLS, Constraints, Praefix/Zaehler) steht in
 * `supabase/tests/04-stammdaten.test.sql`.
 */

import {
  getProfileReadiness,
  type ReadinessInput,
} from "@/lib/profile/readiness";
import {
  profileFieldsSchema,
  profilePatchSchema,
  violatesSmallBusinessRule,
  DEFAULT_SMALL_BUSINESS_NOTE,
} from "@/lib/profile/schema";

let passed = 0;
let failed = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  OK    ${label}: ${JSON.stringify(actual)}`);
  } else {
    failed += 1;
    console.log(
      `  FEHLT ${label}: erwartet ${JSON.stringify(expected)}, war ${JSON.stringify(actual)}`,
    );
  }
}

/** Ein vollstaendig gefuelltes, rechnungsbereites Profil. */
const READY: ReadinessInput = {
  legal_name: "Muster GmbH",
  address_line1: "Musterweg 1",
  postal_code: "10115",
  city: "Berlin",
  country_code: "DE",
  vat_id: "DE123456789",
  tax_number: null,
  seller_contact_name: "Heinz Müller",
  seller_contact_phone: "+49 30 1234567",
  seller_contact_email: "kontakt@example.test",
  is_small_business: false,
  small_business_note: null,
};

/** Die Feldwerte, die ein vollstaendiges Formular abschickt. */
const FULL_FORM = {
  legal_name: "Muster GmbH",
  address_line1: "Musterweg 1",
  address_line2: "",
  postal_code: "10115",
  city: "Berlin",
  country_code: "DE",
  vat_id: "DE123456789",
  tax_number: "",
  seller_contact_name: "Heinz Müller",
  seller_contact_phone: "+49 30 1234567",
  seller_contact_email: "kontakt@example.test",
  invoice_prefix: "RE",
  is_small_business: false,
  small_business_note: "",
};

function missingKeys(input: Partial<ReadinessInput>): string[] {
  return getProfileReadiness({ ...READY, ...input }).missing.map((m) => m.key);
}

/** Erste Fehlermeldung zu einem Feld, oder null wenn es durchgeht. */
function fieldError(patch: Record<string, unknown>): string | null {
  const result = profilePatchSchema.safeParse(patch);
  if (result.success) return null;
  return result.error.issues[0]?.message ?? "unbekannter Fehler";
}

console.log("\n== Readiness — die kanonische Definition von rechnungsbereit ==\n");

check("vollstaendiges Profil ist bereit", getProfileReadiness(READY).ready, true);
check("vollstaendiges Profil ohne Fehlliste", missingKeys({}), []);

check("Firmierung fehlt (BT-27)", missingKeys({ legal_name: null }), ["legal_name"]);
check("Strasse fehlt (BT-35)", missingKeys({ address_line1: null }), ["address_line1"]);
check("PLZ fehlt (BR-DE-4)", missingKeys({ postal_code: null }), ["postal_code"]);
check("Ort fehlt (BR-DE-3)", missingKeys({ city: null }), ["city"]);
check("Land fehlt (BT-40)", missingKeys({ country_code: "" }), ["country_code"]);
check("Ansprechpartner fehlt (BR-DE-5)", missingKeys({ seller_contact_name: null }), ["seller_contact_name"]);
check("Telefon fehlt (BR-DE-6)", missingKeys({ seller_contact_phone: null }), ["seller_contact_phone"]);
check("E-Mail fehlt (BR-DE-7)", missingKeys({ seller_contact_email: null }), ["seller_contact_email"]);

// BR-DE-16: eine der beiden Nummern genuegt — und genau eine Meldung, nicht zwei.
check("nur USt-IdNr. genuegt", missingKeys({ vat_id: "DE123456789", tax_number: null }), []);
check("nur Steuernummer genuegt", missingKeys({ vat_id: null, tax_number: "201/113/40209" }), []);
check("keine von beiden -> genau ein Eintrag", missingKeys({ vat_id: null, tax_number: null }), ["tax_id"]);

// Leerzeichen sind keine Angabe. Sonst waere ein Profil mit " " rechnungsbereit
// und die Finalisierung schluege erst am Validator fehl.
check("nur Leerzeichen zaehlt als fehlend", missingKeys({ city: "   " }), ["city"]);
check("Tabulator zaehlt als fehlend", missingKeys({ legal_name: "\t" }), ["legal_name"]);

// §19: der Hinweis ist Teil der Bereitschaft, auch wenn die Zeile nicht ueber
// das Formular entstanden ist (Spec-04-Debrief, bewusste Abweichung).
check(
  "Kleinunternehmer ohne Hinweis ist nicht bereit",
  missingKeys({ is_small_business: true, small_business_note: null }),
  ["small_business_note"],
);
check(
  "Kleinunternehmer mit Hinweis ist bereit",
  missingKeys({ is_small_business: true, small_business_note: DEFAULT_SMALL_BUSINESS_NOTE }),
  [],
);
check(
  "Hinweis ohne Modus ist kein Mangel",
  missingKeys({ is_small_business: false, small_business_note: null }),
  [],
);

// Das frisch gebootstrappte Profil (Spec 02 legt es leer an, `country_code`
// traegt den DB-Default 'DE'). Genau dieser Stand steht im Spec-04-Nachweis
// mit "8 fehlende Angaben" — die Zahl gehoert hierher, nicht in einen Screenshot.
const leer = getProfileReadiness({
  legal_name: null, address_line1: null, postal_code: null, city: null,
  country_code: "DE", vat_id: null, tax_number: null,
  seller_contact_name: null, seller_contact_phone: null, seller_contact_email: null,
  is_small_business: false, small_business_note: null,
});
check("frisches Profil: 8 Angaben fehlen", leer.missing.length, 8);
check("leeres Profil ist nicht bereit", leer.ready, false);
check("jede Fehlmeldung nennt ihre Regel", leer.missing.every((m) => m.rule.length > 0), true);
check("keine doppelten Schluessel", new Set(leer.missing.map((m) => m.key)).size, leer.missing.length);

// Reinheit: dieselbe Eingabe, dasselbe Ergebnis, keine Mutation.
const vorher = JSON.stringify(READY);
getProfileReadiness(READY);
check("getProfileReadiness mutiert die Eingabe nicht", JSON.stringify(READY), vorher);

console.log("\n== Feldvalidierung — die Form eines Feldes, nicht die Vollstaendigkeit ==\n");

const voll = profileFieldsSchema.safeParse(FULL_FORM);
check("vollstaendiges Formular ist gueltig", voll.success, true);
check(
  "leere Felder werden zu null, nicht zu \"\"",
  voll.success ? [voll.data.address_line2, voll.data.tax_number] : null,
  [null, null],
);

// Teilspeichern: das Patch-Schema akzeptiert jede Teilmenge. Ein Feld, das
// nicht im Request stand, darf weder Meldung erzeugen noch die Zeile leeren.
const patch = profilePatchSchema.safeParse({ legal_name: "Nur die Firmierung" });
check("Teilspeichern ist gueltig", patch.success, true);
check(
  "Patch enthaelt nur das uebermittelte Feld",
  patch.success ? Object.keys(patch.data) : null,
  ["legal_name"],
);
check("leeres Patch ist gueltig", profilePatchSchema.safeParse({}).success, true);

// USt-IdNr. (BT-31)
check("gueltige DE-USt-IdNr.", fieldError({ vat_id: "DE123456789" }), null);
check(
  "zu kurze DE-USt-IdNr. wird abgewiesen",
  fieldError({ vat_id: "DE123" }),
  "Eine deutsche USt-IdNr. besteht aus DE und neun Ziffern, z. B. DE123456789.",
);
check("Buchstaben in der DE-Nummer werden abgewiesen", fieldError({ vat_id: "DE12345678X" }) !== null, true);
check("auslaendisches Format wird nicht blockiert", fieldError({ vat_id: "ATU12345678" }), null);
check("franzoesisches Format wird nicht blockiert", fieldError({ vat_id: "FR12345678901" }), null);
check(
  "Kleinschreibung und Leerzeichen werden normalisiert",
  profilePatchSchema.safeParse({ vat_id: " de 123 456 789 " }).data?.vat_id,
  "DE123456789",
);
check("leere USt-IdNr. ist erlaubt", fieldError({ vat_id: "" }), null);

// E-Mail (BT-43)
check("gueltige E-Mail", fieldError({ seller_contact_email: "a@b.test" }), null);
check(
  "unsinnige E-Mail wird abgewiesen",
  fieldError({ seller_contact_email: "kein-at-zeichen" }),
  "Bitte eine gültige E-Mail-Adresse eingeben.",
);
check("leere E-Mail ist erlaubt", fieldError({ seller_contact_email: "" }), null);

// Land (BT-40)
check("Land wird gross geschrieben", profilePatchSchema.safeParse({ country_code: "de" }).data?.country_code, "DE");
check("einstelliges Land wird abgewiesen", fieldError({ country_code: "D" }) !== null, true);
check("leeres Land wird abgewiesen", fieldError({ country_code: "" }) !== null, true);

// Rechnungspraefix — dieselbe Regel wie die DB-Constraint
// profiles_invoice_prefix_format (Review Spec 01, Befund 5).
check("Praefix wird gross geschrieben", profilePatchSchema.safeParse({ invoice_prefix: "re" }).data?.invoice_prefix, "RE");
check("Praefix mit Bindestrich", fieldError({ invoice_prefix: "KANZLEI-A" }), null);
check("leeres Praefix wird abgewiesen", fieldError({ invoice_prefix: "" }) !== null, true);
check("Praefix mit Leerzeichen wird abgewiesen", fieldError({ invoice_prefix: "RE 2026" }) !== null, true);
check("Praefix mit Pfadanteil wird abgewiesen", fieldError({ invoice_prefix: "../hack" }) !== null, true);
check("Praefix mit Bindestrich am Ende wird abgewiesen", fieldError({ invoice_prefix: "RE-" }) !== null, true);
check("Praefix ueber 10 Zeichen wird abgewiesen", fieldError({ invoice_prefix: "ABCDEFGHIJK" }) !== null, true);

// Laengen
check("Firmierung ueber 200 Zeichen wird abgewiesen", fieldError({ legal_name: "A".repeat(201) }) !== null, true);
check("Firmierung mit 200 Zeichen geht durch", fieldError({ legal_name: "A".repeat(200) }), null);
check("Hinweistext ueber 500 Zeichen wird abgewiesen", fieldError({ small_business_note: "A".repeat(501) }) !== null, true);

// Steuerzeichen (Review 02.08.2026). Sie sind in XML 1.0 nicht darstellbar —
// KoSIT bricht beim Einlesen mit SXXP0003 ab, lange bevor eine Regel greift.
// Der Weg hierher ist eine Kopie aus PDF oder Word, kein Angriff.
for (const [label, code] of [["U+0008", 0x08], ["U+000B", 0x0b], ["U+001F", 0x1f], ["U+007F", 0x7f]] as const) {
  check(
    `Steuerzeichen ${label} in der Firmierung wird abgewiesen`,
    fieldError({ legal_name: `Muster${String.fromCharCode(code)}GmbH` }) !== null,
    true,
  );
}
check(
  "Steuerzeichen im Ansprechpartner wird abgewiesen",
  fieldError({ seller_contact_name: `Heinz${String.fromCharCode(0x0b)}Müller` }) !== null,
  true,
);
// Die Action ordnet Meldungen ueber issue.path[0] dem Feld zu. Ohne den
// richtigen Pfad erschiene der Hinweis nur als Formularmeldung "Bitte die
// markierten Felder korrigieren" — ohne markiertes Feld.
check(
  "Meldung haengt am richtigen Feld",
  profilePatchSchema.safeParse({ legal_name: `Muster${String.fromCharCode(0x0b)}GmbH` })
    .error?.issues[0]?.path,
  ["legal_name"],
);
check(
  "Zeilenumbruch im Hinweistext bleibt erlaubt",
  fieldError({ small_business_note: "Zeile 1\nZeile 2" }),
  null,
);
check("Umlaute und ß bleiben erlaubt", fieldError({ legal_name: "Größer & Schöner GmbH" }), null);

console.log("\n== §19-Regel — auf dem Stand nach dem Schreiben, nicht auf dem Request ==\n");

check(
  "Modus an, Hinweis leer -> Verstoss",
  violatesSmallBusinessRule({ is_small_business: true, small_business_note: null }),
  true,
);
check(
  "Modus an, Hinweis nur Leerzeichen -> Verstoss",
  violatesSmallBusinessRule({ is_small_business: true, small_business_note: "   " }),
  true,
);
check(
  "Modus an, Hinweis vorhanden -> ok",
  violatesSmallBusinessRule({ is_small_business: true, small_business_note: DEFAULT_SMALL_BUSINESS_NOTE }),
  false,
);
check(
  "Modus aus, Hinweis leer -> ok",
  violatesSmallBusinessRule({ is_small_business: false, small_business_note: null }),
  false,
);
// Der Fall, fuer den die Regel auf den *effektiven* Stand schaut: Der Nutzer
// schaltet den Modus ein, ohne den laengst gespeicherten Hinweis mitzuschicken.
check(
  "Modus an ohne Hinweis im Request, aber gespeichert -> ok",
  violatesSmallBusinessRule({
    ...{ is_small_business: false, small_business_note: "Bereits gespeichert." },
    ...profilePatchSchema.safeParse({}).data,
    is_small_business: true,
  }),
  false,
);
check("Standardtext nennt § 19 UStG", DEFAULT_SMALL_BUSINESS_NOTE.includes("§ 19 UStG"), true);

console.log(`\n${passed} von ${passed + failed} Checks grün.`);
if (failed > 0) process.exit(1);
