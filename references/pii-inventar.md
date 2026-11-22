# PII-Inventar

**Stand:** 13.08.2026 · **Quelle:** Spec 14, guidelines 015/020

Jede Spalte im Geltungsbereich trägt **genau eine** Klassifikation. Was hier nicht steht, existiert für die Löschroutine nicht — und genau das ist der Grund für den Drift-Test: eine Löschroutine, die eine neue PII-Spalte stillschweigend übersieht, ist schlimmer als keine, weil sie erfüllt aussieht.

## Die vier Klassen

| Klasse | Bedeutung |
|---|---|
| `anonymisieren` | Die Zeile bleibt, der Wert wird überschrieben oder geleert. |
| `hart loeschen` | Die Zeile verschwindet. Keine Aufbewahrungspflicht, also greift Datenminimierung. |
| `aufbewahren` | Bleibt 10 Jahre unverändert liegen (bzw. dient dem Nachweis der Löschung selbst). |
| `keine pii` | Kein Personenbezug — technische Schlüssel, Zeitstempel, Formatangaben. |

**Die Klassifikation nennt den Regelfall.** Bedingte Fälle stehen in der Begründungsspalte und sind in `private.execute_due_deletions()` nachvollziehbar. Zwei davon gibt es:

1. **`public.invoices` / `public.invoice_items`** sind `aufbewahren` — Entwürfe (`status = 'draft'`) tragen aber keinen Beleg und werden hart gelöscht.
2. **`public.import_jobs`** ist im PII-Teil `hart loeschen` — gehört der Job zu einer aufbewahrten Rechnung, bleibt er samt Quelldatei 10 Jahre (guidelines 014, Nachweis der Herkunft der Rechnungsdaten).

## Geltungsbereich und Durchsetzung

Der Geltungsbereich ist ein **Prädikat**, keine Liste (`private.pii_scope_columns`): alles in `public` und `private`, dazu `auth.users`, `auth.identities` und `storage.objects`. Eine neue Tabelle in `public` fällt damit automatisch hinein und lässt den Drift-Test rot werden, statt unbemerkt danebenzuliegen.

| Artefakt | Rolle |
|---|---|
| `private.pii_inventory` | Maschinenlesbare Fassung, per Migration gesetzt |
| `supabase/tests/14-pii-inventar.test.sql` | Drift-Test: Schema ↔ Inventar, beide Richtungen |
| `scripts/check-pii-inventar.ts` | Abgleich dieses Dokuments ↔ `private.pii_inventory` |
| dieses Dokument | Begründung und Rechtsgrundlage |

**Nicht im Geltungsbereich, aber vom Lauf behandelt:** die übrigen GoTrue-Tabellen `auth.sessions`, `auth.refresh_tokens`, `auth.mfa_factors`, `auth.one_time_tokens`, `auth.flow_state` und `auth.audit_log_entries`. Sie werden für den betroffenen Nutzer **vollständig hart gelöscht** (Sitzungen, Tokens, Anmeldeprotokoll mit E-Mail und IP). Spaltenweise klassifiziert sind sie bewusst nicht: Es sind GoTrue-Interna, deren Spalten sich mit Plattform-Updates ändern, und ein Zeilen-Totallöschen braucht keine Spaltenentscheidung.

---

## `public.organizations`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | keine pii | Zeitpunkt der Anlage, nach der Anonymisierung ohne Personenbezug. |
| `deleted_at` | keine pii | Soft-Delete-Marker; wird vom Lauf gesetzt. |
| `id` | keine pii | Technischer Schluessel; bleibt als Anker der aufbewahrten Belege bestehen. |
| `name` | anonymisieren | Firmierung kann eine natuerliche Person sein (Einzelunternehmer). |

## `public.memberships`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | keine pii | Zeitpunkt der Zuordnung. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `role` | keine pii | Rollenwert ohne Personenbezug. |
| `user_id` | aufbewahren | Pseudonym. Faellt die Zuordnung weg, greift keine RLS-Policy mehr und die aufbewahrten Belege waeren fuer niemanden erreichbar (guidelines 015). |

## `public.profiles`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `address_line1` | anonymisieren | Anschrift des Verkaeufers. |
| `address_line2` | anonymisieren | Anschrift des Verkaeufers. |
| `city` | anonymisieren | Anschrift des Verkaeufers. |
| `country_code` | keine pii | Laendercode allein ist nicht personenbezogen; die Anschrift selbst wird anonymisiert. |
| `created_at` | keine pii | Zeitpunkt der Anlage. |
| `invoice_prefix` | keine pii | Formatbaustein der Rechnungsnummer. |
| `is_small_business` | anonymisieren | Steuerlicher Status des Inhabers; wird auf den Default zurueckgesetzt. |
| `legal_name` | anonymisieren | Firmierung des Verkaeufers; bei Einzelunternehmern der Klarname. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `postal_code` | anonymisieren | Anschrift des Verkaeufers. |
| `seller_contact_email` | anonymisieren | E-Mail BT-43. |
| `seller_contact_name` | anonymisieren | Kontaktname BT-41. |
| `seller_contact_phone` | anonymisieren | Telefonnummer BT-42. |
| `small_business_note` | anonymisieren | Frei formulierter Hinweistext, kann Namen enthalten. |
| `tax_number` | anonymisieren | Steuernummer ist ein Steuermerkmal des Verkaeufers. |
| `vat_id` | anonymisieren | USt-IdNr. ist ein Steuermerkmal des Verkaeufers. |

## `public.invoices`

