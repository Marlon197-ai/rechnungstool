-- Security-Review Spec 23 (22.11.2026), Befund N2
--
-- Zwischen Reservierung und Server-Upload konnte die reservierende Person mit
-- ihrem eigenen JWT eine beliebige Datei an den Pfad des Angebots-PDF legen.
-- Der Server erkannte die Abweichung (Byte-Gegenprobe) und bestaetigte nie —
-- hatte aber keinen Rueckweg: Ohne DELETE-Policy blieb der Pfad fuer immer
-- belegt, das versendete Angebot fuer immer ohne PDF.
--
-- Jetzt darf genau diese Person das Objekt loeschen, solange es nicht
-- bestaetigt ist — dieselbe Bedingung wie beim Ablegen (is_quote_pdf_path:
-- Pfad aus der Zeile, pdf_sha256 NULL, frische Reservierung derselben Person).
-- Ein bestaetigtes PDF bleibt unloeschbar. `storeQuotePdf` raeumt damit ein
-- abweichendes Objekt und legt das erzeugte neu ab (Entscheidung des
-- Betreibers vom 22.11.2026: "Loeschrecht im Fenster").

drop policy if exists quote_pdf_unconfirmed_delete on storage.objects;
create policy quote_pdf_unconfirmed_delete
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'invoices'
    and array_length(storage.foldername(name), 1) = 3
    and private.is_quote_pdf_path(
          (storage.foldername(name))[1],
          (storage.foldername(name))[2],
          (storage.foldername(name))[3],
          storage.filename(name)
        )
  );
