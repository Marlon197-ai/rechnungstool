import { AuthCard } from "@/components/auth/auth-card";
import { SignupForm } from "@/components/auth/signup-form";

export default function SignupPage() {
  return (
    <AuthCard
      title="Konto erstellen"
      description="Mit der Registrierung wird automatisch deine erste Organisation angelegt."
    >
      <SignupForm />
    </AuthCard>
  );
}