Vollständig `aufbewahren`. Das gilt ausdrücklich auch für die **Käuferdaten** — sie sind PII eines Dritten, aber Pflichtangabe auf dem Beleg und damit aufbewahrungspflichtig. Entwürfe werden hart gelöscht.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `artifact_pdf_path` | aufbewahren | Verweis auf das archivierte Belegartefakt. |
| `artifact_xml_path` | aufbewahren | Verweis auf das archivierte Belegartefakt. |
| `buyer_address_line1` | aufbewahren | Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG. |
| `buyer_address_line2` | aufbewahren | Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG. |
| `buyer_city` | aufbewahren | Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG. |
| `buyer_country_code` | aufbewahren | Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG. |
| `buyer_email` | aufbewahren | Zustelladresse des Belegs, Bestandteil der Aufzeichnung. |
| `buyer_name` | aufbewahren | Kaeuferdaten, §14 Abs. 4 Nr. 1 UStG — PII des Empfaengers, aufbewahrungspflichtig. |
| `buyer_postal_code` | aufbewahren | Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG. |
| `buyer_reference` | aufbewahren | Leitweg-ID des Empfaengers, Bestandteil des Belegs. |
| `buyer_vat_id` | aufbewahren | USt-IdNr. des Empfaengers, §14 Abs. 4 Nr. 2 UStG. |
| `cancelled_at` | aufbewahren | Storno-Zeitpunkt, GoBD-Nachvollziehbarkeit. |
| `cancelled_by_invoice_id` | aufbewahren | Storno-Verkettung, GoBD-Nachvollziehbarkeit. |
| `cancels_invoice_id` | aufbewahren | Storno-Verkettung, GoBD-Nachvollziehbarkeit. |
| `created_at` | aufbewahren | Entstehungszeitpunkt des Belegs. |
| `currency` | aufbewahren | Bestandteil des Belegs. |
| `document_type` | aufbewahren | Belegart (380/384), Pflichtangabe. |
| `finalized_at` | aufbewahren | Zeitpunkt der Festschreibung, GoBD. |
| `id` | aufbewahren | §147 Abs. 1 Nr. 3 AO i. V. m. §14b UStG: 10 Jahre. Entwuerfe (status = draft) tragen keinen Beleg und werden hart geloescht. |
| `is_small_business` | aufbewahren | Steuerstatus zum Belegzeitpunkt, Bestandteil der Aufzeichnung. |
| `issue_date` | aufbewahren | Rechnungsdatum, §14 Abs. 4 Nr. 3 UStG. |
| `notes` | aufbewahren | Belegtext BT-22. |
| `number` | aufbewahren | Rechnungsnummer, §14 Abs. 4 Nr. 4 UStG. |
| `organization_id` | aufbewahren | Zuordnung des aufbewahrungspflichtigen Belegs. |
| `output_mode` | aufbewahren | Ausgabepfad des Belegs, Nachweis des angewandten Gates. |
| `quote_id` | aufbewahren | Verweis auf das zugrunde liegende Angebot, Bestandteil des Belegs. |
| `replaces_invoice_id` | aufbewahren | Neuausstellungs-Verkettung, GoBD-Nachvollziehbarkeit. |
| `seller_snapshot` | aufbewahren | Eingefrorene Verkaeuferdaten des Belegs — genau die Daten, die in profiles anonymisiert werden, hier aber aufbewahrungspflichtig sind. |
| `service_date` | aufbewahren | Leistungsdatum, §14 Abs. 4 Nr. 6 UStG. |
| `small_business_note` | aufbewahren | Befreiungsgrund BT-120, Pflichtangabe auf dem Beleg. |
| `spec_version` | aufbewahren | Formatnachweis des archivierten Belegs. |
| `status` | aufbewahren | Belegzustand, Teil der aufbewahrungspflichtigen Aufzeichnung. |
| `tax_breakdown` | aufbewahren | Steueraufschluesselung, §14 Abs. 4 Nr. 8 UStG. |
| `total_gross` | aufbewahren | Betrag, Bestandteil des Belegs. |
| `total_net` | aufbewahren | Betrag, §14 Abs. 4 Nr. 7/8 UStG. |
| `total_tax` | aufbewahren | Betrag, §14 Abs. 4 Nr. 8 UStG. |

## `public.invoice_items`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | aufbewahren | Entstehungszeitpunkt der Position. |
| `description` | aufbewahren | Leistungsbeschreibung, §14 Abs. 4 Nr. 5 UStG. |
| `id` | aufbewahren | Positionen sind Bestandteil des aufbewahrungspflichtigen Belegs. |
| `invoice_id` | aufbewahren | Zuordnung zum Beleg. |
| `line_net` | aufbewahren | Positionsbetrag, Bestandteil des Belegs. |
| `position` | aufbewahren | Bestandteil des Belegs. |
| `quantity` | aufbewahren | Menge, §14 Abs. 4 Nr. 5 UStG. |
| `tax_category` | aufbewahren | Steuerkategorie BT-151. |
| `tax_rate` | aufbewahren | Steuersatz, §14 Abs. 4 Nr. 8 UStG. |
| `unit_code` | aufbewahren | Einheit BT-130. |
| `unit_price` | aufbewahren | Einzelpreis, Bestandteil des Belegs. |

## `public.invoice_counters`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `last_value` | aufbewahren | Nachweis der Lueckenlosigkeit des Nummernkreises (GoBD). |
| `organization_id` | aufbewahren | Nachweis der Lueckenlosigkeit des Nummernkreises (GoBD). |
| `prefix` | aufbewahren | Nachweis der Lueckenlosigkeit des Nummernkreises (GoBD). |
| `year` | aufbewahren | Nachweis der Lueckenlosigkeit des Nummernkreises (GoBD). |

## `public.quotes`

Vollständig `aufbewahren` (Spec 23 A/B, guidelines 035). Versendete Angebote sind Handelsbriefe (§257 HGB), Angebote mit Rechnung deren Grundlage. Seit dem Security-Review Spec 23 (I1, Entscheidung des Betreibers 22.11.2026) löscht der Lauf in Schritt B3a **nur nie versendete Entwürfe ohne Nummer** samt Positionen — sie sind kein Handelsbrief und tragen Daten Dritter ohne Aufbewahrungspflicht. Versendete oder nummerierte Angebote bleiben samt Positionen und abgelegtem PDF; ebenso ein Entwurf, auf den ein bleibendes Angebot als Vorversion zeigt. Die Spaltenklassen bleiben `aufbewahren` — die Ausnahme regelt der Lauf (wie bei `invoices`).

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `buyer_address_line1` | aufbewahren | Anschrift des Empfaengers, Handelsbrief. |
| `buyer_address_line2` | aufbewahren | Anschrift des Empfaengers, Handelsbrief. |
| `buyer_city` | aufbewahren | Anschrift des Empfaengers, Handelsbrief. |
| `buyer_country_code` | aufbewahren | Anschrift des Empfaengers, Handelsbrief. |
| `buyer_email` | aufbewahren | Zustelladresse, Handelsbrief. |
| `buyer_name` | aufbewahren | Empfaenger des Angebots, Handelsbrief (§257 HGB) — PII eines Dritten. |
| `buyer_postal_code` | aufbewahren | Anschrift des Empfaengers, Handelsbrief. |
| `buyer_reference` | aufbewahren | Leitweg-ID oder Referenz des Empfaengers, Handelsbrief. |
| `buyer_vat_id` | aufbewahren | USt-IdNr. des Empfaengers, Handelsbrief. |
| `created_at` | aufbewahren | Entstehungszeitpunkt. |
| `currency` | aufbewahren | Waehrung. |
| `decided_at` | aufbewahren | Zeitpunkt der Kundenentscheidung. |
| `id` | aufbewahren | Technischer Schluessel; Anker der Rechnung (invoices.quote_id). |
| `intro` | aufbewahren | Einleitungstext des Angebots, Handelsbrief. |
| `is_small_business` | aufbewahren | Steuerlicher Status des Angebots. |
| `issue_date` | aufbewahren | Angebotsdatum. |
| `notes` | aufbewahren | Bemerkung des Angebots, Handelsbrief. |
| `number` | aufbewahren | Angebotsnummer, Verweis in der Rechnung (BT-22). |
| `numbered_at` | aufbewahren | Zeitpunkt der Nummernvergabe. |
| `organization_id` | aufbewahren | Zuordnung zum Mandanten. |
| `pdf_path` | aufbewahren | Ablagepfad des versendeten Angebots (Handelsbrief, §257 HGB). |
| `pdf_sha256` | aufbewahren | Pruefsumme des versendeten Angebots. |
| `sent_at` | aufbewahren | Zeitpunkt des Versendens, Handelsbrief. |
| `small_business_note` | aufbewahren | Hinweistext §19 UStG. |
| `status` | aufbewahren | Bearbeitungsstand ohne Personenbezug. |
| `supersedes_quote_id` | aufbewahren | Technischer Schluessel der Vorversion. |
| `tax_breakdown` | aufbewahren | Steueraufschluesselung des Angebots. |
| `total_gross` | aufbewahren | Angebotssumme. |
| `total_net` | aufbewahren | Angebotssumme. |
| `total_tax` | aufbewahren | Angebotssumme. |
| `valid_until` | aufbewahren | Bindefrist des Angebots. |


## `public.quote_items`

