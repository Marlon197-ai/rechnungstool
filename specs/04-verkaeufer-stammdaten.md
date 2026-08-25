# 04 — Verkäufer-Stammdaten

**Status:** ✅ — verifiziert am 26.07.2026

**Verifiziert:** 25 Logik-Checks (`getProfileReadiness`, `profileSchema`) grün · 17 Checks gegen die echte DB mit zwei Nutzern (Teilspeichern, Voll-Update, Reload-Abgleich, RLS lesend/schreibend, Umhänge-Versuch auf fremde `organization_id`) grün · `/stammdaten` in der laufenden App server-seitig gerendert, Vorbelegung und Readiness geprüft, ohne Session Redirect auf `/login` · `npm run typecheck` / `build` / `lint` grün · `get_advisors` (security) ohne neue Findings · Testnutzer wieder entfernt.

**Visual Verification (26.07.2026, `browser-use --headed`, Light + Dark):** Login über die echte UI, Formular leer (Readiness listet 8 fehlende Angaben) und gefüllt, Speichern mit Erfolgsmeldung und Umschlag der Readiness auf „Rechnungsbereit", Präfix-Warnung, Kleinunternehmer-Toggle mit vorbelegtem §19-Text, Feldfehler an USt-IdNr. und Hinweistext, Fokus- und Hover-Zustände auf Feldern und Buttons.

**Dabei gefunden und behoben:** React setzt das Formular nach einer Form Action zurück — nach einem Validierungsfehler fielen alle nicht kontrollierten Felder auf den gespeicherten Stand zurück und die Eingaben waren verloren. Die Action gibt die Rohwerte jetzt über `ProfileFormState.values` zurück, das Formular belegt daraus vor. Mit echten Tastatureingaben gegengeprüft (siehe `learning.md`).

## Ziel
Nach diesem Paket kann ein Nutzer die Stammdaten seines Mandanten pflegen: Firmierung, Adresse, Steuer-Identifikatoren (USt-IdNr. und/oder Steuernummer), Verkäufer-Kontakt (Name/Telefon/E-Mail), Rechnungspräfix und den Kleinunternehmer-Modus samt Pflicht-Hinweistext. Die Daten werden schrittweise befüllbar gespeichert; ein **Readiness-Indikator** zeigt jederzeit, ob das Profil rechnungsbereit ist und welche Pflichtfelder noch fehlen. Diese `profiles`-Zeile ist die Quelle der Verkäuferangaben für den späteren `InvoiceDraft` und den Generator.

## Abhängigkeiten
- **Spec 03** (App-Shell & Mandanten-Kontext). Die Stammdaten-Seite lebt in der Shell unter `/stammdaten` (ersetzt den Platzhalter aus 03) und liest den aktiven Mandanten über `getActiveOrg()`.
- **Spec 01/02**: Die `profiles`-Zeile existiert bereits (beim Signup leer angelegt, RLS-Policy `profile_all`). Spec 04 ist ein **Bearbeiten**-Flow — kein Anlegen, kein Löschen.

## Out of Scope
- **Käufer-/Empfängerdaten, Rechnungspositionen, Beträge** → `InvoiceDraft`/Formular (05). Hier ausschließlich Verkäufer-Stammdaten.
- **Die harte Sperre bei unvollständigem Profil** → greift beim Rechnung-Erstellen/Finalisieren (05/07). Hier nur der *Readiness-Indikator*, keine Blockade.
- **Kleinunternehmer-Ausgabepfad** (reines PDF, `tax_category` Z/AE) → 13. Hier nur das Feld `is_small_business` + Pflicht-Hinweistext; keine Auswirkung auf Erzeugung.
- **Bankverbindung (IBAN/BIC), Logo-Upload** → Backlog. Zahlungen sind projektweit out of scope (`references/design-analysis.md`); Zahlungsangaben (BG-16) werden erst aufgenommen, wenn ein konkreter Bedarf besteht.
- **Mehrere Profile pro Org, mehrere Absender-Identitäten** → nicht im MVP. Ein Profil pro Organisation (PK auf `organization_id`).

