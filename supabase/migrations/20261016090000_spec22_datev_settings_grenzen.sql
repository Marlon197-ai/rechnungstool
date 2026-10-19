-- Spec 22 / A1: Wertebereiche der DATEV-Einstellungen nach der Formatquelle
--
-- `20261004090000_spec22_datev_export` setzte Plausibilitaetsgrenzen, weil die
-- Formatbeschreibung damals nicht vorlag. Jetzt gelten die Grenzen des Headers
-- im DATEV-Format (developer.datev.de, DATEV-Format > Header):
--
--   Feld 11 Beraternummer     1001 – 9 999 999
--   Feld 12 Mandantennummer   1 – 99 999
--   Feld 14 Sachkontenlaenge  4 – 8
--
-- Dieselben Grenzen prueft das Formular (`datevSettingsSchema` in
-- `src/lib/incoming/datev/types.ts`). Eine bestehende Zeile ausserhalb der
-- Bereiche laesst die Migration scheitern — gewollt: Sie ergaebe ohnehin
-- keine importierbare Datei und muss vorher korrigiert werden.

alter table public.datev_settings
  drop constraint datev_settings_consultant_number_check,
  drop constraint datev_settings_client_number_check,
  drop constraint datev_settings_gl_account_length_check,
  add constraint datev_settings_consultant_number_check
    check (consultant_number between 1001 and 9999999),
  add constraint datev_settings_client_number_check
    check (client_number between 1 and 99999),
  add constraint datev_settings_gl_account_length_check
    check (gl_account_length between 4 and 8);
