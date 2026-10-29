# Umsetzung

Zwei Teile:

1. **Offene Entscheidungen** — Punkte, die **du** entscheiden musst, weil sie
   nicht aus Code oder Regeln folgen. Ein Punkt bleibt hier stehen, bis er
   entschieden ist; danach wandert die Entscheidung samt Begründung in
   `guidelines.md` oder in die Spec, und der Abschnitt verschwindet.
2. **Umsetzungsprotokoll** — die Schritte, mit denen Review-Befunde behoben
   wurden: was, in welcher Reihenfolge, wie belegt, in welchem Commit. Details
   und Ausgaben stehen im jeweiligen Review-Bericht unter `references/`.

---

# Teil 1 — Offene Entscheidungen

## S5 — `scripts/e2e-pdf-only.ts`: laufen lassen oder nicht?

**Herkunft:** Review von Spec 13 am 03.09.2026, Befund S5. Der Lauf wurde am
13.08.2026 auf deinen Wunsch übersprungen, weil er Rechnungen unveränderbar
festschreibt. Seitdem steht Spec 13 auf 🚧 — und zwar **nur** deshalb.

### Worum es geht

Spec 13 ist vollständig implementiert und in weiten Teilen belegt. Was fehlt,
ist der Nachweis am **Weg durch die laufende Anwendung**. Sechs
Akzeptanzkriterien hängen ausschließlich daran; keine Datenbank- und keine
Erzeugungsprüfung kann sie ersetzen:

| Kriterium | Warum nur E2E das zeigt |
|---|---|
| PDF-only Happy Path durch die App | Route Handler, Session, RLS und Gate im Zusammenspiel |
| Gate greift ohne verbrannte Nummer | Die Reihenfolge dreier scheiternder Versuche vor dem gültigen — `invoice_counters` muss danach exakt die nächste Nummer liefern |
| Genau eine Datei im Storage | Der echte Upload, nicht die Absicht des Codes |
| Storno eines PDF-only-Belegs | Der Storno-Flow über seine eigene Route |
| „Kein stiller Bypass" am KoSIT-Gate | Ein absichtlich ungültiger E-Rechnungs-Entwurf muss weiterhin scheitern |
| Detailansicht „ohne XML" + Download-Verhalten | Ausgeliefertes HTML und die 404-Begründung am XML-Download |

### Was der Lauf tut

Er legt seine Entwürfe selbst an — über PostgREST mit der Session eines echten
Testnutzers, also auf demselben RLS-Weg wie das Formular. Dann:

1. **Drei Versuche, die scheitern müssen** (unvollständige Pflichtangaben,
   fehlender § 19-Hinweis, manipuliertes XML am KoSIT-Gate). Was blockiert wird,
   räumt das Skript wieder weg.
2. **Ein gültiger PDF-only-Beleg** wird festgeschrieben — und bekommt die
   unmittelbar nächste Nummer. Genau das ist der Beweis für Gap-Sicherheit.
3. **Ein Kleinunternehmer-Beleg** (`E`, Steuer 0, brutto = netto, ein XML-Pfad
   `null`).
4. **Ein Storno** darauf — der Gegenbeleg erbt `pdf_only`.

### Der Preis

- **Vier bis fünf festgeschriebene Rechnungen bleiben dauerhaft in der
  Dev-Datenbank.** Sie lassen sich nicht entfernen: Der GoBD-Trigger blockiert
  `delete` mit `42501` auch für den Tabelleneigentümer. Das ist keine Panne,
  sondern die Zusage des Produkts.
- **Der Lauf ist nicht wiederholbar**, ohne die Fixtures neu aufzusetzen — er
  verbraucht sie.
- **Zwei Voraussetzungen sind Nutzerschritte:** `E2E_PASSWORD` und ein
  `FINALIZE_GATE_SECRET`, das zur Zeile in `private.gate_secrets` passt, im
  Prozess des Dev-Servers. Beides kann der Agent nicht setzen (`.env` ist
  gesperrt).