## Akzeptanzkriterien
- [x] Migration erweitert `public.profiles` um `seller_contact_name`, `seller_contact_phone`, `seller_contact_email` (alle nullable `text`); TS-Typen neu generiert; `get_advisors` (security) ohne neue Findings.
- [x] `/stammdaten` lädt die `profiles`-Zeile des aktiven Mandanten (server-seitig, RLS-gescopt) und zeigt sie im Formular vorbelegt an.
- [x] Speichern über eine Server Action (`updateProfile`), server-seitig zod-validiert. Änderungen persistieren nachweislich (Reload + DB zeigen den neuen Stand). Client-Validierung ist reine UX.
- [x] **Teilspeichern erlaubt:** ein unvollständiges Profil lässt sich speichern; die Action blockiert nicht wegen fehlender rechnungsrelevanter Felder (Ausnahme: die feldinternen Regeln unten). *Präzisiert im Review vom 02.08.2026 (B3): Drei Felder blockieren trotzdem, und zwar richtigerweise — **Land** (`char(2) NOT NULL`), **Rechnungspräfix** (`NOT NULL` plus CHECK, siehe unten) und der **§19-Hinweis**, solange der Toggle an ist. Firmierung, Adresse, Steuer-ID und Kontakt dürfen leer bleiben.*
- [x] **Readiness-Indikator:** Eine kanonische Funktion `getProfileReadiness(profile)` (wiederverwendbar durch 05/07) liefert die Liste fehlender Pflichtfelder für eine EN-16931/XRechnung-Rechnung (Firmierung, vollständige Adresse, **mindestens ein** Steuer-Identifikator, Verkäufer-Kontakt). Die UI zeigt „rechnungsbereit" bzw. die konkrete Fehlliste.
- [x] **Steuer-ID:** USt-IdNr. **oder** Steuernummer genügt für Readiness; keines von beiden → Profil ist „nicht rechnungsbereit" (aber speicherbar). USt-IdNr. mit DE-Präfix wird leicht formatgeprüft (`DE` + 9 Ziffern); nicht-deutsche Formate werden nicht blockiert.
- [x] **Rechnungspräfix** ist editierbar; beim Ändern erscheint ein Hinweis, dass ein neues Präfix eine **neue Zählsequenz** startet (Zählerschlüssel `(organization_id, prefix, year)`, GoBD-Gaplessness bleibt pro Präfix/Jahr gewahrt). Der neue Präfix persistiert.
- [x] **Kleinunternehmer:** `is_small_business`-Toggle. Ist er an, erscheint `small_business_note`, vorbelegt mit einem Standard-§19-UStG-Hinweistext, und ist **Pflicht** (Speichern blockiert, wenn leer, solange der Toggle an ist). Ist er aus, ist der Hinweistext nicht erforderlich.
- [x] **RLS-Isolation:** Ein Nutzer kann ausschließlich das Profil seines Mandanten lesen/ändern; ein Schreibversuch auf eine fremde `organization_id` greift nicht (Nachweis mit zweitem Kontext).
- [x] Zustände sind gestaltet: Ladezustand, Speichern-Pending, Erfolgsmeldung, Fehlerzustand (server-seitiger Validierungsfehler sichtbar am Feld). Kein roher Fehler, kein stiller Erfolg. *Präzisiert im Review vom 02.08.2026 (B4): „Ladezustand" meint hier den Speichern-Pending-Zustand („Wird gespeichert…"), der existiert. Eine eigene `loading.tsx` für `/stammdaten` — die `dashboard`, `rechnungen` und `umsatz` haben — steht als offener Punkt im Backlog, nicht als unerfülltes Kriterium.*
- [x] Visual Verification (Light **und** Dark): Formular gefüllt/leer, Fokus/Hover auf Feldern und Buttons, Toggle an/aus, Readiness „bereit" vs. „unvollständig", Präfix-Warnung. Gegen `rules/design-system.md` geprüft.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** exakte Verkäufer-Pflichtfelder für EN-16931/XRechnung (BG-4 Adresse, BG-6 Verkäufer-Kontakt BT-41/42/43, BT-31 USt-IdNr., BT-32 Steuernummer) und das USt-IdNr.-Format — nicht aus dem Gedächtnis. Ergebnis fließt in `getProfileReadiness` und die Validierung.
2. **Migration `profiles_seller_contact`:** drei nullable Kontaktspalten ergänzen; per MCP anwenden, `get_advisors` prüfen, TS-Typen neu generieren.
3. **Readiness-Logik:** `src/lib/profile/readiness.ts` mit `getProfileReadiness(profile)` — reine Funktion, gibt fehlende Pflichtfelder strukturiert zurück. Einzige Quelle der „rechnungsbereit"-Definition.
4. **Zod-Schema** `src/lib/profile/schema.ts` — Feldvalidierung (USt-IdNr.-Softcheck, `small_business_note` bedingt Pflicht), Basis für die Server Action.
5. **Server Action** `updateProfile` (`src/lib/profile/actions.ts`, `"use server"`): zod-validiert, aktualisiert die Profilzeile des aktiven Mandanten (RLS-gescopt), gibt Feldfehler/Erfolg zurück.
6. **UI** `(app)/stammdaten/page.tsx` (Server Component, lädt Profil) + Formular-Client-Komponente mit Abschnitten: Firmierung · Adresse · Steuer · Verkäufer-Kontakt · Rechnungseinstellungen (Präfix + Warnung, Kleinunternehmer-Toggle + Hinweistext). shadcn-Formfelder auf Theme-Tokens.
7. **Readiness-Anzeige** in der Seite (Badge/Checkliste), gespeist aus `getProfileReadiness`.
8. **Verifikation** nach `rules/verification.md`, Typ „UI-Komponente" + „Schema/RLS" + Build-Gate.

