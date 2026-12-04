import { firstNameOf } from "@lepalme/domain";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthHeading } from "@/components/auth/auth-heading";
import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { getViewer } from "@/server/auth/session";

export const metadata: Metadata = {
  title: "Cambia password",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

async function Content() {
  const viewer = await getViewer({ fresh: true });
  if (!viewer) redirect("/login?next=%2Fcambia-password");
  const forced = viewer.mustChangePassword;
  return (
    <>
      <AuthHeading
        title={forced ? "Scegli la tua password" : "Cambia password"}
        description={
          forced
            ? `Ciao ${firstNameOf(viewer.name)}, hai fatto l'accesso con una password temporanea. Scegline una tua per usare il gestionale: quella temporanea smetterà di funzionare.`
            : "Gli altri dispositivi collegati al tuo account verranno scollegati."
        }
      />
      <ChangePasswordForm forced={forced} email={viewer.email} />
    </>
  );
}

export default function ChangePasswordPage() {
  return (
    <Suspense fallback={<div className="h-72 skeleton rounded-2xl" aria-hidden />}>
      <Content />
    </Suspense>
  );
}