- Die Belege landen im Mandanten von `import-a@example.test` und zählen dort in
  Umsatz und Liste mit.

### Was auch ohne den Lauf bereits belegt ist

Damit die Entscheidung nicht größer wirkt, als sie ist:

- `supabase/tests/13-pdf-only.test.sql` deckt die DB-Seite ab (Default,
  Wertebereich, Fingerabdruck, Unveränderbarkeit, Storno-Vererbung, Umsatz,
  Mandantentrennung) — Abschnitte 1–8, am 13.08.2026 grün gelaufen.
- `scripts/check-pdf-only.ts` deckt die Erzeugungsseite ab (veraPDF hält das
  anhanglose PDF/A-3b für gültig, keine Anhangspur, greifender
  Pflichtangaben-Check, mit Gegenprobe an der ZUGFeRD-Variante) — am 03.09.2026
  erneut grün und seitdem **in der CI**.
- Der Code selbst wurde im Review vom 03.09.2026 gegen alle sechs Kriterien
  gelesen; gefunden wurden S1 und S2, beide behoben. Das ersetzt keinen Lauf,
  aber es verkleinert die Wahrscheinlichkeit einer Überraschung.

### Optionen

**A — Lauf jetzt, im bestehenden Dev-Mandanten.** Schnell, vollständig, und der
Preis sind fünf unlöschbare Testbelege in einem Mandanten, der ohnehin
Testdaten trägt (dort liegen bereits die Fixtures aus Spec 10/11 und seit dem
03.09. der Rest meines Spec-12-Verifikationslaufs). Spec 13 geht danach auf ✅.

**B — Lauf in einem eigenen Wegwerf-Mandanten.** Ein frischer Nutzer, ein
frisches Profil; die Belege stören danach niemanden, und der Mandant bleibt als
Altlast stehen (löschen ginge über den DSGVO-Pfad aus Spec 14). Aufwand: das
Skript nimmt heute feste Testkonten, das müsste parametrisiert werden.

**C — Bis zum Deployment warten (Spec 16).** Dann gibt es eine Staging-Umgebung,
in der festgeschriebene Belege niemanden stören. Preis: Spec 13 bleibt bis
dahin 🚧, und die sechs Kriterien bleiben so lange unbelegt — bei einer
Änderung an Gate oder Archivierung merkt es niemand.

**D — Dauerhaft darauf verzichten** und die sechs Kriterien als „durch Code
Review und DB-Test abgedeckt" abhaken. Ehrlich nur, wenn es in der Spec so
steht — sonst behauptet ein ✅ etwas, das nicht geprüft wurde.

### Empfehlung

**A.** Der Dev-Mandant ist kein Produktivbestand, und die Alternative kostet
mehr, als sie schützt: Der Lauf prüft genau die Stelle, an der Gate, Nummernkreis
und Archiv zusammenkommen — und das ist die Stelle, an der ein Fehler
unumkehrbar wäre. Fünf Testbelege sind ein kleiner Preis dafür, das **vor** dem
ersten echten Beleg zu wissen. B ist die richtige Wahl, wenn dich der Bestand im
Mandanten stört; C nur, wenn du Spec 13 ohnehin erst nach dem Deployment
abschließen willst.

**Was ich dafür von dir brauche:** einen Dev-Server, der mit gesetztem
`FINALIZE_GATE_SECRET` läuft (`! FINALIZE_GATE_SECRET=<wert> npm run dev`), und
`E2E_PASSWORD` in der `.env`. Den Lauf selbst und die Auswertung übernehme ich.

**Entscheidung:** erledigt am 29.10.2026, ohne dass eine der vier Optionen nötig wurde. Mit dem lokalen Stack gibt es einen fünften Weg: Der Lauf ging gegen eine Datenbank, die `supabase db reset` wieder leert. Gate-Secret und Testpasswort setzt das Startskript lokal, ohne dass ein Wert durch Shell oder Transkript läuft. Ergebnis grün, Spec 13 ✅. Details stehen im Nachtrag der Spec.

