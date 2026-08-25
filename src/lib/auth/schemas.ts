import { z } from "zod";

// Server-seitige Validierung der Auth-Formulare. Client-Validierung ist reine
// UX (rules/code-conventions.md).
export const credentialsSchema = z.object({
  email: z.string().trim().email("Bitte eine gültige E-Mail-Adresse eingeben."),
  password: z
    .string()
    .min(8, "Das Passwort muss mindestens 8 Zeichen lang sein."),
});

export type Credentials = z.infer<typeof credentialsSchema>;
