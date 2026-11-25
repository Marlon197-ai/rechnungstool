"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircleIcon, DownloadIcon, LoaderIcon, MailCheckIcon, Trash2Icon } from "lucide-react";

import { deleteDrafts } from "@/lib/invoice/actions";
import { formatDate, formatEuro } from "@/lib/invoice/format";
import type { InvoiceListRow } from "@/lib/invoice/queries";
import { InvoiceStatus, invoiceStatusInfo } from "@/components/invoice/invoice-status";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * Die Rechnungstabelle (Spec 09, guidelines 017).
 *
 * **Eine** Tabelle fuer alles: Entwuerfe, finalisierte, stornierte und
 * Storno-Belege im selben Raster. Der Status steht als Punkt + Label links,
 * nicht als gefuellter Pill — sonst waere die Liste bunt und der Status kein
 * Signal mehr (`rules/design-system.md`).
 *
 * Client-Komponente allein wegen der **Auswahl**. Die Zeilen kommen fertig aus
 * der Server Component; hier lebt nur, welche davon angehakt sind.
 *
 * Die Zeile ist ein `<Link>` und kein `onClick`-Handler: Sie soll mit der
 * Tastatur erreichbar sein, im neuen Tab zu oeffnen und im Statusbalken des
 * Browsers ihr Ziel zeigen. Die Checkbox liegt deshalb *neben* dem Link und
 * nicht darin — ein Bedienelement in einem Link waere weder gueltiges HTML
 * noch bedienbar.
 */

/**
 * Das Raster teilen Kopfzeile und Zeilen — eine Definition, keine zwei.
 *
 * Der Empfaenger bekommt `minmax(7rem,1fr)` und nicht `minmax(0,1fr)`: Mit `0`
 * als Untergrenze schrumpft er auf die Restbreite zusammen, sobald die festen
 * Spalten viel Platz nehmen — im ersten Verifikationslauf blieben davon 30px
 * uebrig, die Namen standen als „M…" da und die Kopfzeilen ueberlappten. Die
 * Untergrenze zwingt stattdessen die Tabelle in den horizontalen Scroll, wenn
 * es wirklich zu eng wird.
 *
 * Die Nummer erscheint erst ab `md`: Auf schmalen Flaechen ist der Empfaenger
 * die Information, nach der gesucht wird — die Nummer steht in der
 * Detailansicht.
 */
const GRID =
  "grid grid-cols-[1.25rem_6.75rem_minmax(7rem,1fr)_5.5rem_6.5rem] items-center gap-x-3 md:grid-cols-[1.25rem_6.75rem_8rem_minmax(7rem,1fr)_5.5rem_6.5rem]";