Teilt das Schicksal des Angebots (cascade); seit Spec 23 B löscht der Lauf auch sie nicht mehr.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | aufbewahren | Entstehungszeitpunkt der Position. |
| `description` | aufbewahren | Leistungsbeschreibung des Angebots. |
| `id` | aufbewahren | Positionen sind Bestandteil des Angebots. |
| `line_net` | aufbewahren | Positionsbetrag. |
| `position` | aufbewahren | Bestandteil des Angebots. |
| `quantity` | aufbewahren | Menge. |
| `quote_id` | aufbewahren | Zuordnung zum Angebot. |
| `tax_category` | aufbewahren | Steuerkategorie. |
| `tax_rate` | aufbewahren | Steuersatz. |
| `unit_code` | aufbewahren | Einheit. |
| `unit_price` | aufbewahren | Einzelpreis. |


## `public.quote_counters`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `last_value` | aufbewahren | Nachweis der vergebenen Angebotsnummern. |
| `organization_id` | aufbewahren | Nachweis der vergebenen Angebotsnummern. |
| `year` | aufbewahren | Nachweis der vergebenen Angebotsnummern. |


## `public.quote_pdf_uploads`

Spec 23 B: Reservierung eines Angebots-PDF-Uploads samt erwartetem SHA-256 (Muster Review B4). Unveränderbar.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `id` | keine pii | Technischer Schluessel. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `quote_id` | keine pii | Technischer Schluessel. |
| `reserved_at` | keine pii | Zeitpunkt der Reservierung. |
| `reserved_by` | aufbewahren | Nutzerkennung der ausloesenden Person; pseudonym. Nachvollziehbarkeit der Ablage. |
| `sha256` | keine pii | Pruefsumme des erzeugten Dokuments. |


## `public.mail_settings`

Spec 24 (guidelines 036): Mail-Vorlagen je Mandant. Keine Aufbewahrungspflicht; Vorlagentexte können Namen enthalten (Grußformel). Der Lauf löscht die Zeile hart (Schritt B4a).

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `default_way` | hart loeschen | Einstellung, faellt mit der Zeile. |
| `invoice_body` | hart loeschen | Vorlagentext, kann Namen enthalten (Grussformel); keine Aufbewahrungspflicht. |
| `invoice_subject` | hart loeschen | Vorlagentext, kann Namen enthalten; keine Aufbewahrungspflicht. |
| `organization_id` | hart loeschen | Vorlagen ohne Aufbewahrungspflicht; der Loeschlauf entfernt die Zeile. |
| `quote_body` | hart loeschen | Vorlagentext, kann Namen enthalten (Grussformel); keine Aufbewahrungspflicht. |
| `quote_subject` | hart loeschen | Vorlagentext, kann Namen enthalten; keine Aufbewahrungspflicht. |
| `updated_at` | hart loeschen | Zeitstempel, faellt mit der Zeile. |


## `public.document_dispatch_log`

Spec 24 (guidelines 036): Versandprotokoll je Beleg, nur Einfügen. Nachweis zum aufbewahrten Beleg; enthält weder Empfänger noch Betreff.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | aufbewahren | Zeitpunkt des Versandereignisses, Nachweis zum Beleg. |
| `created_by` | aufbewahren | Nutzerkennung der handelnden Person; pseudonym. Nachweis des Versands zum aufbewahrten Beleg. |
| `event` | keine pii | Ereignisart. |
| `format` | keine pii | Format des Anhangs. |
| `id` | keine pii | Technischer Schluessel. |
| `invoice_id` | keine pii | Technischer Schluessel des Belegs. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `quote_id` | keine pii | Technischer Schluessel des Belegs. |
| `way` | keine pii | Versandweg. |

## `public.import_jobs`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `claimed_at` | keine pii | Lease-Zeitpunkt. |
| `claimed_by` | keine pii | Worker-Kennung. |
| `created_at` | keine pii | Zeitpunkt des Uploads. |
| `error_code` | keine pii | Maschinenlesbarer Fehlerbezeichner; der CHECK haelt Dokumentinhalt heraus. |
| `error_text` | hart loeschen | Kann Dateiinhalt widerspiegeln; teilt das Schicksal des Jobs. |
| `extraction_result` | hart loeschen | Extrahierter Rechnungsinhalt inkl. Kaeuferdaten. Ausnahme: gehoert der Job zu einer aufbewahrten Rechnung, bleibt er als Nachweis der Herkunft (guidelines 014). |
| `field_confidence` | hart loeschen | Feldbezogene Guete zum extrahierten Inhalt; teilt dessen Schicksal. |
| `file_sha256` | hart loeschen | Fingerabdruck der hochgeladenen Datei; teilt das Schicksal des Jobs. Am aufbewahrten Beleg steht derselbe Wert in incoming_invoices.file_sha256. |
| `file_type` | keine pii | Dateityp. |
| `id` | keine pii | Technischer Schluessel. |
| `incoming_invoice_id` | keine pii | Technischer Schluessel; entscheidet wie invoice_id, ob der Job aufbewahrt wird. |
| `invoice_id` | keine pii | Technischer Schluessel; entscheidet, ob der Job aufbewahrt wird. |
| `kind` | keine pii | Welche Richtung der Job bedient; Steuerwert ohne Personenbezug. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `original_filename` | hart loeschen | Vom Nutzer vergebener Dateiname, kann Namen enthalten. |
| `restart_count` | keine pii | Zaehler der Neustarts durch den Nutzer. |
| `retry_count` | keine pii | Zaehler der Extraktionsversuche. |
| `source_path` | hart loeschen | Zeigt auf die Quelldatei; Job und Datei werden geloescht. Ausnahme: gehoert der Job zu einer aufbewahrten Rechnung, bleibt beides 10 Jahre (guidelines 014). |
| `status` | keine pii | Zustand der Pipeline. |
| `worker_route` | keine pii | Technische Route des Jobs (fester Wert). |

## `public.suppliers`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `address_line1` | aufbewahren | Anschrift des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG. |
| `address_line2` | aufbewahren | Anschrift des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG. |
| `city` | aufbewahren | Anschrift des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG. |
| `country_code` | aufbewahren | Bestandteil der Anschrift auf dem aufbewahrten Beleg. |
| `created_at` | aufbewahren | Entstehungszeitpunkt des Stammsatzes, GoBD-Nachvollziehbarkeit. |
| `iban` | aufbewahren | Zahlungsangabe des Belegs (BT-84); Teil der aufbewahrten Aufzeichnung. |
| `id` | aufbewahren | Technischer Schluessel des Lieferanten am aufbewahrungspflichtigen Eingangsbeleg. |
| `name` | aufbewahren | Name des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG — PII, aber aufbewahrungspflichtig. |
| `organization_id` | aufbewahren | Zuordnung des aufbewahrungspflichtigen Belegs. |
| `postal_code` | aufbewahren | Anschrift des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG. |
| `supplier_key` | aufbewahren | Abgeleitet aus USt-IdNr., Steuernummer, IBAN oder Firmierung; teilt deren Schicksal. Enthaelt im Einzelfall eine Bankverbindung; Rechtsgrundlage wie bei suppliers.iban (Art. 6 Abs. 1 lit. b und c DSGVO i. V. m. § 147 AO). |
| `tax_number` | aufbewahren | Steuernummer des Ausstellers, § 14 Abs. 4 Nr. 2 UStG. |
| `vat_id` | aufbewahren | USt-IdNr. des Ausstellers, § 14 Abs. 4 Nr. 2 UStG — Voraussetzung des Vorsteuerabzugs. |

