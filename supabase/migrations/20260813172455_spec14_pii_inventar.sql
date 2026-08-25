-- ============================================================================
-- 14 — PII-Inventar: jede Spalte traegt genau eine Klassifikation
-- ============================================================================
-- guidelines 020: Der Drift-Test ist der Kern dieses Pakets. 14 wird vor
-- weiteren Schema-Aenderungen gebaut; eine Loeschroutine, die neue PII-Spalten
-- stillschweigend uebersieht, ist schlimmer als keine — sie sieht erfuellt aus.
--
-- Die Klassifikation nennt den REGELFALL. Bedingte Faelle (etwa: Quelldateien
-- bleiben, wenn sie zu einer finalisierten Rechnung gehoeren) stehen in der
-- Spalte `basis` und sind in private.execute_due_deletions nachvollziehbar.
--
-- Menschliche Fassung mit Begruendung: references/pii-inventar.md.
-- Abgleich Dokument <-> Tabelle: scripts/check-pii-inventar.ts.

-- ----------------------------------------------------------------------------
-- 1 — Geltungsbereich: was ueberhaupt klassifiziert werden muss
-- ----------------------------------------------------------------------------
-- Bewusst als Praedikat und nicht als Liste: Eine neue Tabelle in public oder
-- private faellt damit automatisch in den Geltungsbereich und laesst den
-- Drift-Test rot werden, statt unbemerkt daneben zu liegen.
create view private.pii_scope_columns as
  select c.table_schema, c.table_name, c.column_name
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema
     and t.table_name   = c.table_name
     and t.table_type   = 'BASE TABLE'
   where c.table_schema in ('public', 'private')
      or (c.table_schema = 'auth'    and c.table_name in ('users', 'identities'))
      or (c.table_schema = 'storage' and c.table_name = 'objects');

comment on view private.pii_scope_columns is
  'Spec 14: Geltungsbereich des PII-Inventars. public/private vollstaendig, dazu auth.users, auth.identities und storage.objects (Storage-Pfade).';

-- ----------------------------------------------------------------------------
-- 2 — Das Inventar
-- ----------------------------------------------------------------------------
create table private.pii_inventory (
  table_schema   text not null,
  table_name     text not null,
  column_name    text not null,
  classification text not null check (classification in
                   ('anonymisieren', 'hart loeschen', 'aufbewahren', 'keine pii')),
  basis          text not null check (char_length(basis) between 1 and 500),
  primary key (table_schema, table_name, column_name)
);

comment on table private.pii_inventory is
  'Spec 14: Klassifikation jeder Spalte im Geltungsbereich. Quelle des Drift-Tests supabase/tests/14-pii-inventar.test.sql.';

alter table private.pii_inventory enable row level security;

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
-- --------------------------------------------------------------------- public
('public','organizations','id','keine pii','Technischer Schluessel; bleibt als Anker der aufbewahrten Belege bestehen.'),
('public','organizations','name','anonymisieren','Firmierung kann eine natuerliche Person sein (Einzelunternehmer).'),
('public','organizations','created_at','keine pii','Zeitpunkt der Anlage, nach der Anonymisierung ohne Personenbezug.'),
('public','organizations','deleted_at','keine pii','Soft-Delete-Marker; wird vom Lauf gesetzt.'),

('public','memberships','user_id','aufbewahren','Pseudonym. Faellt die Zuordnung weg, greift keine RLS-Policy mehr und die aufbewahrten Belege waeren fuer niemanden erreichbar (guidelines 015).'),
('public','memberships','organization_id','keine pii','Technischer Schluessel.'),
('public','memberships','role','keine pii','Rollenwert ohne Personenbezug.'),
('public','memberships','created_at','keine pii','Zeitpunkt der Zuordnung.'),