export function InvoiceTable({
  rows,
  sentIds = [],
}: {
  rows: InvoiceListRow[];
  /** Spec 24 (Entscheidung B): als versendet bestaetigte Rechnungen. */
  sentIds?: string[];
}) {
  const sent = useMemo(() => new Set(sentIds), [sentIds]);
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isDeleting, startDelete] = useTransition();
  const [isZipping, setZipping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);

  const selectedRows = useMemo(
    () => [...selected].map((id) => byId.get(id)).filter((row) => row !== undefined),
    [selected, byId],
  );

  // Entwuerfe haben keine Artefakte — sie wurden nie festgeschrieben. Sie sind
  // trotzdem auswaehlbar, weil das Bulk-Loeschen genau sie meint; sie fallen
  // erst beim Download heraus (guidelines 017).
  const downloadable = selectedRows.filter((row) => row.artifact_pdf_path !== null);
  const removable = selectedRows.filter((row) => row.status === "draft");

  const allSelected = rows.length > 0 && selected.size === rows.length;
  const someSelected = selected.size > 0 && !allSelected;

  function toggleAll(checked: boolean) {
    setError(null);
    setSelected(checked ? new Set(rows.map((row) => row.id)) : new Set());
  }

  function toggleRow(id: string, checked: boolean) {
    setError(null);
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /**
   * Der Sammel-Download laeuft ueber `fetch` und nicht ueber ein Formular.
   *
   * Ein Formular-POST wuerde die Seite verlassen: Im Erfolgsfall bliebe sie
   * stehen, im Fehlerfall landete der Nutzer aber auf einer nackten
   * JSON-Antwort und haette seine Auswahl verloren. So bleibt der Fehler in
   * der Oberflaeche, in der er entstanden ist.
   */
  async function downloadZip() {
    setError(null);
    setZipping(true);

    try {
      const response = await fetch("/api/invoices/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: downloadable.map((row) => row.id) }),
      });

      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        const message =
          body !== null && typeof body === "object" && "error" in body
            ? String((body as { error: unknown }).error)
            : "Der Download ist fehlgeschlagen. Bitte erneut versuchen.";
        setError(message);
        return;
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileNameFrom(response.headers.get("content-disposition"));
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      const skipped = Number(response.headers.get("x-export-skipped") ?? "0");
      if (skipped > 0) {
        setError(
          `${skipped} Dokument${skipped === 1 ? "" : "e"} konnte${skipped === 1 ? "" : "n"} nicht gelesen oder nicht als unverändert bestätigt werden und fehlt${skipped === 1 ? "" : "en"} im ZIP. Einzeln öffnen prüft und stellt das Dokument wieder her.`,
        );
      }
    } catch {
      setError("Der Download ist fehlgeschlagen. Bitte erneut versuchen.");
    } finally {
      setZipping(false);
    }
  }

  function confirmDelete() {
    const ids = removable.map((row) => row.id);

    startDelete(async () => {
      const result = await deleteDrafts(ids);

      setConfirmOpen(false);

      if (result.status === "error") {
        setError(result.message);
        return;
      }

      setSelected(new Set());
      setError(null);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-3">
      {selected.size > 0 ? (
        <div className="border-border bg-surface-2 ring-elevated flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2">
          <span className="text-sm">
            {selected.size} ausgewählt
            <span className="text-muted-foreground">
              {" · "}
              {downloadable.length} mit Beleg
              {removable.length > 0 ? ` · ${removable.length} Entwurf${removable.length === 1 ? "" : "e"}` : ""}
            </span>
          </span>

          <div className="ml-auto flex items-center gap-2">
            <Button
              size="sm"
              onClick={downloadZip}
              disabled={downloadable.length === 0 || isZipping}
              title={
                downloadable.length === 0
                  ? "Entwürfe haben noch keine Belege — sie entstehen erst beim Finalisieren."
                  : undefined
              }
            >
              {isZipping ? (
                <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
              ) : (
                <DownloadIcon data-icon="inline-start" aria-hidden />
              )}
              Ausgewählte herunterladen
              {downloadable.length > 0 ? ` (${downloadable.length})` : ""}
            </Button>

            {removable.length > 0 ? (
              <Button size="sm" variant="destructive" onClick={() => setConfirmOpen(true)}>
                <Trash2Icon data-icon="inline-start" aria-hidden />
                Entwürfe löschen ({removable.length})
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <p
          role="status"
          className="text-destructive border-destructive/30 bg-destructive/10 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm"
        >
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}

      {/* Die Tabelle scrollt notfalls in sich selbst — die Seite darf es nie
          (`rules/design-system.md`: dichte, saubere Tabelle). */}
      <div className="border-border bg-surface-1 ring-elevated overflow-x-auto rounded-xl border">
        <div
          className={cn(
            GRID,
            "text-muted-foreground border-border bg-surface-2 min-w-max border-b px-4 py-2 text-xs font-medium whitespace-nowrap",
          )}
        >
          <Checkbox
            checked={allSelected ? true : someSelected ? "indeterminate" : false}
            onCheckedChange={(value) => toggleAll(value === true)}
            aria-label="Alle Zeilen auswählen"
          />
          <span>Status</span>
          <span className="hidden md:block">Nummer</span>
          <span>Empfänger</span>
          <span>Datum</span>
          <span className="text-right">Brutto</span>
        </div>

        <ul className="divide-border min-w-max divide-y">
          {rows.map((row) => {
            const status = invoiceStatusInfo(row);
            const isSelected = selected.has(row.id);

            return (
              <li
                key={row.id}
                data-selected={isSelected ? "" : undefined}
                className="hover:bg-surface-2 data-selected:bg-surface-2 relative transition-colors duration-100"
              >
                <div className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center pl-4">
                  <Checkbox
                    checked={isSelected}
                    onCheckedChange={(value) => toggleRow(row.id, value === true)}
                    aria-label={`${row.number ?? "Entwurf"} auswählen`}
                    className="pointer-events-auto"
                  />
                </div>

                <Link
                  href={`/rechnungen/${row.id}`}
                  className={cn(
                    GRID,
                    "focus-visible:ring-ring/60 px-4 py-2.5 text-sm outline-none focus-visible:-outline-offset-2 focus-visible:ring-2 focus-visible:ring-inset",
                  )}
                >
                  {/* Platzhalter fuer die Checkbox-Spalte: Der Link darf sie
                      nicht enthalten, das Raster braucht sie trotzdem. */}
                  <span aria-hidden />

                  <InvoiceStatus invoice={row} className="whitespace-nowrap" />

                  <span className="text-muted-foreground hidden truncate font-mono text-xs md:block">
                    {row.number ?? "Entwurf"}
                  </span>

                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate">{row.buyer_name ?? "Ohne Empfänger"}</span>
                    {sent.has(row.id) ? (
                      <span title="Als versendet markiert" className="text-muted-foreground shrink-0">
                        <MailCheckIcon className="size-3.5" aria-hidden />
                        <span className="sr-only">versendet</span>
                      </span>
                    ) : null}
                  </span>

                  <span className="text-muted-foreground text-xs whitespace-nowrap tabular-nums">
                    {formatDate(row.issue_date)}
                  </span>

                  <span
                    className={cn(
                      "text-right whitespace-nowrap tabular-nums",
                      status.struck && "text-muted-foreground line-through",
                    )}
                  >
                    {formatEuro(String(row.total_gross))}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {removable.length === 1 ? "Entwurf löschen?" : `${removable.length} Entwürfe löschen?`}
            </DialogTitle>
            <DialogDescription>
              Entwürfe tragen keine Rechnungsnummer und reißen beim Löschen keine Lücke in den
              Nummernkreis. Das Löschen lässt sich nicht rückgängig machen.
              {removable.length < selected.size
                ? " Finalisierte Rechnungen in der Auswahl bleiben unberührt — sie sind unveränderbar."
                : ""}
            </DialogDescription>
          </DialogHeader>

          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost" disabled={isDeleting}>
                Abbrechen
              </Button>
            </DialogClose>
            <Button variant="destructive" onClick={confirmDelete} disabled={isDeleting}>
              {isDeleting ? (
                <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
              ) : (
                <Trash2Icon data-icon="inline-start" aria-hidden />
              )}
              Endgültig löschen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Dateiname aus dem `Content-Disposition`-Header.
 *
 * Der Server bestimmt ihn; der Fallback greift nur, wenn ein Proxy den Header
 * unterwegs verliert.
 */
function fileNameFrom(header: string | null): string {
  const match = header ? /filename="([^"]+)"/.exec(header) : null;
  return match ? match[1] : "rechnungen.zip";
}