## Validation
- **Persistenz:** Felder ausfüllen → speichern → Reload zeigt Werte; `execute_sql` bestätigt den DB-Stand.
- **Teilspeichern + Readiness:** nur Firmierung ausfüllen, Rest leer → Speichern gelingt, Readiness listet die fehlenden Pflichtfelder. Danach vervollständigen → „rechnungsbereit".
- **Steuer-ID-Regel:** weder USt-IdNr. noch Steuernummer → nicht rechnungsbereit, aber speicherbar. Ungültige DE-USt-IdNr. (`DE123`) → Feldhinweis; gültige (`DE123456789`) → ok; ausländisches Format → nicht blockiert.
- **Präfix:** Präfix ändern → Warnung sichtbar, Speichern persistiert; kurz gegenprüfen, dass eine spätere Finalisierung (07, hier nur konzeptionell) unter neuem Präfix bei `-0001` startet.
- **Kleinunternehmer:** Toggle an, Hinweis leeren → Speichern blockiert mit Feldfehler; Standardtext vorhanden → Speichern ok; Toggle aus → Hinweis nicht erforderlich.
- **RLS:** zweiter Nutzer/Kontext → sieht/ändert das fremde Profil nicht (Muster wie Spec 01/02).
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark) über alle Zustände.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/invoicing.md` — Rechnungsnummern/Präfix (Zählerschlüssel `(org, prefix, year)`), Kleinunternehmer (011), Verkäuferangaben als Basis des `InvoiceDraft`.
- `rules/security.md` — RLS pro Mandant, server-seitige Validierung, keine PII in Logs.
- `rules/code-conventions.md` — Server Components Default, Mutation über Server Action, kein `any`, externe Eingaben zod-validiert.
- `rules/design-system.md` — Formfelder, Fokus/Hover, Zustände, deutsche Notation/Sprache.
- `rules/verification.md` — Typ „UI-Komponente" + „Schema/RLS".
- Context7 MCP — Pflicht bei EN-16931/XRechnung-Verkäuferfeldern und USt-IdNr.-Format.

## Debrief

**Was länger gedauert hat:** Die Verifikation, nicht der Bau. Testnutzer anzulegen scheiterte zweimal — GoTrue lehnt `example.com` als Domain ab, danach griff das E-Mail-Rate-Limit. Der Weg über direktes SQL in `auth.users` funktioniert, braucht aber leere Strings in allen Token-Spalten, sonst scheitert die Anmeldung mit „Database error querying schema" (→ `learning.md`).

**Falsche Annahme:** Dass ein grünes Build-Gate belegt, dass die Seite rendert. `initialProfileFormState` als `const` neben der Action war ein Verstoß gegen die `"use server"`-Regel („nur async Funktionen exportieren") — HTTP 500 beim ersten echten Request, während `typecheck`, `lint` und `build` grün waren. Konsequenz: mindestens ein echter Request pro neuer Route gehört in jede Verifikation, nicht nur ins Visual-Verification-Ritual.

**Abweichung von der Spec, bewusst:** `getProfileReadiness` prüft zusätzlich den §19-Hinweis, wenn `is_small_business` an ist. Die Spec zählt nur vier Gruppen auf, aber das Speichern erzwingt den Hinweis ohnehin — die Readiness deckt damit den Fall ab, dass eine Zeile nicht über dieses Formular entstanden ist. Eine §19-Rechnung ohne Hinweistext ist nicht rechtskonform, und 07 fragt dieselbe Funktion.

**Nebenbefund:** `zod` war nur transitiv installiert und stand nicht in `package.json`, obwohl Spec 02 direkt dagegen importiert. Als Direktabhängigkeit ergänzt.

**Aus dem Rahmen gefallen:** Der tweakcn-Export kam mitten in der Umsetzung und ließ sich nicht 1:1 übernehmen (guidelines 022). Das gehört fachlich zu Spec 03, ist hier aber miterledigt worden, weil Spec 04 sonst auf einem Theme gebaut hätte, das gleich wieder ausgetauscht wird.
