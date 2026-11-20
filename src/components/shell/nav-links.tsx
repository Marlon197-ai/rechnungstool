"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Building2,
  FileSignature,
  FileText,
  FileUp,
  Inbox,
  LayoutDashboard,
  TrendingUp,
} from "lucide-react";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/angebote", label: "Angebote", icon: FileSignature },
  { href: "/rechnungen", label: "Rechnungen", icon: FileText },
  { href: "/import", label: "Import", icon: FileUp },
  { href: "/eingang", label: "Eingang", icon: Inbox },
  { href: "/umsatz", label: "Umsatz", icon: TrendingUp },
  { href: "/stammdaten", label: "Stammdaten", icon: Building2 },
] as const;

// Client-Komponente, weil der aktive Zustand am Pfad haengt. Bewusst so tief
// wie moeglich angesetzt: Layout und Header bleiben Server Components.
export function NavLinks({
  orientation = "vertical",
}: {
  orientation?: "vertical" | "horizontal";
}) {
  const pathname = usePathname();
  const isVertical = orientation === "vertical";

  return (
    <nav
      aria-label="Hauptnavigation"
      className={cn(
        "flex gap-0.5",
        isVertical ? "flex-col px-3" : "overflow-x-auto px-3 py-2",
      )}
    >
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const isActive = pathname === href || pathname.startsWith(`${href}/`);

        return (
          <Link
            key={href}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm whitespace-nowrap",
              "transition-colors duration-100 ease-standard",
              "focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2",
              isActive
                ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                : "text-muted-foreground hover:bg-sidebar-hover hover:text-foreground",
            )}
          >
            <Icon
              className={cn(
                "size-4 shrink-0",
                isActive ? "text-primary" : "text-muted-foreground",
              )}
              aria-hidden
            />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