## `public.incoming_invoices`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `buyer_address_line1` | aufbewahren | Anschrift des Leistungsempfaengers, § 14 Abs. 4 Nr. 1 UStG. |
| `buyer_address_line2` | aufbewahren | Anschrift des Leistungsempfaengers, § 14 Abs. 4 Nr. 1 UStG. |
| `buyer_city` | aufbewahren | Anschrift des Leistungsempfaengers, § 14 Abs. 4 Nr. 1 UStG. |
| `buyer_country_code` | aufbewahren | Bestandteil der Anschrift auf dem aufbewahrten Beleg. |
| `buyer_name` | aufbewahren | Name des Leistungsempfaengers auf dem Beleg, § 14 Abs. 4 Nr. 1 UStG; bei Einzelunternehmern der Klarname. |
| `buyer_postal_code` | aufbewahren | Anschrift des Leistungsempfaengers, § 14 Abs. 4 Nr. 1 UStG. |
| `buyer_reference` | aufbewahren | Kaeuferreferenz des Belegs (BT-10), Bestandteil der Aufzeichnung. |
| `buyer_vat_id` | aufbewahren | USt-IdNr. des Leistungsempfaengers (BT-48), Bestandteil des Belegs. |
| `checked_at` | aufbewahren | Zeitpunkt der letzten Pruefung, GoBD-Nachvollziehbarkeit. |
| `checks_stale` | keine pii | Steuerwert: ob das Pruefergebnis noch gilt. |
| `created_at` | aufbewahren | Entstehungszeitpunkt des Datensatzes. |
| `currency` | aufbewahren | Bestandteil des Belegs. |
| `datev_document_id` | aufbewahren | Beleg-ID der Verknuepfung Buchung/Beleg im DATEV-Export, GoBD-Nachvollziehbarkeit. |
| `document_allowance_charges` | aufbewahren | Nachlaesse und Zuschlaege auf Belegebene (BG-20/21), § 14 Abs. 4 Nr. 7 UStG. |
| `document_allowance_total` | aufbewahren | Ausgewiesener Betrag (BT-107), Bestandteil des Belegs. |
| `document_charge_total` | aufbewahren | Ausgewiesener Betrag (BT-108), Bestandteil des Belegs. |
| `document_due_payable` | aufbewahren | Ausgewiesener Zahlbetrag, Bestandteil des Belegs. |
| `document_grand_total` | aufbewahren | Ausgewiesener Betrag, Bestandteil des Belegs. |
| `document_line_total` | aufbewahren | Ausgewiesener Betrag, § 14 Abs. 4 Nr. 7 UStG. |
| `document_prepaid_amount` | aufbewahren | Ausgewiesener Betrag (BT-113), Bestandteil des Belegs. |
| `document_rounding_amount` | aufbewahren | Ausgewiesener Betrag (BT-114), Bestandteil des Belegs. |
| `document_tax_basis_total` | aufbewahren | Ausgewiesener Betrag, § 14 Abs. 4 Nr. 7 UStG. |
| `document_tax_total` | aufbewahren | Ausgewiesener Steuerbetrag, § 14 Abs. 4 Nr. 8 UStG. |
| `document_type` | aufbewahren | Belegart (380/381/384), Pflichtangabe. |
| `duplicate_of_id` | aufbewahren | Verkettung zweier Belege (Duplikat), GoBD-Nachvollziehbarkeit. |
| `exported_at` | aufbewahren | Zeitpunkt der Uebergabe an die Buchhaltung, GoBD. |
| `external_number` | aufbewahren | Rechnungsnummer des Ausstellers, § 14 Abs. 4 Nr. 4 UStG. |
| `external_number_normalized` | aufbewahren | Normalisierte Fassung derselben Nummer; teilt deren Schicksal. |
| `field_confidence` | aufbewahren | Bewertung der Extraktion je Feld; das Feld alternative kann Dokumentinhalt tragen. Teil der Aufzeichnung zur Erfassung, GoBD. |
| `file_sha256` | aufbewahren | Fingerabdruck der Belegdatei; Nachweis der Unveraendertheit (GoBD). |
| `id` | aufbewahren | § 147 Abs. 1 Nr. 4 AO i. V. m. § 14b Abs. 1 UStG: empfangene Rechnungen 10 Jahre. |
| `issue_date` | aufbewahren | Rechnungsdatum, § 14 Abs. 4 Nr. 3 UStG. |
| `organization_id` | aufbewahren | Zuordnung des aufbewahrungspflichtigen Belegs. |
| `po_assignment` | aufbewahren | Ob die Zuordnung automatisch oder von Hand entstand, GoBD-Nachvollziehbarkeit. |
| `po_match_status` | aufbewahren | Ergebnis des Bestellabgleichs, GoBD-Nachvollziehbarkeit der Rechnungspruefung. |
| `profile_id` | aufbewahren | Profilkennung des Belegs (ZUGFeRD-/XRechnung-URN), Bestandteil der aufbewahrten Aufzeichnung. |
| `purchase_order_id` | aufbewahren | Zuordnung zur Bestellung, GoBD-Nachvollziehbarkeit der Rechnungspruefung. |
| `purchase_order_reference` | aufbewahren | Bestellnummer (BT-13), Grundlage des Abgleichs und Bestandteil des Belegs. |
| `received_at` | aufbewahren | Eingangszeitpunkt des Belegs, GoBD. |
| `rejected_at` | aufbewahren | Zeitpunkt der Ablehnung, GoBD. |
| `rejected_by` | aufbewahren | Nutzerkennung der ablehnenden Person; pseudonym, nach Kontoloeschung auf einen anonymisierten Nutzer zeigend. GoBD-Nachvollziehbarkeit. |
| `rejection_note` | aufbewahren | Freitext zur Ablehnung; kann Namen enthalten. Teil der aufbewahrten Aufzeichnung zum Beleg. |
| `rejection_reason` | aufbewahren | Grund der Ablehnung aus fester Liste, GoBD-Nachvollziehbarkeit. |
| `service_date` | aufbewahren | Leistungsdatum, § 14 Abs. 4 Nr. 6 UStG. |
| `service_period_end` | aufbewahren | Leistungszeitraum, § 14 Abs. 4 Nr. 6 UStG. |
| `service_period_start` | aufbewahren | Leistungszeitraum, § 14 Abs. 4 Nr. 6 UStG. |
| `source` | aufbewahren | Herkunft des Belegs, GoBD-Nachvollziehbarkeit der Erfassung. |
| `source_snapshot` | aufbewahren | Beleginhalt, wie er beim Einlesen ankam (Aussteller, Empfaenger, Positionen); Nachvollziehbarkeit jeder Korrektur, GoBD. |
| `status` | aufbewahren | Belegzustand, Teil der aufbewahrungspflichtigen Aufzeichnung. |
| `supplier_id` | aufbewahren | Zuordnung zum Rechnungsaussteller. |
| `supplier_key` | aufbewahren | Abgeleitet aus den Steuermerkmalen, der IBAN oder der Firmierung des Ausstellers; teilt deren Schicksal. Redundante Kopie von suppliers.supplier_key. |
| `supplier_address_line1` | aufbewahren | Anschrift des Ausstellers, wie auf dem Beleg (BT-35), § 14 Abs. 4 Nr. 1 UStG. |
| `supplier_address_line2` | aufbewahren | Anschrift des Ausstellers, wie auf dem Beleg (BT-36), § 14 Abs. 4 Nr. 1 UStG. |
| `supplier_city` | aufbewahren | Ort des Ausstellers, wie auf dem Beleg (BT-37), § 14 Abs. 4 Nr. 1 UStG. |
| `supplier_country_code` | aufbewahren | Land des Ausstellers, wie auf dem Beleg (BT-40). |
| `supplier_iban` | aufbewahren | Bankverbindung des Ausstellers, wie auf dem Beleg (BT-84); Abgleich mit dem Stammsatz (Betrugspraevention). § 147 Abs. 1 Nr. 1 AO. |
| `supplier_name` | aufbewahren | Name des Ausstellers, wie auf dem Beleg (BT-27), § 14 Abs. 4 Nr. 1 UStG; § 147 Abs. 1 Nr. 1 AO. |
| `supplier_postal_code` | aufbewahren | Postleitzahl des Ausstellers, wie auf dem Beleg (BT-38), § 14 Abs. 4 Nr. 1 UStG. |
| `supplier_tax_number` | aufbewahren | Steuernummer des Ausstellers, wie auf dem Beleg (BT-32), § 14 Abs. 4 Nr. 2 UStG. |
| `supplier_vat_id` | aufbewahren | USt-IdNr. des Ausstellers, wie auf dem Beleg (BT-31), § 14 Abs. 4 Nr. 2 UStG. |
| `tax_breakdown` | aufbewahren | Steueraufschluesselung, § 14 Abs. 4 Nr. 8 UStG. |
| `validated_at` | aufbewahren | Zeitpunkt der KoSIT-Pruefung, GoBD-Nachvollziehbarkeit der Verarbeitung. |

