# Umsetzung — offene Entscheidung

Dieses Dokument sammelt Punkte, die **du** entscheiden musst, weil sie nicht aus
Code oder Regeln folgen. Ein Punkt bleibt hier stehen, bis er entschieden ist;
danach wandert die Entscheidung samt Begründung in `guidelines.md` oder in die
Spec und der Abschnitt verschwindet.

---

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

**Entscheidung:** _offen_
