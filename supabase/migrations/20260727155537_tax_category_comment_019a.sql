-- guidelines 019a: Der Kleinunternehmer-Modus nutzt `E` (exempt) mit
-- Befreiungsgrund BT-120, nicht `Z` (zero rated). Empirisch belegt: BR-Z-10
-- verbietet `Z` jeden Befreiungsgrund, BR-E-10 verlangt ihn fuer `E` — der
-- § 19-Hinweis ist deshalb nur mit `E` strukturiert abbildbar.
--
-- Reine Kommentar-Korrektur; die CHECK-Constraint laesst beide Codes weiterhin
-- zu (BR-DE-16 listet sie), der Kleinunternehmer-Pfad nutzt nur noch `E`.
comment on column public.invoice_items.tax_category is
  'BT-151 Umsatzsteuerkategorie (UNTDID 5305). MVP nutzt S (Regelsatz 19/7) und E (Kleinunternehmer, 0% mit Befreiungsgrund BT-120, guidelines 019a).';