---

# Teil 2 — Umsetzungsprotokoll: Reviews Spec 17–22 (04.10.2026)

Branch `claude/happy-gates-3uib0d`. Jeder Review lief in zwei Schritten:
erst der Bericht mit Befunden und Proben (eigener Commit), dann auf deine
Freigabe hin die Behebung (eigener Commit).

## Vorgehen je Befund

Für jeden Befund dieselben Schritte, in dieser Reihenfolge:

1. **Probe:** den Befund vor dem Fix reproduzieren (SQL als `authenticated`,
   Zwei-Sitzungen-Lauf oder Durchlauf mit App-Code). Die Ausgabe steht im
   Review-Bericht.
2. **Entscheidung:** bei mehreren Wegen kurz begründen; was über den Befund
   hinaus gilt, kommt als Eintrag in `guidelines.md`.
3. **Fix in der Datenbank:**
   - eigene Migration je Review;
   - kleine, eigene BEFORE-Trigger statt Änderungen an großen Guards;
   - Rechte auf das Nötige (Spaltenrechte, Gate-RPCs mit Server-Schlüssel);
   - RESTRICTIVE-Policies für die Lösch-Karenz;
   - zusammengesetzte Fremdschlüssel für die Mandantengrenze.
4. **Fix im Code**, falls nötig. Danach Typen aus der DB neu erzeugen
   (`src/lib/supabase/types.ts`).
5. **PII-Inventar:** jede neue Spalte in Migration und
   `references/pii-inventar.md`, geprüft mit `scripts/check-pii-inventar.ts`.
6. **SQL-Test** (`supabase/tests/NNx-….test.sql`): eine Transaktion mit
   ROLLBACK, jede Prüfung wirft `FAIL …`. Dazu ein **CI-Schritt** in
   `.github/workflows/ci.yml`. Bestehende Tests, die an den neuen Riegel
   stoßen, werden mit Kommentar und nur innerhalb ihrer Transaktion angepasst.
7. **Gegenproben:** jeden Schutz einzeln entfernen oder abschwächen; der Test
   muss an der passenden Stelle rot werden. Bleibt er grün, wird das begründet
   (doppelte Sicherung) oder der Test nachgeschärft.
8. **Durchlauf mit App-Code**, wo der Code beteiligt ist: gegen PostgREST und
   eine Storage-Attrappe (nur in der Sandbox, nicht im Repo), mit
   Test-Schreiber und Test-Schlüsseln statt DATEV-Werten.
9. **Gesamtprüfung:**
   - alle SQL-Tests, je gegen eine frisch migrierte DB;
   - `npm test`;
   - typecheck, lint, build;
   - PII-Abgleich.
10. **Bericht:** Abschnitt „Umsetzung“ im Review-Bericht, mit Gegenproben-Tabelle
    und Ausgaben. Danach Commit und Push.

## Spec 17 — Eingangsrechnungen: Fundament

Bericht `references/review-spec17-2026-10-04.md`.

- **Behoben (`cd076e2`):** S2–S5. Migration `20261004120000_spec17_review_fixes.sql`, Test `17b`.
  1. S2/S5: zusammengesetzte Fremdschlüssel für Lieferant und Import-Job, damit nichts auf einen fremden Mandanten zeigt.
  2. S4: Schreibsperre in der Lösch-Karenz, für DELETE als RESTRICTIVE-Policy.
  3. S3: Löschen nur vor der ersten Prüfung (`received`/`extracted`), danach nur noch Ablehnen.
  4. Gegenproben: fünf, jede rot.
