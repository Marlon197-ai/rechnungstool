"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * Erneuter Anlauf fuer einen gescheiterten Job.
 *
 * Dieselbe Route wie die erste Stufe (`advance`) — die Pipeline ist idempotent,
 * ein Retry ueberschreibt sauber statt zu duplizieren (`rules/security.md`).
 * Beim PDF-Pfad setzt `advance` den Job nur wieder auf `uploaded`; ziehen muss
 * ihn danach der Worker (008).
 */
export function RetryButton({
  jobId,
  endpoint = "/api/imports",
}: {
  jobId: string;
  /** Spec 19: Eingangs-Jobs laufen ueber `/api/incoming/[id]/advance`. */
  endpoint?: "/api/imports" | "/api/incoming";
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        await fetch(`${endpoint}/${jobId}/advance`, { method: "POST" }).catch(() => null);
        setPending(false);
        router.refresh();
      }}
    >
      {pending ? "Startet …" : "Erneut versuchen"}
    </Button>
  );
}
