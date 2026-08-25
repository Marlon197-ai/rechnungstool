"use client";

import Link from "next/link";
import { useActionState } from "react";
import { MailCheck } from "lucide-react";
import { signUp, type AuthState } from "@/lib/auth/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function SignupForm() {
  const [state, action, pending] = useActionState<AuthState, FormData>(
    signUp,
    null,
  );

  if (state?.success) {
    return (
      <div role="status" className="flex flex-col gap-3">
        <span className="bg-primary/12 text-primary flex size-9 items-center justify-center rounded-lg">
          <MailCheck className="size-4.5" aria-hidden />
        </span>
        <p className="text-sm font-medium">Fast geschafft.</p>
        <p className="text-muted-foreground text-sm">
          Wir haben dir eine Bestätigungs-Mail geschickt. Öffne den Link darin,
          um die Registrierung abzuschließen und dich dann anzumelden.
        </p>
        <Button asChild variant="outline" size="lg" className="mt-1">
          <Link href="/login">Zur Anmeldung</Link>
        </Button>
      </div>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="email">E-Mail</Label>
        <Input id="email" type="email" name="email" required autoComplete="email" />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="password">Passwort</Label>
        <Input
          id="password"
          type="password"
          name="password"
          required
          minLength={8}
          autoComplete="new-password"
        />
        <p className="text-muted-foreground text-xs">Mindestens 8 Zeichen.</p>
      </div>

      {state?.error && (
        <p
          role="alert"
          className="border-destructive/30 bg-destructive/10 text-destructive rounded-md border px-3 py-2 text-sm"
        >
          {state.error}
        </p>
      )}

      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Wird registriert…" : "Registrieren"}
      </Button>

      <p className="text-muted-foreground text-sm">
        Schon ein Konto?{" "}
        <Link
          href="/login"
          className="text-foreground font-medium underline underline-offset-4"
        >
          Anmelden
        </Link>
      </p>
    </form>
  );
}