## `public.incoming_invoice_lines`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `allowance_total` | aufbewahren | Positionsnachlass (BG-27), Bestandteil des Belegs. |
| `article_number` | aufbewahren | Artikelnummer des Ausstellers (BT-155), Bestandteil des Belegs. |
| `charge_total` | aufbewahren | Positionszuschlag (BG-28), Bestandteil des Belegs. |
| `created_at` | aufbewahren | Entstehungszeitpunkt der Position. |
| `description` | aufbewahren | Leistungsbeschreibung, § 14 Abs. 4 Nr. 5 UStG. |
| `id` | aufbewahren | Positionen sind Bestandteil des aufbewahrungspflichtigen Belegs. |
| `incoming_invoice_id` | aufbewahren | Zuordnung zum Beleg. |
| `line_net` | aufbewahren | Positionsbetrag, Bestandteil des Belegs. |
| `order_line_reference` | aufbewahren | Bezug auf die Bestellposition (BT-132), Bestandteil des Belegs. |
| `organization_id` | aufbewahren | Zuordnung des aufbewahrungspflichtigen Belegs. |
| `position` | aufbewahren | Bestandteil des Belegs. |
| `price_base_quantity` | aufbewahren | Basismenge des Preises (BT-149), Bestandteil des Belegs. |
| `quantity` | aufbewahren | Menge, § 14 Abs. 4 Nr. 5 UStG. |
| `tax_category` | aufbewahren | Steuerkategorie (BT-151), Bestandteil des Belegs. |
| `tax_rate` | aufbewahren | Steuersatz, § 14 Abs. 4 Nr. 8 UStG. |
| `unit_code` | aufbewahren | Einheit (BT-130), Bestandteil des Belegs. |
| `unit_price` | aufbewahren | Einzelpreis, Bestandteil des Belegs. |

## `public.incoming_invoice_findings`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `acknowledged_at` | aufbewahren | Zeitpunkt der Quittung, GoBD-Nachvollziehbarkeit der Freigabe. |
| `acknowledged_by` | aufbewahren | Nutzerkennung der quittierenden Person; pseudonym, nach Kontoloeschung auf einen anonymisierten Nutzer zeigend. GoBD-Nachvollziehbarkeit. |
| `code` | keine pii | Maschinenlesbarer Bezeichner; der CHECK haelt Dokumentinhalt heraus. |
| `created_at` | aufbewahren | Zeitpunkt der Pruefung, GoBD. |
| `field_path` | keine pii | Pfad ins Datenmodell; der CHECK haelt Dokumentinhalt heraus. |
| `finding_type` | aufbewahren | Art des Pruefvermerks, GoBD-Nachvollziehbarkeit der Verarbeitung. |
| `id` | keine pii | Technischer Schluessel. |
| `incoming_invoice_id` | aufbewahren | Zuordnung des Pruefvermerks zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit. |
| `legal_basis` | keine pii | Norm aus fester Struktur (UStG/UStDV/EN 16931); der CHECK haelt Dokumentinhalt heraus. |
| `organization_id` | aufbewahren | Zuordnung des Pruefvermerks zum Mandanten. |
| `related_incoming_invoice_id` | aufbewahren | Verkettung zweier Belege (Duplikat), GoBD-Nachvollziehbarkeit. |
| `related_purchase_order_id` | aufbewahren | Verweis eines Pruefvermerks auf eine Bestellung, GoBD-Nachvollziehbarkeit. |
| `severity` | aufbewahren | Schwere des Pruefvermerks, GoBD-Nachvollziehbarkeit. |

Spec 21 (Bestellungen & Abgleich). Bestellungen sind Wiedergaben abgesandter Geschäftsbriefe (§ 147 Abs. 1 Nr. 3 AO); das Toleranz-Protokoll hält fest, wer die Prüfregeln geändert hat.

## `public.purchase_orders`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | keine pii | Entstehungszeitpunkt des Datensatzes. |
| `external_id` | aufbewahren | Kennung der Bestellung in der Quelle; Wiedergabe eines abgesandten Geschaeftsbriefs, § 147 Abs. 1 Nr. 3 AO. |
| `id` | keine pii | Technischer Schluessel. |
| `order_date` | aufbewahren | Bestelldatum, § 147 Abs. 1 Nr. 3 AO. |
| `order_number` | aufbewahren | Bestellnummer; Wiedergabe eines abgesandten Geschaeftsbriefs, § 147 Abs. 1 Nr. 3 AO. |
| `order_number_normalized` | aufbewahren | Normalisierte Fassung derselben Nummer; teilt deren Schicksal. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `source` | keine pii | Herkunft der Bestellung (Quelle), Steuerwert ohne Personenbezug. |
| `status` | keine pii | Abgeleiteter Fakturierungsstand der Bestellung. |
| `supplier_key` | aufbewahren | Abgeleitet aus den Steuermerkmalen, der IBAN oder der Firmierung des Lieferanten; teilt deren Schicksal (guidelines 028). |
| `supplier_name` | aufbewahren | Name des Lieferanten auf der Bestellung, § 147 Abs. 1 Nr. 3 AO. |
| `supplier_vat_id` | aufbewahren | USt-IdNr. des Lieferanten auf der Bestellung, § 147 Abs. 1 Nr. 3 AO. |
| `synced_at` | keine pii | Zeitpunkt des letzten inhaltlichen Syncs. |

## `public.purchase_order_lines`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `article_number` | aufbewahren | Artikelnummer auf der Bestellung, § 147 Abs. 1 Nr. 3 AO. |
| `description` | aufbewahren | Positionstext der Bestellung; kann Namen enthalten. § 147 Abs. 1 Nr. 3 AO. |
| `id` | keine pii | Technischer Schluessel. |
| `line_number` | keine pii | Positionsnummer der Bestellung. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `purchase_order_id` | keine pii | Technischer Schluessel. |
| `quantity` | aufbewahren | Bestellte Menge, § 147 Abs. 1 Nr. 3 AO. |
| `tax_rate` | keine pii | Steuersatz der Position. |
| `unit_code` | keine pii | Mengeneinheit (UN/ECE Rec 20). |
| `unit_price` | aufbewahren | Bestellter Nettopreis, § 147 Abs. 1 Nr. 3 AO. |

