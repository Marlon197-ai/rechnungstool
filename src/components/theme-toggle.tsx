"use client";

import { useTheme } from "next-themes";
import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ThemeToggle() {
  const { setTheme } = useTheme();

  // Welches Icon gilt, entscheidet die dark-Klasse am <html> — nicht React.
  // Damit gibt es weder Hydration-Mismatch noch einen mounted-Effekt, und das
  // Icon stimmt schon vor der Hydration (next-themes setzt die Klasse per
  // Inline-Script vor dem ersten Paint).
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Design umschalten"
      onClick={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
      className="text-muted-foreground hover:text-foreground"
    >
      <Sun className="hidden size-4 dark:block" aria-hidden />
      <Moon className="size-4 dark:hidden" aria-hidden />
    </Button>
  );
}
