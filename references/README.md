# References

Rechercheergebnisse und Referenzmaterial. Nichts hier ist verbindlich — verbindliche Regeln stehen in `rules/`, Entscheidungen in `guidelines.md`. Dieser Ordner ist die Grundlage, auf der beides entsteht.

| Datei / Ordner | Inhalt |
|---|---|
| `kurztour.md` | Rundgang durch die App für den Einstieg: beide Richtungen, Code-Orte, lokaler Start, Prüfbefehle. |
| `kickoff.md` | Der ursprüngliche Projektauftrag: Vision, Scope, Stack, Sicherheitsanforderungen, Workflow-Erwartung. Historisches Dokument — bei Abweichungen gilt `guidelines.md`. |
| `discovery.md` | **Phase 1.** Konsolidierte Findings aus vier parallelen Recherchen: UX-Patterns bei Rechnungs-/Billing-Tools · E-Rechnung-Erzeugung in Node/TypeScript · lokale LLM-Dokument-Extraktion · Supabase Auth/Storage/GoBD in Next.js. Je Abschnitt Kern-Erkenntnisse plus konkrete Empfehlung für dieses Projekt, jede Empfehlung mit Quelle. |
| `design-analysis.md` | **Phase 3.** Ergebnisse der Live-Design-Exploration: Farbpaletten, Typography, Spacing, Motion, Layout, Tabellen-, Filter- und Chart-Darstellungen, Status-Badges. |
| `security-audit-2026-10-30.md` | Sicherheits-Audit der Anwendungsschicht + SQL-/RLS-Durchgang (Befunde F1–F3, R1–R3). |
| `security-review-2026-11-06.md` | Gesamt-Review nach der generischen Security-Checkliste (K1, H1/H2, M1–M4, N1–N7) inkl. Abschnitt F: Referenzfall für einen späteren Security-Review-Skill. |
| `inspiration/` | Referenz-Screenshots — Patterns, die wir treffen wollen. |
| `anti-inspiration/` | Gegenbeispiele — Patterns, die wir bewusst vermeiden. |

Recherche-Regel: Bei API-, Format- und Versionsdetails **immer aktuelle Quellen via Context7 oder Web holen**, nie aus dem Modellgedächtnis ableiten. Das gilt besonders für das E-Rechnungs-Format-Ökosystem und die Modell-Landschaft — beide ändern sich schnell. Jede Empfehlung in `discovery.md` trägt ihre Quelle.