- **Behoben (S1, `b04e62c`):** Aussteller-Snapshot am Beleg. Migration `20261005090000_spec17_supplier_snapshot.sql`, Test `17c`. Schritte:
  1. **Probe:** Lieferant eines exportierten Belegs ließ sich ändern (Bericht).
  2. **Entscheidung:** Snapshot am Beleg wie bei `buyer_*`, Stammsatz bleibt pflegbar. Kein Nachtragen für Altbestand, weil der heutige Stammsatz nicht ist, was auf dem Beleg stand.
  3. **DB:**
     - neun `supplier_*`-Spalten;
     - `persist_incoming_invoice` schreibt sie;
     - der Abgleich Datei ↔ DB vergleicht sie;
     - neue Befundart `supplier_mismatch`;
     - `supplier_key` unveränderbar.
     Der bestehende Guard und die Spaltenrechte schützen den Snapshot ohne neuen Code.
  4. **Code:** Payload mit Snapshot. `checkSupplierMaster` meldet einen IBAN-Wechsel als quittierbare Warnung. Detailseite, Liste und DATEV-Buchungstext lesen den Snapshot.
  5. **PII:** neun Zeilen.
  6. **Test `17c`** mit CI-Schritt; 4 neue Unit-Fälle.
  7. **Gegenproben:** sechs, jede rot. Eine traf zunächst die falsche Stelle (NULL-Vergleich im Test), danach nachgeschärft.
  8. **Durchlauf:** echte UBL-Dateien. Neue IBAN → Warnung, Freigabe ohne Quittung abgewiesen. Stammsatz umbenannt → Beleg und DATEV-Text unverändert.
  9. **Gesamtprüfung:** 25 SQL-Tests, 475 Unit-Tests, typecheck, lint, build, PII grün.
- **Nebenbei gefunden:** D5 zu Spec 18. Vordefinierte XML-Entities wie `&amp;` werden nicht aufgelöst (Bericht Spec 18, behoben 05.10.).
- **Behoben (N1–N3, 05.10.):** Migration `20261005120000_spec17_review_n1_n3.sql`, Test `17d` mit CI-Schritt.
  1. N1: `received_at`/`created_at` beim Anlegen `now()`, danach mit `file_sha256` unveränderbar — als Trigger, gilt für jede Rolle.
  2. N2: `tax_breakdown`/`document_allowance_charges` nur als Liste, höchstens 32 Einträge und 64 KiB.
  3. N3: `before truncate`-Trigger auf zehn GoBD-Tabellen der Eingangs- und Ausgangsseite; das Recht bleibt bei `service_role` (Grants-Baseline Spec 15).
  4. Gegenproben: je Befund rot. Die erste N3-Probe blieb grün, weil `cascade` den Trigger der abhängigen Tabelle auslöste; der Test verlangt jetzt, dass die Meldung die geprüfte Tabelle nennt.

## Spec 18 — XRechnung & ZUGFeRD einlesen

Bericht `references/review-spec18-2026-10-04.md`.

- **Behoben (`fcd2dee`):** D1–D3. Migration `20261004140000_spec18_review_fixes.sql`.
  1. D3: Der Parser fängt tiefe Verschachtelung ab (`xml_too_deep`); `readIncomingFile` wirft nie.
  2. D2: `persist_incoming_invoice` nur mit Gate. Der Hash muss dem Job entsprechen, `file_sha256` am Job ist unveränderbar.
  3. D1a: Nutzer schreiben keinen Belegsinhalt mehr, nur Status- und Zuordnungsspalten.
  4. D1b: Die Validierung vergleicht gespeicherte Zeilen mit der Datei. Weichen sie ab, entsteht `stored_differs_from_source` und sperrt die Freigabe.
  5. Tests: 17, 17b und 20 bekommen das alte Recht nur innerhalb ihrer Transaktion.
  6. Gegenproben: fünf, jede rot. Durchlauf gegen PostgREST.
