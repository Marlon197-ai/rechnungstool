-- ============================================================================
-- 04 — Verkaeufer-Stammdaten: Kontaktgruppe BG-6 auf public.profiles
-- ============================================================================
-- XRechnung (CIUS zu EN 16931) erzwingt die Verkaeufer-Kontaktgruppe, die das
-- Fundament aus Spec 01 noch nicht kannte:
--   BR-DE-2  BG-6 SELLER CONTACT muss vorhanden sein
--   BR-DE-5  BT-41 Kontaktname
--   BR-DE-6  BT-42 Telefon
--   BR-DE-7  BT-43 E-Mail
-- (Feldsemantik gegen die ZUGFeRD-/CII-Doku geprueft: DefinedTradeContact mit
--  PersonName, TelephoneUniversalCommunication, EmailURIUniversalCommunication.)
--
-- Die Spalten bleiben bewusst nullable: ein Profil darf unvollstaendig
-- gespeichert werden (Teilspeichern, Spec 04). Die Pflicht ist eine Eigenschaft
-- der Rechnung, nicht der Zeile — sie greift beim Finalisieren (Spec 07) und
-- wird bis dahin ueber getProfileReadiness() sichtbar gemacht.

alter table public.profiles
  add column if not exists seller_contact_name  text,  -- BT-41
  add column if not exists seller_contact_phone text,  -- BT-42
  add column if not exists seller_contact_email text;  -- BT-43

comment on column public.profiles.seller_contact_name  is 'BT-41 Verkaeufer-Kontaktname (XRechnung BR-DE-5)';
comment on column public.profiles.seller_contact_phone is 'BT-42 Verkaeufer-Telefon (XRechnung BR-DE-6)';
comment on column public.profiles.seller_contact_email is 'BT-43 Verkaeufer-E-Mail (XRechnung BR-DE-7)';

-- RLS: keine neue Policy noetig. profile_all (Spec 01) gilt fuer die ganze
-- Zeile, also auch fuer die neuen Spalten.
