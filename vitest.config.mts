import { defineConfig } from "vitest/config";

/**
 * Vitest fuer die **reinen Funktionen** dieses Projekts (Spec 15).
 *
 * Bewusst schlanker als der Next.js-Guide (`node_modules/next/dist/docs/
 * 01-app/02-guides/testing/vitest.md`): Der Guide richtet zusaetzlich jsdom,
 * `@vitejs/plugin-react` und React Testing Library ein, weil er auf
 * Komponententests zielt. Spec 15 begruendet den Runner aber mit
 * Steuer-Engine, Bucket-Ableitung, Pflichtangaben-Check und Inventar-Drift —
 * alles Logik ohne DOM. Vier ungenutzte Abhaengigkeiten in der Pipeline waeren
 * nur laengere CI-Zeit. Sobald eine Spec eine Komponente testen will, kommen
 * jsdom und RTL dazu; bis dahin ist `environment: "node"` ehrlicher.
 *
 * Die Oberflaeche wird stattdessen im Visual Verification Loop geprueft
 * (`rules/verification.md`, Typ „UI-Komponente") — dort mit echtem Browser,
 * echten Themes und echten Zustaenden.
 *
 * Der Guide nennt fuer die `@/`-Pfade zusaetzlich `vite-tsconfig-paths`. Vite
 * loest sie inzwischen selbst auf und weist beim Lauf ausdruecklich darauf
 * hin; das Plugin ist deshalb wieder ausgebaut — eine Abhaengigkeit weniger
 * in der Pipeline, und die Aufloesung kommt aus derselben `tsconfig.json`,
 * gegen die auch `npm run typecheck` laeuft.
 */
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
  },
});
