import { AuthCard } from "@/components/auth/auth-card";
import { LoginForm } from "@/components/auth/login-form";

export default function LoginPage() {
  return (
    <AuthCard title="Anmelden" description="Melde dich mit E-Mail und Passwort an.">
      <LoginForm />
    </AuthCard>
  );
}
