"use client";

import { dailyWindowLabel, isWithinDailyWindow } from "@lepalme/domain";
import { useNow } from "@/lib/catalog";
import { useOrderPrefs } from "@/lib/stores/order-prefs";
import { useStorefront } from "./product-sheet/context";
import { useRestaurant } from "./restaurant-context";

/**
 * Categories served only at some hours (e.g. dinner only): whether a category can be ordered at
 * the time the order is for — the scheduled slot when one is chosen, otherwise now — and its label
 * ("dalle 18:30 alle 23:00"). The server checks the same rule at checkout.
 */
export function useCategoryHours(categoryId: string | null | undefined): {
  label: string | null;
  /** "18:30–23:00" for badges. */
  short: string | null;
  open: boolean;
} {
  const { catalog } = useStorefront();
  const { timezone } = useRestaurant();
  const now = useNow();
  const slot = useOrderPrefs((s) => (s.schedule.mode === "scheduled" ? s.schedule.slotStart : null));
  const category = catalog.categories.find((c) => c.id === categoryId);
  const from = category?.availableFrom ?? null;
  const until = category?.availableUntil ?? null;
  const label = dailyWindowLabel(from, until);
  // Before hydration the clock reads 0: treat as open to avoid a false "closed" flash.
  const at = slot ? new Date(slot) : now;
  const open = !label || now.getTime() === 0 ? true : isWithinDailyWindow(from, until, at, timezone);
  return { label, short: label ? `${from}–${until}` : null, open };
}
