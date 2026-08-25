"use client";

import { DownloadIcon, FileCodeIcon, FileTextIcon } from "lucide-react";

import { FORMAT_LABEL, isPdfOnly } from "@/lib/invoice/artifacts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * Die Ausgabeformate einer festgeschriebenen Rechnung (guidelines 006).
 *
 * Im E-Rechnungs-Pfad werden immer beide erzeugt (Spec 06/07) — gewaehlt wird
 * beim Herunterladen. Deshalb ein Menue und nicht zwei gleichrangige Knoepfe:
 * Fuer den Nutzer ist das eine Aktion („herunterladen") mit einer Entscheidung
 * darin, nicht zwei Aktionen.
 *
 * Im Pfad `pdf_only` (Spec 13) gibt es diese Entscheidung nicht: Es existiert
 * genau ein Artefakt. Der XRechnung-Eintrag entfaellt dann **ganz**, statt
 * deaktiviert stehenzubleiben — die Route antwortet fuer diese Rechnung sauber
 * mit 404, aber ein Knopf, der nur erklaeren kann, warum es ihn nicht gibt,
 * ist kein Angebot. Der Beleg hat kein XML; das steht in der Detailansicht
 * daneben und muss nicht im Menue wiederholt werden.
 *
 * Die Links zeigen auf einen Route Handler, der server-seitig eine kurzlebige
 * Signed URL erzeugt und dorthin weiterleitet. Ein direkter Storage-Link im
 * Markup waere entweder oeffentlich oder abgelaufen.
 */
export function DownloadMenu({
  invoiceId,
  outputMode,
  disabled,
}: {
  invoiceId: string;
  outputMode: string;
  disabled?: boolean;
}) {
  const pdfOnly = isPdfOnly(outputMode);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" disabled={disabled}>
          <DownloadIcon data-icon="inline-start" aria-hidden />
          Herunterladen
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          {pdfOnly ? "Archiviertes Dokument (ohne XML)" : "Archiviertes Dokument"}
        </DropdownMenuLabel>

        <DropdownMenuItem asChild>
          <a href={`/api/invoices/${invoiceId}/download?format=zugferd`} download>
            <FileTextIcon aria-hidden />
            {pdfOnly ? "Rechnung (PDF)" : FORMAT_LABEL.zugferd}
          </a>
        </DropdownMenuItem>

        {!pdfOnly && (
          <DropdownMenuItem asChild>
            <a href={`/api/invoices/${invoiceId}/download?format=xrechnung`} download>
              <FileCodeIcon aria-hidden />
              {FORMAT_LABEL.xrechnung}
            </a>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
