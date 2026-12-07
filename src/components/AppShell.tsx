"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils/cn";
import { DisclaimerBanner } from "@/components/DisclaimerBanner";
import { ThemeToggle } from "@/components/ThemeToggle";

const NAV = [
  { href: "/", label: "Overview" },
  { href: "/nfl", label: "NFL" },
  { href: "/nba", label: "NBA" },
  { href: "/picks", label: "All Picks" },
  { href: "/calculator", label: "EV Calc" },
  { href: "/parlays", label: "Slips" },
  { href: "/teams", label: "Teams" },
  { href: "/research", label: "Research" },
  { href: "/results", label: "Results" },
  { href: "/analytics", label: "Audit & CLV" },
  { href: "/settings", label: "Settings" },
];

function NavLinks() {
  const pathname = usePathname();
  // On a phone the nav row scrolls; keep the current page in view.
  const activeRef = React.useRef<HTMLAnchorElement>(null);
  React.useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [pathname]);
  return (
    <nav aria-label="Main" className="no-scrollbar min-w-0 overflow-x-auto">
      <ul className="flex min-w-max items-center gap-0.5 text-sm">
        {NAV.map(({ href, label }) => {
          const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <li key={href}>
              <Link
                ref={active ? activeRef : undefined}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex h-11 items-center rounded-lg px-2.5 text-xs font-medium transition-colors duration-150 sm:h-8 sm:text-[13px]",
                  active
                    ? "bg-white/[0.08] text-foreground shadow-sm ring-1 ring-inset ring-border-strong dark:bg-white/[0.08]"
                    : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                )}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Today's date as a dateline. Server and browser share a clock here, but the text is allowed to differ at midnight. */
function Dateline() {
  const today = new Date().toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return (
    <p className="hidden font-mono text-[11px] tabular-nums text-muted-foreground xl:block" suppressHydrationWarning>
      {today}
    </p>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-border bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-7xl items-center gap-3 px-4 sm:px-6 lg:px-8">
          <Link
            href="/"
            className="flex shrink-0 items-center gap-2.5 rounded-lg text-sm font-semibold tracking-tight text-foreground"
          >
            <span
              aria-hidden="true"
              className="gradient-primary flex size-7 items-center justify-center rounded-lg font-mono text-xs font-bold text-black shadow-md shadow-emerald-500/20"
            >
              PE
            </span>
            <span>PropEdge</span>
            <span className="hidden rounded-full border border-success/30 bg-success/10 px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wide text-success sm:inline-block">
              v2.0
            </span>
          </Link>
          <div className="h-5 w-px shrink-0 bg-border" aria-hidden="true" />
          <NavLinks />
          <div className="ml-auto flex shrink-0 items-center gap-2.5">
            <Dateline />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        {children}
      </main>

      <footer className="mt-12 border-t border-border bg-background/60">
        <div className="mx-auto w-full max-w-7xl px-4 py-5 sm:px-6 lg:px-8">
          <DisclaimerBanner />
        </div>
      </footer>
    </div>
  );
}
