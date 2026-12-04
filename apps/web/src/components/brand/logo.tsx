import type { CSSProperties } from "react";
import { cn } from "@/lib/cn";

/*
 * The Le Palme Pub logo, painted in the text colour: black on the light pages, white in the dark
 * menus. The PNGs in public/brand are masks made from the restaurant's logo by
 * scripts/generate-brand-assets.mjs (which prints the aspect ratios used here).
 */

export const BRAND_NAME = "Le Palme Pub";

function mask(src: string, aspectRatio: string, position = "left center"): CSSProperties {
  const image = `url(${src})`;
  return {
    aspectRatio,
    maskImage: image,
    WebkitMaskImage: image,
    maskSize: "contain",
    WebkitMaskSize: "contain",
    maskRepeat: "no-repeat",
    WebkitMaskRepeat: "no-repeat",
    maskPosition: position,
    WebkitMaskPosition: position,
  };
}

/** Painted with the text colour; in forced-colors mode, with the system text colour. */
const PAINT = "shrink-0 bg-current forced-color-adjust-none forced-colors:bg-[CanvasText]";

/** The logo: palms and "Le Palme pub"; `withTagline` adds the "GESTIONALE" line under it. */
export function Logo({
  className,
  withTagline = false,
  title = BRAND_NAME,
}: {
  className?: string;
  withTagline?: boolean;
  title?: string;
}) {
  return (
    <span
      role="img"
      aria-label={title}
      className={cn("inline-block h-12 max-w-full", PAINT, className)}
      style={
        withTagline ? mask("/brand/logo.png", "1113 / 530") : mask("/brand/logo-wordmark.png", "1113 / 432")
      }
    />
  );
}

/** The two palms alone (collapsed sidebar, loading screen). */
export function Mascot({ className }: { className?: string; priority?: boolean }) {
  return (
    <span aria-hidden className={cn("block h-10", PAINT, className)} style={mask("/brand/logo-palms.png", "335 / 351", "center")} />
  );
}