('public','profiles','organization_id','keine pii','Technischer Schluessel.'),
('public','profiles','legal_name','anonymisieren','Firmierung des Verkaeufers; bei Einzelunternehmern der Klarname.'),
('public','profiles','address_line1','anonymisieren','Anschrift des Verkaeufers.'),
('public','profiles','address_line2','anonymisieren','Anschrift des Verkaeufers.'),
('public','profiles','postal_code','anonymisieren','Anschrift des Verkaeufers.'),
('public','profiles','city','anonymisieren','Anschrift des Verkaeufers.'),
('public','profiles','country_code','keine pii','Laendercode allein ist nicht personenbezogen; die Anschrift selbst wird anonymisiert.'),
('public','profiles','vat_id','anonymisieren','USt-IdNr. ist ein Steuermerkmal des Verkaeufers.'),
('public','profiles','tax_number','anonymisieren','Steuernummer ist ein Steuermerkmal des Verkaeufers.'),
('public','profiles','invoice_prefix','keine pii','Formatbaustein der Rechnungsnummer.'),
('public','profiles','is_small_business','anonymisieren','Steuerlicher Status des Inhabers; wird auf den Default zurueckgesetzt.'),
('public','profiles','small_business_note','anonymisieren','Frei formulierter Hinweistext, kann Namen enthalten.'),
('public','profiles','created_at','keine pii','Zeitpunkt der Anlage.'),
('public','profiles','seller_contact_name','anonymisieren','Kontaktname BT-41.'),
('public','profiles','seller_contact_phone','anonymisieren','Telefonnummer BT-42.'),
('public','profiles','seller_contact_email','anonymisieren','E-Mail BT-43.'),

('public','invoices','id','aufbewahren','§147 Abs. 1 Nr. 3 AO i. V. m. §14b UStG: 10 Jahre. Entwuerfe (status = draft) tragen keinen Beleg und werden hart geloescht.'),
('public','invoices','organization_id','aufbewahren','Zuordnung des aufbewahrungspflichtigen Belegs.'),
('public','invoices','status','aufbewahren','Belegzustand, Teil der aufbewahrungspflichtigen Aufzeichnung.'),
('public','invoices','document_type','aufbewahren','Belegart (380/384), Pflichtangabe.'),
('public','invoices','number','aufbewahren','Rechnungsnummer, §14 Abs. 4 Nr. 4 UStG.'),
('public','invoices','issue_date','aufbewahren','Rechnungsdatum, §14 Abs. 4 Nr. 3 UStG.'),
('public','invoices','service_date','aufbewahren','Leistungsdatum, §14 Abs. 4 Nr. 6 UStG.'),
('public','invoices','currency','aufbewahren','Bestandteil des Belegs.'),
('public','invoices','buyer_reference','aufbewahren','Leitweg-ID des Empfaengers, Bestandteil des Belegs.'),
('public','invoices','total_net','aufbewahren','Betrag, §14 Abs. 4 Nr. 7/8 UStG.'),
('public','invoices','total_tax','aufbewahren','Betrag, §14 Abs. 4 Nr. 8 UStG.'),
('public','invoices','total_gross','aufbewahren','Betrag, Bestandteil des Belegs.'),
('public','invoices','spec_version','aufbewahren','Formatnachweis des archivierten Belegs.'),
('public','invoices','cancels_invoice_id','aufbewahren','Storno-Verkettung, GoBD-Nachvollziehbarkeit.'),
('public','invoices','cancelled_at','aufbewahren','Storno-Zeitpunkt, GoBD-Nachvollziehbarkeit.'),
('public','invoices','cancelled_by_invoice_id','aufbewahren','Storno-Verkettung, GoBD-Nachvollziehbarkeit.'),
('public','invoices','replaces_invoice_id','aufbewahren','Neuausstellungs-Verkettung, GoBD-Nachvollziehbarkeit.'),
('public','invoices','created_at','aufbewahren','Entstehungszeitpunkt des Belegs.'),
('public','invoices','finalized_at','aufbewahren','Zeitpunkt der Festschreibung, GoBD.'),
('public','invoices','buyer_name','aufbewahren','Kaeuferdaten, §14 Abs. 4 Nr. 1 UStG — PII des Empfaengers, aufbewahrungspflichtig.'),
('public','invoices','buyer_address_line1','aufbewahren','Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG.'),
('public','invoices','buyer_address_line2','aufbewahren','Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG.'),
('public','invoices','buyer_postal_code','aufbewahren','Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG.'),
('public','invoices','buyer_city','aufbewahren','Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG.'),
('public','invoices','buyer_country_code','aufbewahren','Kaeuferanschrift, §14 Abs. 4 Nr. 1 UStG.'),
('public','invoices','buyer_vat_id','aufbewahren','USt-IdNr. des Empfaengers, §14 Abs. 4 Nr. 2 UStG.'),
('public','invoices','buyer_email','aufbewahren','Zustelladresse des Belegs, Bestandteil der Aufzeichnung.'),
('public','invoices','notes','aufbewahren','Belegtext BT-22.'),
('public','invoices','seller_snapshot','aufbewahren','Eingefrorene Verkaeuferdaten des Belegs — genau die Daten, die in profiles anonymisiert werden, hier aber aufbewahrungspflichtig sind.'),
('public','invoices','tax_breakdown','aufbewahren','Steueraufschluesselung, §14 Abs. 4 Nr. 8 UStG.'),
('public','invoices','artifact_pdf_path','aufbewahren','Verweis auf das archivierte Belegartefakt.'),
('public','invoices','artifact_xml_path','aufbewahren','Verweis auf das archivierte Belegartefakt.'),
('public','invoices','is_small_business','aufbewahren','Steuerstatus zum Belegzeitpunkt, Bestandteil der Aufzeichnung.'),
('public','invoices','small_business_note','aufbewahren','Befreiungsgrund BT-120, Pflichtangabe auf dem Beleg.'),
('public','invoices','output_mode','aufbewahren','Ausgabepfad des Belegs, Nachweis des angewandten Gates.'),

