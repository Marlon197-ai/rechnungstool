"use client";

import Link from "next/link";
import { LogOut, UserCog } from "lucide-react";
import { signOut } from "@/lib/auth/actions";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

function initials(email: string): string {
  return email.slice(0, 2).toUpperCase();
}

export function UserMenu({ email }: { email: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Nutzer-Menü öffnen"
          className="rounded-full"
        >
          <Avatar className="size-7">
            <AvatarFallback className="bg-surface-3 text-xs font-medium">
              {initials(email)}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <span className="text-muted-foreground block text-xs">
            Angemeldet als
          </span>
          <span className="block truncate text-sm">{email}</span>
        </DropdownMenuLabel>

        <DropdownMenuSeparator />

        {/* Der Zugang gehoert zum Nutzer, nicht zum Mandanten — deshalb hier
            und nicht in der Hauptnavigation (Spec 14). */}
        <DropdownMenuItem asChild>
          <Link href="/konto">
            <UserCog className="size-4" aria-hidden />
            Kontoeinstellungen
          </Link>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        {/* Abmelden ist eine Mutation — Server Action statt Client-Fetch. */}
        <form action={signOut}>
          <DropdownMenuItem asChild>
            <button type="submit" className="w-full cursor-default">
              <LogOut className="size-4" aria-hidden />
              Abmelden
            </button>
          </DropdownMenuItem>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