- **Behoben (D5, 05.10.):** `xml/parse.ts` löst nach dem Parsen genau die fünf vordefinierten Entities und numerische Zeichenreferenzen auf, in einem Durchgang; `processEntities` bleibt aus, die DTD-Sperre in `detect.ts` bleibt. Der alte Test, der `&amp;lol;` roh erwartete, ist ersetzt. Gegenprobe: 6 rot.
- **Behoben (D4, 05.10.):** `adapters/zugferd.ts` — Obergrenze von 20 000 Objekten vor dem Laden (`pdf_too_complex`), `parseSpeed` gibt alle 100 Objekte die Event-Loop frei, Zeitgrenze 5 s (`pdf_timeout`). Kein Worker-Thread (Abwägung im Code). Gegenprobe: 2 rot.

## Spec 19 — PDF-Extraktion

Bericht `references/review-spec19-2026-10-04.md`.

- **Behoben (`c41ab7d`):** E1–E6 in `src/lib/incoming/extraction-rules.ts`.
  1. Feste Regeln für Währung, Belegart, Steuerkategorie und Zahlformat. Bei Mehrdeutigkeit `null`, nie geraten.
  2. Plausibilitätsprüfung für IBAN und USt-IdNr.
  3. Schema-Felder `documentKind`, `currency`, `taxNotes`.
  4. Neue Markierungsgründe im Review.
  5. 44 Unit-Fälle; Gegenproben: sieben, jede rot.
- **Offen:** Teil 2 (Adapter nutzt die Regeln), E7 (Gate-RPC fürs Speichern).

## Spec 20 — Prüfstufe

Bericht `references/review-spec20-2026-10-04.md`.

- **Behoben (`5673a47`):** G1, G3, A1.
  1. G1: Freigabe nur mit gelaufener Formatvalidierung (Trigger); die Neuprüfung holt eine fehlende Validierung nach.
  2. G3: Duplikat-Kandidaten nach Nummer oder ±30 Tagen, sortiert, Limit danach.
  3. A1: guidelines 029 nachgetragen.
  4. Belege: Gegenproben rot; Durchlauf mit 600 Altbelegen findet den Verdachtsfall, der alte Code nicht.
- **Behoben (G2, 05.10.):** Ebene 3b — gleiche Nummer und gleicher Bruttobetrag bei anderem `supplier_key` → `duplicate_suspected_cross_supplier` (`warning`). Eigene, eng gefasste Kandidatenabfrage nach Nummer; Index `incoming_invoices_org_number_idx`. Gegenprobe: 2 rot.

## Spec 21 — Bestellabgleich

Bericht `references/review-spec21-2026-10-04.md`.

- **Behoben (`09a00f7`):** H1–H3, H5. Migration `20261004180000_spec21_review_fixes.sql`, Test `21b`.
  1. H1a: Eine Freigabe entwertet die Prüfung der Geschwister-Belege derselben Bestellung.
  2. H1b: Mengen-Guard bei der Freigabe, mit `FOR UPDATE` auf der Bestellung; Kante inklusiv, Gutschriften ausgenommen.
  3. H2/H5: Bestellungen nur noch über die protokollierte RPC schreibbar.
  4. H3: Eine Toleranzänderung entwertet offene Prüfungen.
  5. Gegenproben: sechs, jede rot.
- **Behoben (H4, 05.10.):** `compareSupplier` in `match.ts` vergleicht USt-IdNr. mit USt-IdNr., sonst Steuernummer, sonst Namen. `error` nur bei abweichendem gemeinsamem Steuermerkmal; abweichender Name allein → `po_supplier_unverified` (`warning`). Abweichung von der Empfehlung: Der Name sperrt nicht, weil er zu tippfehleranfällig ist. Die Kandidatensuche nutzt alle Merkmale der Rechnung, auch der Summenvorschlag. Gegenprobe: 5 rot.

## Spec 22 — DATEV-Export

Bericht `references/review-spec22-2026-10-04.md` (zwei Durchgänge, vier Umsetzungsteile). Reihenfolge nach Risiko, wie im Bericht vorgeschlagen.

