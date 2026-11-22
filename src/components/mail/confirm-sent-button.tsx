"use client";

import { useState, useTransition } from "react";
import { Check, LoaderIcon } from "lucide-react";

import { confirmSent } from "@/lib/mail/actions";
import type { MailKind } from "@/lib/mail/template";
import { Button } from "@/components/ui/button";

/** „Als versendet markieren“ (Spec 24). Ändert keinen Belegstatus. */
export function ConfirmSentButton({ kind, documentId }: { kind: MailKind; documentId: string }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await confirmSent(kind, documentId);
            if (result.status === "error") setError(result.message);
          })
        }
      >
        {isPending ? (
          <LoaderIcon className="animate-spin" data-icon="inline-start" aria-hidden />
        ) : (
          <Check data-icon="inline-start" aria-hidden />
        )}
        Als versendet markieren
      </Button>
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
