import { ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import { AuthHeading } from "@/components/auth/auth-heading";
import { SwitchAccountButton } from "@/components/auth/switch-account-button";

export const metadata: Metadata = {
  title: "Accesso non consentito",
  robots: { index: false, follow: false },
};

export default function AccessDeniedPage() {
  return (
    <>
      <span className="mb-6 grid size-16 place-items-center rounded-full bg-warning-soft text-warning">
        <ShieldAlert className="size-8" />
      </span>
      <AuthHeading
        title="Questo account non è del personale"
        description="Il gestionale è solo per lo staff di Le Palme Pub: accedi con l'account che ti ha dato il locale."
      />
      <div className="grid gap-3">
        <SwitchAccountButton />
      </div>
    </>
  );
}
