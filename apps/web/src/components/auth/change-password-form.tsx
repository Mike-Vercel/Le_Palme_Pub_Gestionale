"use client";

import { passwordChangeInput } from "@lepalme/validation";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/feedback";
import { Field } from "@/components/ui/input";
import { ApiError, api } from "@/lib/api";
import { safeNext } from "@/lib/auth-routing";
import { PasswordInput } from "./password-input";
import { SwitchAccountButton } from "./switch-account-button";

type Fields = "currentPassword" | "newPassword" | "repeat";

/** First sign-in with a temporary password (forced), or a voluntary change from the back office. */
export function ChangePasswordForm({ forced, email }: { forced: boolean; email: string }) {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [errors, setErrors] = useState<Partial<Record<Fields, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        setFailure(null);
        const parsed = passwordChangeInput.safeParse({ currentPassword: current, newPassword: password });
        const found: Partial<Record<Fields, string>> = {};
        if (!parsed.success)
          for (const issue of parsed.error.issues) found[issue.path[0] as Fields] ??= issue.message;
        if (!found.newPassword && password !== repeat) found.repeat = "Le due password non coincidono.";
        setErrors(found);
        if (Object.keys(found).length || !parsed.success) return;
        setBusy(true);
        try {
          await api.me.changePassword(parsed.data);
          // A full load: the back office (and its cached pages) starts again with the account's
          // new state, instead of racing the client router's refresh.
          window.location.replace(next ?? "/admin");
        } catch (error) {
          setBusy(false);
          if (error instanceof ApiError && error.fieldErrors?.currentPassword)
            setErrors({ currentPassword: error.fieldErrors.currentPassword[0] });
          else
            setFailure(error instanceof ApiError ? error.message : "Non è stato possibile salvare. Riprova.");
        }
      }}
    >
      {/* Lets the browser's password manager save the new password for the right account. */}
      <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
      <Field label={forced ? "Password temporanea" : "Password attuale"} error={errors.currentPassword}>
        {(p) => (
          <PasswordInput
            {...p}
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        )}
      </Field>
      <Field label="Nuova password" error={errors.newPassword} hint="Almeno 10 caratteri.">
        {(p) => (
          <PasswordInput
            {...p}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
      </Field>
      <Field label="Ripeti la nuova password" error={errors.repeat}>
        {(p) => (
          <PasswordInput
            {...p}
            autoComplete="new-password"
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
          />
        )}
      </Field>
      {failure ? <InlineAlert tone="danger" title={failure} /> : null}
      <Button type="submit" size="xl" block className="h-14" loading={busy}>
        Salva la nuova password
      </Button>
      {forced ? (
        <SwitchAccountButton />
      ) : (
        <Button type="button" variant="ghost" block onClick={() => router.back()}>
          Annulla
        </Button>
      )}
    </form>
  );
}
