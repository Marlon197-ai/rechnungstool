import Link from "next/link";
import { AuthCard } from "@/components/auth/auth-card";
import { Button } from "@/components/ui/button";

export default function AuthCodeErrorPage() {
  return (
    <AuthCard
      title="Bestätigung fehlgeschlagen"
      description="Der Bestätigungslink ist ungültig oder abgelaufen. Bitte registriere dich erneut oder fordere einen neuen Link an."
    >
      <div className="flex gap-2">
        <Button asChild size="lg">
          <Link href="/login">Zur Anmeldung</Link>
        </Button>
        <Button asChild variant="outline" size="lg">
          <Link href="/signup">Neu registrieren</Link>
        </Button>
      </div>
    </AuthCard>
  );
}