## `public.incoming_invoice_po_matches`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | keine pii | Zeitpunkt des Abgleichs. |
| `id` | keine pii | Technischer Schluessel. |
| `incoming_invoice_id` | aufbewahren | Zuordnung des Abgleichs zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit. |
| `incoming_invoice_line_id` | aufbewahren | Zuordnung zur Belegposition, GoBD-Nachvollziehbarkeit. |
| `matched_by` | keine pii | Woran die Position erkannt wurde; Steuerwert ohne Personenbezug. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `purchase_order_line_id` | aufbewahren | Zuordnung zur Bestellposition, GoBD-Nachvollziehbarkeit. |

## `public.purchase_order_tolerances`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `organization_id` | keine pii | Technischer Schluessel. |
| `price_absolute` | keine pii | Konfigurationswert. |
| `price_relative` | keine pii | Konfigurationswert. |
| `quantity_relative` | keine pii | Konfigurationswert. |
| `updated_at` | keine pii | Zeitpunkt der letzten Aenderung. |
| `updated_by` | aufbewahren | Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Pruefregeln. |

## `public.purchase_order_tolerance_log`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `changed_at` | keine pii | Zeitpunkt der Aenderung. |
| `changed_by` | aufbewahren | Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Pruefregeln (GoBD). |
| `id` | keine pii | Technischer Schluessel. |
| `new_values` | keine pii | Neue Konfigurationswerte. |
| `old_values` | keine pii | Vorherige Konfigurationswerte. |
| `organization_id` | keine pii | Technischer Schluessel. |

## `public.purchase_order_sync_runs`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_by` | hart loeschen | Nutzerkennung der importierenden Person; Betriebsprotokoll ohne Aufbewahrungspflicht. |
| `id` | keine pii | Technischer Schluessel. |
| `orders_created` | keine pii | Zaehler. |
| `orders_rejected` | keine pii | Zaehler. |
| `orders_unchanged` | keine pii | Zaehler. |
| `orders_updated` | keine pii | Zaehler. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `problems` | keine pii | Zeilennummer, Feld und Fehlercode; nie Zellinhalt. |
| `rows_total` | keine pii | Zaehler. |
| `source` | keine pii | Herkunft des Laufs. |
| `started_at` | keine pii | Zeitpunkt des Laufs. |

## `public.datev_settings`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `chart_of_accounts` | keine pii | Kontenrahmen; Konfigurationswert. |
| `client_number` | keine pii | Mandantennummer bei der Kanzlei; Konfigurationswert. |
| `consultant_number` | keine pii | Beraternummer der Kanzlei; Konfigurationswert ohne Personenbezug. |
| `fiscal_year_start` | keine pii | Beginn des Wirtschaftsjahres; Konfigurationswert. |
| `gl_account_length` | keine pii | Sachkontenlaenge; Konfigurationswert. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `updated_at` | keine pii | Zeitpunkt der letzten Aenderung. |
| `updated_by` | aufbewahren | Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Exporteinstellungen. |

## `public.supplier_accounts`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `creditor_account` | aufbewahren | Kreditorenkonto des Lieferanten; Buchungsgrundlage, § 147 Abs. 1 Nr. 1 AO. |
| `expense_account` | aufbewahren | Standard-Aufwandskonto; Buchungsgrundlage, § 147 Abs. 1 Nr. 1 AO. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `supplier_id` | keine pii | Technischer Schluessel. |
| `updated_at` | keine pii | Zeitpunkt der letzten Aenderung. |
| `updated_by` | aufbewahren | Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Kontierung. |

## `public.incoming_invoice_accounts`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `creditor_account` | aufbewahren | Abweichendes Kreditorenkonto des Belegs; Buchungsgrundlage, § 147 Abs. 1 Nr. 1 AO. |
| `expense_account` | aufbewahren | Abweichendes Aufwandskonto des Belegs; Buchungsgrundlage, § 147 Abs. 1 Nr. 1 AO. |
| `incoming_invoice_id` | keine pii | Technischer Schluessel. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `updated_at` | keine pii | Zeitpunkt der letzten Aenderung. |
| `updated_by` | aufbewahren | Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit der Kontierung. |

## `public.datev_exports`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | keine pii | Zeitpunkt des Laufs. |
| `created_by` | aufbewahren | Nutzerkennung der exportierenden Person; pseudonym. GoBD-Nachvollziehbarkeit der Uebergabe. |
| `format_version` | keine pii | Formatversion des Buchungsstapels. |
| `gross_total` | aufbewahren | Summen-Pruefwert des Laufs, GoBD-Nachvollziehbarkeit. |
| `id` | keine pii | Technischer Schluessel. |
| `item_count` | keine pii | Zaehler. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `settings` | keine pii | Exporteinstellungen zum Zeitpunkt des Laufs; Konfigurationswerte. |
| `storage_path` | keine pii | Ablageort des Pakets; enthaelt nur Kennungen. |
| `tax_key_version` | keine pii | Version der Steuerschluessel-Tabelle. |
| `zip_sha256` | keine pii | Fingerabdruck des abgelegten Pakets. |

## `public.datev_export_items`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `creditor_account` | aufbewahren | Kreditorenkonto zum Zeitpunkt des Exports, § 147 Abs. 1 Nr. 1 AO. |
| `datev_document_id` | aufbewahren | Beleg-ID im Paket, GoBD-Nachvollziehbarkeit. |
| `expense_account` | aufbewahren | Aufwandskonto zum Zeitpunkt des Exports, § 147 Abs. 1 Nr. 1 AO. |
| `export_id` | keine pii | Technischer Schluessel. |
| `gross_total` | aufbewahren | Bruttobetrag des Belegs im Lauf, § 147 Abs. 1 Nr. 1 AO. |
| `id` | keine pii | Technischer Schluessel. |
| `incoming_invoice_id` | aufbewahren | Zuordnung des Laufs zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit. |
| `organization_id` | keine pii | Technischer Schluessel. |

## `public.incoming_invoice_manual_bookings`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `booked_at` | aufbewahren | Zeitpunkt der Aufzeichnung, GoBD. |
| `booked_by` | aufbewahren | Nutzerkennung der buchenden Person; pseudonym. GoBD-Nachvollziehbarkeit. |
| `incoming_invoice_id` | aufbewahren | Zuordnung zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit der Buchung. |
| `note` | aufbewahren | Erlaeuterung zur Buchung ausserhalb des Exports; kann Namen enthalten. § 147 Abs. 1 Nr. 1 AO. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `reason` | keine pii | Grund aus fester Liste. |

## `public.datev_accounting_log`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `action` | keine pii | Art der Aenderung aus fester Liste. |
| `changed_at` | keine pii | Zeitpunkt der Aenderung. |
| `changed_by` | aufbewahren | Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit von Exporteinstellungen und Kontierung (GoBD). |
| `id` | keine pii | Technischer Schluessel. |
| `new_values` | keine pii | Neue Konfigurationswerte und Kontonummern. |
| `old_values` | keine pii | Vorherige Konfigurationswerte und Kontonummern. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `subject` | keine pii | Geaenderte Tabelle aus fester Liste. |
| `subject_id` | keine pii | Technischer Schluessel (Mandant, Lieferant oder Beleg). |

## `public.incoming_invoice_edits`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `changes` | aufbewahren | Alte und neue Werte des Belegs (auch Namen, Anschriften, IBAN); Protokoll der Korrektur, GoBD. |
| `edited_at` | keine pii | Zeitpunkt der Korrektur. |
| `edited_by` | aufbewahren | Nutzerkennung der korrigierenden Person; pseudonym. GoBD-Nachvollziehbarkeit. |
| `id` | keine pii | Technischer Schluessel. |
| `incoming_invoice_id` | aufbewahren | Zuordnung zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit der Korrektur. |
| `organization_id` | keine pii | Technischer Schluessel. |

