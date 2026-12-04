import { TreePalm } from "lucide-react";
import { cn } from "@/lib/cn";

/*
 * Provisional Le Palme Pub mark: a palm and the name set in the site font.
 * Replace with the real logo files once the restaurant supplies them.
 */

export const BRAND_NAME = "Le Palme Pub";
export const BRAND_TAGLINE = "Pub · Pizzeria";

/** Palm + wordmark (headers, login, sidebar). */
export function Logo({
  className,
  withTagline = false,
  title = BRAND_NAME,
}: {
  className?: string;
  withTagline?: boolean;
  title?: string;
  sealClassName?: string;
}) {
  return (
    <span
      role="img"
      aria-label={title}
      className={cn("inline-flex h-12 max-w-full items-center gap-2", className)}
    >
      <TreePalm aria-hidden className="h-[70%] w-auto shrink-0 text-emerald-600" strokeWidth={2.2} />
      <span aria-hidden className="flex min-w-0 flex-col justify-center leading-none">
        <span className="truncate font-display text-[1.15em] font-black tracking-tight uppercase">
          {BRAND_NAME}
        </span>
        {withTagline ? (
          <span className="mt-0.5 truncate text-[0.62em] font-semibold tracking-[.14em] uppercase opacity-60">
            {BRAND_TAGLINE}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/** The palm alone (compact sidebar, loading screens). */
export function Mascot({ className }: { className?: string; priority?: boolean }) {
  return (
    <TreePalm aria-hidden strokeWidth={2.2} className={cn("block h-10 w-auto text-emerald-600", className)} />
  );
}

/** Small mark (app icon, compact headers). */
export function Seal({ className }: { className?: string }) {
  return <TreePalm aria-hidden strokeWidth={2.4} className={cn("block h-6 w-auto", className)} />;
}