('public','invoice_items','id','aufbewahren','Positionen sind Bestandteil des aufbewahrungspflichtigen Belegs.'),
('public','invoice_items','invoice_id','aufbewahren','Zuordnung zum Beleg.'),
('public','invoice_items','position','aufbewahren','Bestandteil des Belegs.'),
('public','invoice_items','description','aufbewahren','Leistungsbeschreibung, §14 Abs. 4 Nr. 5 UStG.'),
('public','invoice_items','quantity','aufbewahren','Menge, §14 Abs. 4 Nr. 5 UStG.'),
('public','invoice_items','unit_price','aufbewahren','Einzelpreis, Bestandteil des Belegs.'),
('public','invoice_items','tax_rate','aufbewahren','Steuersatz, §14 Abs. 4 Nr. 8 UStG.'),
('public','invoice_items','line_net','aufbewahren','Positionsbetrag, Bestandteil des Belegs.'),
('public','invoice_items','created_at','aufbewahren','Entstehungszeitpunkt der Position.'),
('public','invoice_items','tax_category','aufbewahren','Steuerkategorie BT-151.'),
('public','invoice_items','unit_code','aufbewahren','Einheit BT-130.'),

('public','invoice_counters','organization_id','aufbewahren','Nachweis der Lueckenlosigkeit des Nummernkreises (GoBD).'),
('public','invoice_counters','prefix','aufbewahren','Nachweis der Lueckenlosigkeit des Nummernkreises (GoBD).'),
('public','invoice_counters','year','aufbewahren','Nachweis der Lueckenlosigkeit des Nummernkreises (GoBD).'),
('public','invoice_counters','last_value','aufbewahren','Nachweis der Lueckenlosigkeit des Nummernkreises (GoBD).'),

('public','import_jobs','id','keine pii','Technischer Schluessel.'),
('public','import_jobs','organization_id','keine pii','Technischer Schluessel.'),
('public','import_jobs','status','keine pii','Zustand der Pipeline.'),
('public','import_jobs','source_path','hart loeschen','Zeigt auf die Quelldatei; Job und Datei werden geloescht. Ausnahme: gehoert der Job zu einer aufbewahrten Rechnung, bleibt beides 10 Jahre (guidelines 014).'),
('public','import_jobs','claimed_by','keine pii','Worker-Kennung.'),
('public','import_jobs','claimed_at','keine pii','Lease-Zeitpunkt.'),
('public','import_jobs','created_at','keine pii','Zeitpunkt des Uploads.'),
('public','import_jobs','file_type','keine pii','Dateityp.'),
('public','import_jobs','extraction_result','hart loeschen','Extrahierter Rechnungsinhalt inkl. Kaeuferdaten. Ausnahme: gehoert der Job zu einer aufbewahrten Rechnung, bleibt er als Nachweis der Herkunft (guidelines 014).'),
('public','import_jobs','field_confidence','hart loeschen','Feldbezogene Guete zum extrahierten Inhalt; teilt dessen Schicksal.'),
('public','import_jobs','error_text','hart loeschen','Kann Dateiinhalt widerspiegeln; teilt das Schicksal des Jobs.'),
('public','import_jobs','original_filename','hart loeschen','Vom Nutzer vergebener Dateiname, kann Namen enthalten.'),
('public','import_jobs','invoice_id','keine pii','Technischer Schluessel; entscheidet, ob der Job aufbewahrt wird.'),