## `public.datev_export_uploads`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `abandoned_at` | keine pii | Zeitpunkt, zu dem der Lauf aufgegeben wurde. |
| `export_id` | keine pii | Technischer Schluessel (Lauf-ID). |
| `organization_id` | keine pii | Technischer Schluessel. |
| `reserved_at` | keine pii | Zeitpunkt der Reservierung. |
| `reserved_by` | aufbewahren | Nutzerkennung der ausloesenden Person; pseudonym. Nachvollziehbarkeit von Exportversuchen. |

## `public.invoice_artifact_uploads`

Review 02.10.2026, B4: Reservierung eines Archiv-Uploads samt erwartetem SHA-256. Unveränderbar.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `id` | keine pii | Technischer Schluessel. |
| `invoice_id` | keine pii | Technischer Schluessel. |
| `kind` | keine pii | Art des Artefakts. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `reserved_at` | keine pii | Zeitpunkt der Reservierung. |
| `reserved_by` | aufbewahren | Nutzerkennung der ausloesenden Person; pseudonym. Nachvollziehbarkeit der Archivierung (GoBD). |
| `sha256` | keine pii | Pruefsumme des erzeugten Dokuments. |

## `public.deletion_requests`

Vollständig `aufbewahren` — nicht aus GoBD, sondern aus der **Rechenschaftspflicht** (Art. 5 Abs. 2 DSGVO): Der Antrag ist der Nachweis, dass und wann gelöscht wurde.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `cancelled_at` | aufbewahren | Rechenschaftspflicht Art. 5 Abs. 2 DSGVO: Zeitpunkt des Widerrufs. |
| `executed_at` | aufbewahren | Rechenschaftspflicht Art. 5 Abs. 2 DSGVO: Zeitpunkt des Vollzugs. |
| `id` | keine pii | Technischer Schluessel. |
| `requested_at` | aufbewahren | Rechenschaftspflicht Art. 5 Abs. 2 DSGVO. |
| `scheduled_for` | aufbewahren | Rechenschaftspflicht Art. 5 Abs. 2 DSGVO: Einhaltung der Karenzfrist. |
| `status` | aufbewahren | Rechenschaftspflicht Art. 5 Abs. 2 DSGVO. |
| `user_id` | aufbewahren | Rechenschaftspflicht Art. 5 Abs. 2 DSGVO: nachweisen, dass und wann geloescht wurde. |

## `public.pending_storage_deletions`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `bucket_id` | keine pii | Bucket-Name. |
| `deleted_at` | aufbewahren | Nachweis des Vollzugs, Rechenschaftspflicht Art. 5 Abs. 2 DSGVO. |
| `deleted_by` | aufbewahren | Ausfuehrende Person des Betreibers; Protokollpflicht, nicht Mandantendaten. |
| `id` | keine pii | Technischer Schluessel. |
| `object_path` | keine pii | Pfad aus technischen IDs; die Datei dahinter wird hart geloescht. |
| `organization_id` | keine pii | Technischer Schluessel. |
| `queued_at` | keine pii | Zeitpunkt der Vormerkung. |
| `reason` | keine pii | Grund der Vormerkung. |

## `public.admin_access_log`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `actor` | aufbewahren | Ausfuehrende Person des Betreibers; Protokollpflicht, nicht Mandantendaten. |
| `id` | keine pii | Technischer Schluessel. |
| `occurred_at` | aufbewahren | Protokollpflicht des Admin-Pfads (guidelines 015/020). |
| `organization_id` | aufbewahren | Betroffene Organisation des Zugriffs. |
| `purpose` | aufbewahren | Anlass des Zugriffs, Protokollpflicht. |
| `script` | aufbewahren | Ausgefuehrtes Skript, Protokollpflicht. |

## `public.deletion_run_log`

Seit dem Review 05.09.2026 (S4): eine Zeile je Lauf von `private.execute_due_deletions()`. Ohne sie verschwinden die Zählwerte im Rückgabewert, den pg_cron verwirft — und ein ausgefallener Lauf sieht aus wie ein Lauf ohne Arbeit.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `blocked_shared` | aufbewahren | Zaehlwert ohne Personenbezug; zeigt Antraege, die von Hand aufzuloesen sind. |
| `drafts_deleted` | aufbewahren | Zaehlwert ohne Personenbezug. |
| `id` | keine pii | Technischer Schluessel. |
| `import_jobs_deleted` | aufbewahren | Zaehlwert ohne Personenbezug. |
| `organizations` | aufbewahren | Zaehlwert ohne Personenbezug. |
| `ran_at` | aufbewahren | Nachweis, dass und wann der Loeschlauf gelaufen ist; Rechenschaftspflicht Art. 5 Abs. 2 DSGVO. |
| `requests_executed` | aufbewahren | Zaehlwert ohne Personenbezug; Nachweis des Vollzugs. |
| `requests_overdue` | aufbewahren | Zaehlwert ohne Personenbezug; ueberfaellige Antraege zum Zeitpunkt des Laufs. |
| `storage_open` | aufbewahren | Zaehlwert ohne Personenbezug; offene Storage-Arbeitsliste zum Zeitpunkt des Laufs. |
| `storage_paths_queued` | aufbewahren | Zaehlwert ohne Personenbezug. |

## `private.gate_secrets`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `name` | keine pii | Schluesselname des Gate-Secrets. |
| `secret` | keine pii | Betriebsgeheimnis ohne Personenbezug. |
| `updated_at` | keine pii | Rotationszeitpunkt. |

## `private.rate_limit_scopes`

Review 02.10.2026, B3a: Grenzen des Rate-Limiters je Zweck.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `max_tokens` | keine pii | Grenze je Zweck. |
| `scope` | keine pii | Name des Zwecks. |
| `window_seconds` | keine pii | Fenster je Zweck. |

## `private.rate_limit_buckets`

Review 02.10.2026, B3a: Füllstand des Rate-Limiters je Nutzer und Zweck.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `scope` | keine pii | Name des Zwecks. |
| `tokens` | keine pii | Fuellstand des Zaehlers. |
| `updated_at` | keine pii | Zeitpunkt der letzten Buchung. |
| `user_id` | hart loeschen | Nutzerkennung des Zaehlers; ohne Aufbewahrungsgrund, faellt per Kaskade mit dem Konto weg. |

## `private.auth_attempt_scopes`