| Schritt | Befund | Was | Commit |
|---|---|---|---|
| 1 | L1 | Upload-Job ↔ Beleg nur beim Einlesen verknüpfbar, danach unveränderbar; Export hasht die Belegdatei nach (`source_mismatch`) | `c2bfd33` |
| 2 | L2 | Kontierungs-Guard liest den Belegstatus `for share`; Zwei-Sitzungen-Lauf mit und ohne Fix | `c2bfd33` |
| 3 | K2 | Kontierung in der Lösch-Karenz nicht löschbar (RESTRICTIVE) | `c2bfd33` |
| 4 | L3 | Belegseite zeigt nach dem Export die Konten aus dem Lauf | `c2bfd33` |
| 5 | K1 | Höchstens 20 MiB Belegdateien je Lauf, Paket unter dem Bucket-Limit (`package_too_large`) | `c2bfd33` |
| 6 | L4 (Vorschau) | Vorschau über bis zu 2 000 Belege, zeigt genau den nächsten Lauf | `c2bfd33` |
| 7 | L4 (Status) | Vermerk „außerhalb des Exports gebucht“: append-only, friert den Status ein, Anti-Join in Vorschau und Lauf; guidelines 031; Test `22c` | `97201d2` |
| 8 | K4 | Änderungsprotokoll `datev_accounting_log` für Einstellungen und Kontierung; Test `22d` | `2619131` |
| 9 | K3 | Paket nur mit Reservierung ablegen, Aufgeben bei Fehlschlag, Waisen löschen und beim nächsten Lauf aufräumen, Obergrenze 20; guidelines 032; Test `22e` | `a4d3af8` |

**K3 im Detail** (Schritte wie oben):
1. **Probe:** drei ZIPs ohne Lauf abgelegt (Bericht, erster Durchgang).
2. **Entscheidung:** Ursache statt Symptom (guidelines 032). Weder `service_role` noch ein reiner Aufräumjob.
3. **DB:**
   - Tabelle `datev_export_uploads`, Gate-RPCs zum Reservieren und Aufgeben;
   - Insert-Policy mit Reservierung;
   - Trigger auf `datev_exports`;
   - Delete-Policy nur für Waisen;
   - Listenfunktion und Obergrenze.
4. **Code:** `run.ts` räumt auf, reserviert, legt ab und schreibt fest; im Fehlerfall gibt es auf und löscht. `log.ts` bekommt `packages_removed`.
5. **PII:** Abschnitt `datev_export_uploads`.
6. **Test `22e`** mit CI-Schritt; 22 und 22c reservieren vor dem Ablegen.
7. **Gegenproben:** 14. Davon 13 rot; eine grün, weil die SELECT-Policy dieselbe Grenze zieht (dokumentiert).
8. **Durchlauf:** direkte Ablage 403; abgewiesener Lauf ohne Paketrest; Altbestand beim nächsten Lauf entfernt; Paket eines Laufs unlöschbar.
9. **Gesamtprüfung:** 24 SQL-Tests, 471 Unit-Tests, typecheck, lint, build, PII grün.

**Offen:** A1 — Formatquelle (DATEV-Buchungsstapel) und Steuerschlüssel mit dem Steuerberater (guidelines 030).

## Stand nach diesem Protokoll

- **Alle Befunde aus Spec 22 sind umgesetzt.**
- Offen aus den früheren Reviews:
  - Teil 2 und E7 (Spec 19)
  - A1 (Spec 22, Formatquelle und Steuerschlüssel)
- Am 05.10.2026 behoben: N1–N3 (17), D4 und D5 (18), G2 (20), H4 (21). Gesamtprüfung von Null: 55 Migrationen, 26 SQL-Tests, 507 Unit-Tests, typecheck, lint, build, PII grün.
- Testkorrektur: `22e` setzt `storage.allow_delete_query` wie die Storage-API — sonst wirft Supabases `protect_delete`-Trigger vor jeder Policy.
- Dazu die Visual Loops der Eingangsseiten.
