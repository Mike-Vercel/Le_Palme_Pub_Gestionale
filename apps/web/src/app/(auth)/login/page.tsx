import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthHeading } from "@/components/auth/auth-heading";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = {
  title: "Accedi",
  robots: { index: false, follow: false },
};

export default function LoginPage() {
  return (
    <>
      <AuthHeading title="Accedi al gestionale" description="Usa l'account che ti ha dato Le Palme Pub." />
      <Suspense fallback={<div className="h-80 skeleton rounded-2xl" aria-hidden />}>
        <LoginForm />
      </Suspense>
    </>
  );
}
