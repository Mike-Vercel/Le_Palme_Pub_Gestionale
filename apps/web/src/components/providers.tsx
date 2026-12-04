"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { ApiError } from "@/lib/api";
import { reportNetworkFailure } from "@/lib/connectivity";
import { useTrackNavigation } from "@/lib/nav-history";
import { useServiceWorker } from "@/lib/service-worker";
import { Toaster } from "./ui/toaster";

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 10 * 60_000,
        refetchOnWindowFocus: true,
        retry: (count, error) => {
          if (error instanceof ApiError) {
            if (error.isNetwork) reportNetworkFailure();
            if (error.status >= 400 && error.status < 500) return false;
          }
          return count < 2;
        },
      },
      mutations: {
        retry: false,
        onError: (error) => {
          if (error instanceof ApiError && error.isNetwork) reportNetworkFailure();
        },
      },
    },
  });
}

function NavigationTracker() {
  useTrackNavigation();
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(makeQueryClient);
  // iOS Safari ignores user-scalable=no and touch-action for page zoom: cancel its pinch gestures.
  useEffect(() => {
    const block = (e: Event) => e.preventDefault();
    const events = ["gesturestart", "gesturechange", "gestureend"];
    for (const t of events) document.addEventListener(t, block, { passive: false });
    return () => {
      for (const t of events) document.removeEventListener(t, block);
    };
  }, []);
  useServiceWorker();
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        {children}
        <Toaster />
        {/* Reads the URL: inside Suspense so it never blocks prerendering of dynamic routes. */}
        <Suspense fallback={null}>
          <NavigationTracker />
        </Suspense>
      </MotionConfig>
    </QueryClientProvider>
  );
}
