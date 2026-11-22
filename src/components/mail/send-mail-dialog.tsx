"use client";

import { useState, useTransition } from "react";
import { CircleAlert, LoaderIcon, Mail, TriangleAlert } from "lucide-react";

import { prepareMailto } from "@/lib/mail/actions";
import type { MailKind } from "@/lib/mail/template";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * „Per E-Mail senden“ (Spec 24, guidelines 036). Zeigt den befuellten
 * Entwurf und bietet die zwei Wege an. Die App verschickt nichts:
 *
 *  - `.eml`: Download der Entwurfsdatei (`/api/…/mail-draft`), Doppelklick
 *    oeffnet sie in Outlook als Entwurf mit Anhang.
 *  - `mailto`: oeffnet das Mailprogramm und laedt den Beleg parallel herunter.
 *
 * Protokolliert wird serverseitig (Route bzw. `prepareMailto`).
 */

type Way = "eml" | "mailto";
type Format = "zugferd" | "xrechnung";

export function SendMailDialog({
  kind,
  documentId,
  preview,
  defaultWay,
  formats,
}: {
  kind: MailKind;
  documentId: string;
  preview: { to: string | null; subject: string; body: string; recipientFromImport?: boolean };
  defaultWay: Way;
  /** Nur Rechnungen: waehlbare Anhangsformate (bei `pdf_only` nur ZUGFeRD-PDF). */
  formats?: Format[];
}) {
  const [open, setOpen] = useState(false);
  const [way, setWay] = useState<Way>(defaultWay);
  const [format, setFormat] = useState<Format>("zugferd");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const base = kind === "invoice" ? `/api/invoices/${documentId}` : `/api/quotes/${documentId}`;

  function download(href: string) {
    const link = document.createElement("a");
    link.href = href;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function create() {
    setError(null);
    setMessage(null);

    if (way === "eml") {
      download(`${base}/mail-draft${kind === "invoice" ? `?format=${format}` : ""}`);
      setMessage("Die Entwurfsdatei wird heruntergeladen. Per Doppelklick öffnet sie Outlook als Entwurf mit Anhang.");
      return;
    }

    startTransition(async () => {
      const result = await prepareMailto(kind, documentId, kind === "invoice" ? format : null);
      if (result.status === "error") {
        setError(result.message);
        return;
      }
      download(result.downloadHref);
      window.location.href = result.href;
      setMessage(
        (result.truncated ? "Der Text war zu lang für einen Mail-Link und wurde gekürzt. " : "") +
          "Das Mailprogramm öffnet sich; den heruntergeladenen Beleg bitte selbst anhängen.",
      );
    });
  }

  const option = (active: boolean) =>
    cn(
      "focus-within:ring-ring/50 flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm transition-colors duration-100 focus-within:ring-3",
      active ? "border-primary/60 bg-primary/10" : "border-border hover:bg-surface-2",
    );

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <Mail data-icon="inline-start" aria-hidden />
        Per E-Mail senden
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Per E-Mail senden</DialogTitle>
            <DialogDescription>
              Die App verschickt nichts selbst. Sie bereitet die Mail vor; abgeschickt wird in deinem
              Mailprogramm.
            </DialogDescription>
          </DialogHeader>

          <dl className="grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">An</dt>
            <dd>
              {preview.to ?? (
                <span className="text-muted-foreground">
                  Keine E-Mail-Adresse am Beleg — bitte im Mailprogramm eintragen.
                </span>
              )}
              {/* Review N1 (Spec 24): Eine Adresse aus einem importierten Dokument hat ein
                  Modell gelesen — eine eingeschleuste Anweisung koennte sie gesetzt haben. */}
              {preview.to && preview.recipientFromImport ? (
                <p role="status" className="mt-1 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-500">
                  <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
                  Diese Adresse stammt aus einem importierten Dokument. Bitte vor dem Senden prüfen, ob sie zum Kunden gehört.
                </p>
              ) : null}
            </dd>
            <dt className="text-muted-foreground">Betreff</dt>
            <dd>{preview.subject}</dd>
            <dt className="text-muted-foreground">Text</dt>
            <dd className="bg-surface-2 max-h-40 overflow-y-auto rounded-md p-2.5 text-sm whitespace-pre-line">
              {preview.body}
            </dd>
          </dl>

          {formats && formats.length > 1 ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-muted-foreground mb-1 text-xs font-medium">Anhang</legend>
              <div className="grid grid-cols-2 gap-2">
                {formats.map((value) => (
                  <label key={value} className={option(format === value)}>
                    <input
                      type="radio"
                      name="format"
                      value={value}
                      checked={format === value}
                      onChange={() => setFormat(value)}
                      className="accent-primary mt-0.5"
                    />
                    {value === "zugferd" ? "ZUGFeRD-PDF" : "XRechnung (XML)"}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}

          <fieldset className="flex flex-col gap-2">
            <legend className="text-muted-foreground mb-1 text-xs font-medium">Weg</legend>
            <label className={option(way === "mailto")}>
              <input
                type="radio"
                name="way"
                value="mailto"
                checked={way === "mailto"}
                onChange={() => setWay("mailto")}
                className="accent-primary mt-0.5"
              />
              <span>
                <span className="font-medium">E-Mail-Programm öffnen</span>
                <span className="text-muted-foreground block text-xs">
                  Empfänger, Betreff und Text sind gesetzt; der Beleg wird heruntergeladen und von dir
                  angehängt. Geht auch mit Webmail.
                </span>
              </span>
            </label>
            <label className={option(way === "eml")}>
              <input
                type="radio"
                name="way"
                value="eml"
                checked={way === "eml"}
                onChange={() => setWay("eml")}
                className="accent-primary mt-0.5"
              />
              <span>
                <span className="font-medium">Entwurfsdatei für Outlook (.eml)</span>
                <span className="text-muted-foreground block text-xs">
                  Enthält den Beleg schon als Anhang. Per Doppelklick öffnen, prüfen, senden.
                </span>
              </span>
            </label>
          </fieldset>

          {message ? (
            <p role="status" className="text-sm">
              {message}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-destructive flex items-start gap-2 text-sm">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={isPending}>
                Schließen
              </Button>
            </DialogClose>
            <Button type="button" onClick={create} disabled={isPending}>
              {isPending ? (
                <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
              ) : (
                <Mail data-icon="inline-start" aria-hidden />
              )}
              Entwurf erzeugen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
