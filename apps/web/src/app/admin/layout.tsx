import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { AdminShell } from "@/components/admin/shell";
import { Mascot } from "@/components/brand/logo";
import { requireStaffPage } from "@/server/auth/session";

export const metadata: Metadata = {
  title: { default: "Gestionale", template: "%s · Gestionale Le Palme" },
  robots: { index: false, follow: false },
  manifest: "/admin.webmanifest",
  appleWebApp: { capable: true, title: "Le Palme Gestionale", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { themeColor: "#0e0d0c" };

async function StaffGate({ children }: { children: React.ReactNode }) {
  const viewer = await requireStaffPage("/admin");
  return (
    <AdminShell viewer={{ userId: viewer.userId, name: viewer.name, email: viewer.email, role: viewer.role }}>
      {children}
    </AdminShell>
  );
}

/** Staff area: every page below is reachable only by STAFF, ADMIN, SUPER_ADMIN and DEVELOPER accounts. */
export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <Suspense
      fallback={
        <div
          className="grid min-h-dvh place-items-center bg-canvas"
          aria-busy="true"
          aria-label="Caricamento del gestionale"
        >
          <Mascot priority className="h-20 animate-pulse" />
        </div>
      }
    >
      <StaffGate>{children}</StaffGate>
    </Suspense>
  );
}