Security-Review M1 (Login-Drosselung, PR #36). Konfiguration ohne Personenbezug.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `max_tokens` | keine pii | Grenze je Zweck. |
| `scope` | keine pii | Name des Zwecks. |
| `window_seconds` | keine pii | Fenster je Zweck. |


## `private.auth_attempt_buckets`

Security-Review M1. Der Schlüssel ist ein Hash der E-Mail-Adresse (guidelines 028).

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `key_hash` | hart loeschen | SHA-256 der E-Mail-Adresse (pseudonym). Nur zur Drosselung; die Zeile verfaellt einen Tag nach dem letzten Versuch. |
| `scope` | keine pii | Name des Zwecks. |
| `tokens` | keine pii | Fuellstand des Zaehlers. |
| `updated_at` | keine pii | Zeitpunkt des letzten Versuchs. |


## `private.pii_inventory`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `basis` | keine pii | Metadaten ueber das Schema. |
| `classification` | keine pii | Metadaten ueber das Schema. |
| `column_name` | keine pii | Metadaten ueber das Schema. |
| `table_name` | keine pii | Metadaten ueber das Schema. |
| `table_schema` | keine pii | Metadaten ueber das Schema. |

## `private.pii_auth_tables`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `basis` | keine pii | Metadaten ueber das Schema. |
| `handling` | keine pii | Metadaten ueber das Schema. |
| `table_name` | keine pii | Metadaten ueber das Schema. |

**Inhaltlich ist diese Tabelle die zweite Hälfte des Geltungsbereichs** (Review 05.09.2026, S6). Das Spalten-Inventar unten deckt `auth.users` und `auth.identities` ab — dort anonymisiert der Lauf Feld für Feld. Alle übrigen Tabellen im Schema `auth` behandelt er zeilenweise, und dort ist nicht die neue Spalte das Risiko, sondern die **neue Tabelle**, die ein GoTrue-Upgrade mitbringt. `private.pii_auth_tables` führt deshalb jede auth-Tabelle mit einer von vier Handhabungen (`anonymisieren`, `zeilen loeschen`, `kein personenbezug`, `nicht verwendet`); der Drift-Test verlangt Vollständigkeit und für „nicht verwendet" zusätzlich **null Zeilen**. Die Liste steht bewusst nur dort und nicht zusätzlich hier — zwei Fassungen wären zwei Gelegenheiten auseinanderzulaufen, und genau dagegen ist dieses Dokument gebaut.

## `auth.users`

Die Zeile bleibt bestehen — das ist die Kernentscheidung aus guidelines 015/020. Fiele sie weg, griffe keine RLS-Policy mehr, und die aufbewahrungspflichtigen Belege wären für niemanden mehr erreichbar.

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `aud` | keine pii | GoTrue-Audience. |
| `banned_until` | keine pii | Sperrmarker; wird vom Lauf in die Zukunft gesetzt. |
| `confirmation_sent_at` | anonymisieren | Zeitstempel zur E-Mail; wird geleert. |
| `confirmation_token` | anonymisieren | Token zur E-Mail; wird geleert. |
| `confirmed_at` | anonymisieren | Generierte Spalte aus email_confirmed_at/phone_confirmed_at — folgt automatisch, wird nie direkt geschrieben. |
| `created_at` | keine pii | Zeitpunkt der Kontoanlage, nach der Anonymisierung ohne Personenbezug. |
| `deleted_at` | keine pii | GoTrue-Soft-Delete-Marker. |
| `email` | anonymisieren | Kontoidentitaet; wird auf einen nicht zustellbaren Platzhalter gesetzt. |
| `email_change` | anonymisieren | Enthaelt die neue E-Mail-Adresse; wird geleert. |
| `email_change_confirm_status` | keine pii | Zaehlerwert des Wechselvorgangs. |
| `email_change_sent_at` | anonymisieren | Zeitstempel zur E-Mail; wird geleert. |
| `email_change_token_current` | anonymisieren | Token zur E-Mail; wird geleert. |
| `email_change_token_new` | anonymisieren | Token zur E-Mail; wird geleert. |
| `email_confirmed_at` | anonymisieren | Zeitstempel zur E-Mail; wird geleert. |
| `encrypted_password` | anonymisieren | Wird durch einen nicht verifizierbaren Wert ersetzt. |
| `id` | aufbewahren | Pseudonym und Anker der RLS. Die Zeile bleibt bestehen, sonst waeren die aufbewahrten Belege fuer niemanden erreichbar (guidelines 015). |
| `instance_id` | keine pii | GoTrue-intern, konstant. |
| `invited_at` | anonymisieren | Zeitstempel zur E-Mail; wird geleert. |
| `is_anonymous` | keine pii | GoTrue-intern, betrifft anonyme Sitzungen und nicht diese Anonymisierung. |
| `is_sso_user` | keine pii | GoTrue-intern. |
| `is_super_admin` | keine pii | GoTrue-intern. |
| `last_sign_in_at` | anonymisieren | Nutzungsverhalten; wird geleert. |
| `phone` | anonymisieren | Telefonnummer; wird geleert. |
| `phone_change` | anonymisieren | Enthaelt die neue Telefonnummer; wird geleert. |
| `phone_change_sent_at` | anonymisieren | Zeitstempel zur Telefonnummer; wird geleert. |
| `phone_change_token` | anonymisieren | Token zur Telefonnummer; wird geleert. |
| `phone_confirmed_at` | anonymisieren | Zeitstempel zur Telefonnummer; wird geleert. |
| `raw_app_meta_data` | anonymisieren | Kann Provider- und Kontodaten tragen; wird auf das Noetige reduziert. |
| `raw_user_meta_data` | anonymisieren | Traegt die bei der Registrierung uebergebenen Angaben; wird geleert. |
| `reauthentication_sent_at` | anonymisieren | Zeitstempel zur Kontoidentitaet; wird geleert. |
| `reauthentication_token` | anonymisieren | Token zur Kontoidentitaet; wird geleert. |
| `recovery_sent_at` | anonymisieren | Zeitstempel zur E-Mail; wird geleert. |
| `recovery_token` | anonymisieren | Token zur E-Mail; wird geleert. |
| `role` | keine pii | Postgres-Rolle der Sitzung. |
| `updated_at` | keine pii | Technischer Zeitstempel. |

## `auth.identities`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `created_at` | keine pii | Technischer Zeitstempel. |
| `email` | anonymisieren | Generierte Spalte aus identity_data — folgt automatisch, wird nie direkt geschrieben. |
| `id` | keine pii | Technischer Schluessel. |
| `identity_data` | anonymisieren | Enthaelt E-Mail und sub; wird ersetzt. |
| `last_sign_in_at` | anonymisieren | Nutzungsverhalten; wird geleert. |
| `provider` | keine pii | Providername. |
| `provider_id` | anonymisieren | Beim E-Mail-Provider die Kontoidentitaet; wird ersetzt. |
| `updated_at` | keine pii | Technischer Zeitstempel. |
| `user_id` | aufbewahren | Verweis auf die bestehende Kontozeile. |

## `storage.objects`

| Spalte | Klassifikation | Rechtsgrundlage / Begründung |
|---|---|---|
| `archived_at` | keine pii | Zeitpunkt der Archivierung im Versionierungsmodell des Speichers; kein Personenbezug. |
| `bucket_id` | keine pii | Bucket-Name. |
| `created_at` | keine pii | Technischer Zeitstempel. |
| `id` | keine pii | Technischer Schluessel. |
| `is_delete_marker` | keine pii | Grabstein-Kennzeichen der Objektversionierung; kein Personenbezug. |
| `is_versioned` | keine pii | Kennzeichen, ob das Objekt versioniert gefuehrt wird; kein Personenbezug. |
| `last_accessed_at` | keine pii | Technischer Zeitstempel. |
| `metadata` | keine pii | Groesse und MIME-Typ. |
| `name` | aufbewahren | Pfad des archivierten Belegartefakts bzw. der Quelldatei (10 Jahre, guidelines 014). Objekte geloeschter Entwuerfe und Import-Jobs werden ueber pending_storage_deletions hart entfernt. |
| `owner` | aufbewahren | Verweis auf die bestehende Kontozeile (veraltete Spalte, von Supabase gefuehrt). |
| `owner_id` | aufbewahren | Verweis auf die bestehende Kontozeile. |
| `path_tokens` | aufbewahren | Generierte Zerlegung von name — folgt automatisch. |
| `updated_at` | keine pii | Technischer Zeitstempel. |
| `user_metadata` | keine pii | Von dieser App nicht gesetzt. |
| `version` | keine pii | Storage-intern. |
