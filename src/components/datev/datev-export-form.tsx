"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DATEV_EXCLUSION_TEXT } from "@/lib/incoming/labels";

export type ExportRow = {
  id: string;
  number: string;
  supplier: string;
  date: string;
  gross: string;
};

type Problem = { invoiceId: string; reason: string };

/**
 * Auswahl und Bestaetigung eines DATEV-Laufs (Spec 22). Vorausgewaehlt ist
 * alles Exportierbare; die Datenbank prueft beim Lauf jeden Beleg noch einmal.
 */
export function DatevExportForm({ rows, blocked }: { rows: ExportRow[]; blocked: string | null }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(() => new Set(rows.map((r) => r.id)));
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string; problems?: Problem[] } | null>(null);

  const toggle = (id: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  async function submit() {
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/incoming/datev-export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: [...selected] }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        itemCount?: number;
        excluded?: Problem[];
      };
      if (!response.ok) {
        setMessage({ kind: "error", text: body.error ?? "Der Export ist fehlgeschlagen.", problems: body.excluded });
        return;
      }
      setMessage({ kind: "success", text: `${body.itemCount ?? 0} Belege exportiert. Das Paket steht unten zum Download bereit.` });
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  const numberOf = new Map(rows.map((r) => [r.id, r.number]));

  return (
    <div className="flex flex-col gap-3">
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[36rem] text-sm">
          <thead className="text-muted-foreground border-border border-b text-left">
            <tr>
              <th className="w-10 px-3 py-2.5">
                <span className="sr-only">Auswahl</span>
              </th>
              <th className="px-3 py-2.5 font-medium">Rechnungsnr.</th>
              <th className="px-3 py-2.5 font-medium">Lieferant</th>
              <th className="px-3 py-2.5 font-medium">Datum</th>
              <th className="px-3 py-2.5 text-right font-medium">Brutto</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-border/60 border-b last:border-0">
                <td className="px-3 py-2.5">
                  <Checkbox
                    checked={selected.has(row.id)}
                    onCheckedChange={(value) => toggle(row.id, value === true)}
                    aria-label={`Beleg ${row.number} exportieren`}
                    disabled={blocked !== null}
                  />
                </td>
                <td className="px-3 py-2.5 font-medium">{row.number}</td>
                <td className="text-muted-foreground px-3 py-2.5">{row.supplier}</td>
                <td className="text-muted-foreground px-3 py-2.5 tabular-nums">{row.date}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{row.gross}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" onClick={submit} disabled={pending || blocked !== null || selected.size === 0}>
          {pending ? "Exportiert …" : `${selected.size} Belege exportieren`}
        </Button>
        {blocked ? <span className="text-muted-foreground text-sm">{blocked}</span> : null}
      </div>
      <p className="text-muted-foreground text-xs">
        Exportierte Belege sind danach unveränderbar. Eine erneute Übertragung läuft über das gespeicherte Paket.
      </p>

      {message ? (
        <div role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-destructive text-sm" : "text-muted-foreground text-sm"}>
          <p>{message.text}</p>
          {message.problems && message.problems.length > 0 ? (
            <ul className="mt-1 list-disc pl-5 text-xs">
              {message.problems.map((p) => (
                <li key={`${p.invoiceId}-${p.reason}`}>
                  {numberOf.get(p.invoiceId) ?? "Beleg"}: {DATEV_EXCLUSION_TEXT[p.reason] ?? p.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