('public','deletion_requests','id','keine pii','Technischer Schluessel.'),
('public','deletion_requests','user_id','aufbewahren','Rechenschaftspflicht Art. 5 Abs. 2 DSGVO: nachweisen, dass und wann geloescht wurde.'),
('public','deletion_requests','requested_at','aufbewahren','Rechenschaftspflicht Art. 5 Abs. 2 DSGVO.'),
('public','deletion_requests','scheduled_for','aufbewahren','Rechenschaftspflicht Art. 5 Abs. 2 DSGVO: Einhaltung der Karenzfrist.'),
('public','deletion_requests','status','aufbewahren','Rechenschaftspflicht Art. 5 Abs. 2 DSGVO.'),
('public','deletion_requests','executed_at','aufbewahren','Rechenschaftspflicht Art. 5 Abs. 2 DSGVO: Zeitpunkt des Vollzugs.'),
('public','deletion_requests','cancelled_at','aufbewahren','Rechenschaftspflicht Art. 5 Abs. 2 DSGVO: Zeitpunkt des Widerrufs.'),

('public','pending_storage_deletions','id','keine pii','Technischer Schluessel.'),
('public','pending_storage_deletions','organization_id','keine pii','Technischer Schluessel.'),
('public','pending_storage_deletions','bucket_id','keine pii','Bucket-Name.'),
('public','pending_storage_deletions','object_path','keine pii','Pfad aus technischen IDs; die Datei dahinter wird hart geloescht.'),
('public','pending_storage_deletions','reason','keine pii','Grund der Vormerkung.'),
('public','pending_storage_deletions','queued_at','keine pii','Zeitpunkt der Vormerkung.'),
('public','pending_storage_deletions','deleted_at','aufbewahren','Nachweis des Vollzugs, Rechenschaftspflicht Art. 5 Abs. 2 DSGVO.'),
('public','pending_storage_deletions','deleted_by','aufbewahren','Ausfuehrende Person des Betreibers; Protokollpflicht, nicht Mandantendaten.'),

('public','admin_access_log','id','keine pii','Technischer Schluessel.'),
('public','admin_access_log','occurred_at','aufbewahren','Protokollpflicht des Admin-Pfads (guidelines 015/020).'),
('public','admin_access_log','actor','aufbewahren','Ausfuehrende Person des Betreibers; Protokollpflicht, nicht Mandantendaten.'),
('public','admin_access_log','organization_id','aufbewahren','Betroffene Organisation des Zugriffs.'),
('public','admin_access_log','purpose','aufbewahren','Anlass des Zugriffs, Protokollpflicht.'),
('public','admin_access_log','script','aufbewahren','Ausgefuehrtes Skript, Protokollpflicht.'),

-- -------------------------------------------------------------------- private
('private','gate_secrets','name','keine pii','Schluesselname des Gate-Secrets.'),
('private','gate_secrets','secret','keine pii','Betriebsgeheimnis ohne Personenbezug.'),
('private','gate_secrets','updated_at','keine pii','Rotationszeitpunkt.'),

('private','pii_inventory','table_schema','keine pii','Metadaten ueber das Schema.'),
('private','pii_inventory','table_name','keine pii','Metadaten ueber das Schema.'),
('private','pii_inventory','column_name','keine pii','Metadaten ueber das Schema.'),
('private','pii_inventory','classification','keine pii','Metadaten ueber das Schema.'),
('private','pii_inventory','basis','keine pii','Metadaten ueber das Schema.'),

-- ----------------------------------------------------------------------- auth
('auth','users','instance_id','keine pii','GoTrue-intern, konstant.'),
('auth','users','id','aufbewahren','Pseudonym und Anker der RLS. Die Zeile bleibt bestehen, sonst waeren die aufbewahrten Belege fuer niemanden erreichbar (guidelines 015).'),
('auth','users','aud','keine pii','GoTrue-Audience.'),
('auth','users','role','keine pii','Postgres-Rolle der Sitzung.'),
('auth','users','email','anonymisieren','Kontoidentitaet; wird auf einen nicht zustellbaren Platzhalter gesetzt.'),
('auth','users','encrypted_password','anonymisieren','Wird durch einen nicht verifizierbaren Wert ersetzt.'),
('auth','users','email_confirmed_at','anonymisieren','Zeitstempel zur E-Mail; wird geleert.'),
('auth','users','invited_at','anonymisieren','Zeitstempel zur E-Mail; wird geleert.'),
('auth','users','confirmation_token','anonymisieren','Token zur E-Mail; wird geleert.'),
('auth','users','confirmation_sent_at','anonymisieren','Zeitstempel zur E-Mail; wird geleert.'),
('auth','users','recovery_token','anonymisieren','Token zur E-Mail; wird geleert.'),
('auth','users','recovery_sent_at','anonymisieren','Zeitstempel zur E-Mail; wird geleert.'),
('auth','users','email_change_token_new','anonymisieren','Token zur E-Mail; wird geleert.'),
('auth','users','email_change','anonymisieren','Enthaelt die neue E-Mail-Adresse; wird geleert.'),
('auth','users','email_change_sent_at','anonymisieren','Zeitstempel zur E-Mail; wird geleert.'),
('auth','users','last_sign_in_at','anonymisieren','Nutzungsverhalten; wird geleert.'),
('auth','users','raw_app_meta_data','anonymisieren','Kann Provider- und Kontodaten tragen; wird auf das Noetige reduziert.'),
('auth','users','raw_user_meta_data','anonymisieren','Traegt die bei der Registrierung uebergebenen Angaben; wird geleert.'),
('auth','users','is_super_admin','keine pii','GoTrue-intern.'),
('auth','users','created_at','keine pii','Zeitpunkt der Kontoanlage, nach der Anonymisierung ohne Personenbezug.'),
('auth','users','updated_at','keine pii','Technischer Zeitstempel.'),
('auth','users','phone','anonymisieren','Telefonnummer; wird geleert.'),
('auth','users','phone_confirmed_at','anonymisieren','Zeitstempel zur Telefonnummer; wird geleert.'),
('auth','users','phone_change','anonymisieren','Enthaelt die neue Telefonnummer; wird geleert.'),
('auth','users','phone_change_token','anonymisieren','Token zur Telefonnummer; wird geleert.'),
('auth','users','phone_change_sent_at','anonymisieren','Zeitstempel zur Telefonnummer; wird geleert.'),
('auth','users','confirmed_at','anonymisieren','Generierte Spalte aus email_confirmed_at/phone_confirmed_at — folgt automatisch, wird nie direkt geschrieben.'),
('auth','users','email_change_token_current','anonymisieren','Token zur E-Mail; wird geleert.'),
('auth','users','email_change_confirm_status','keine pii','Zaehlerwert des Wechselvorgangs.'),
('auth','users','banned_until','keine pii','Sperrmarker; wird vom Lauf in die Zukunft gesetzt.'),
('auth','users','reauthentication_token','anonymisieren','Token zur Kontoidentitaet; wird geleert.'),
('auth','users','reauthentication_sent_at','anonymisieren','Zeitstempel zur Kontoidentitaet; wird geleert.'),
('auth','users','is_sso_user','keine pii','GoTrue-intern.'),
('auth','users','deleted_at','keine pii','GoTrue-Soft-Delete-Marker.'),
('auth','users','is_anonymous','keine pii','GoTrue-intern, betrifft anonyme Sitzungen und nicht diese Anonymisierung.'),

('auth','identities','provider_id','anonymisieren','Beim E-Mail-Provider die Kontoidentitaet; wird ersetzt.'),
('auth','identities','user_id','aufbewahren','Verweis auf die bestehende Kontozeile.'),
('auth','identities','identity_data','anonymisieren','Enthaelt E-Mail und sub; wird ersetzt.'),
('auth','identities','provider','keine pii','Providername.'),
('auth','identities','last_sign_in_at','anonymisieren','Nutzungsverhalten; wird geleert.'),
('auth','identities','created_at','keine pii','Technischer Zeitstempel.'),
('auth','identities','updated_at','keine pii','Technischer Zeitstempel.'),
('auth','identities','email','anonymisieren','Generierte Spalte aus identity_data — folgt automatisch, wird nie direkt geschrieben.'),
('auth','identities','id','keine pii','Technischer Schluessel.'),

-- -------------------------------------------------------------------- storage
('storage','objects','id','keine pii','Technischer Schluessel.'),
('storage','objects','bucket_id','keine pii','Bucket-Name.'),
('storage','objects','name','aufbewahren','Pfad des archivierten Belegartefakts bzw. der Quelldatei (10 Jahre, guidelines 014). Objekte geloeschter Entwuerfe und Import-Jobs werden ueber pending_storage_deletions hart entfernt.'),
('storage','objects','owner','aufbewahren','Verweis auf die bestehende Kontozeile (veraltete Spalte, von Supabase gefuehrt).'),
('storage','objects','created_at','keine pii','Technischer Zeitstempel.'),
('storage','objects','updated_at','keine pii','Technischer Zeitstempel.'),
('storage','objects','last_accessed_at','keine pii','Technischer Zeitstempel.'),
('storage','objects','metadata','keine pii','Groesse und MIME-Typ.'),
('storage','objects','path_tokens','aufbewahren','Generierte Zerlegung von name — folgt automatisch.'),
('storage','objects','version','keine pii','Storage-intern.'),
('storage','objects','owner_id','aufbewahren','Verweis auf die bestehende Kontozeile.'),
('storage','objects','user_metadata','keine pii','Von dieser App nicht gesetzt.');
