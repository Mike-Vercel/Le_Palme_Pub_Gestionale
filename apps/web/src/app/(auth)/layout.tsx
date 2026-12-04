import { Logo } from "@/components/brand/logo";

/** Staff sign-in and password reset: a dark brand panel (desktop) beside the form. */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-2">
      <aside
        data-theme="dark"
        className="relative hidden flex-col justify-between overflow-hidden bg-ink-950 p-12 text-white lg:flex xl:p-16"
      >
        <div
          className="pointer-events-none absolute inset-0 opacity-60"
          style={{ background: "radial-gradient(60% 50% at 60% 55%, rgba(16,122,80,.35), transparent 70%)" }}
          aria-hidden
        />
        <Logo withTagline className="relative z-10 h-28 text-white" />
        <p className="text-title-lg relative z-10 max-w-sm font-bold text-balance">
          Gestionale delle comande. <span className="text-emerald-300">Sala, bancone e pizzeria.</span>
        </p>
      </aside>

      <div className="flex min-h-dvh flex-col bg-canvas">
        <header className="flex items-center justify-center px-4 pt-[calc(var(--safe-top)+28px)] pb-2 lg:hidden">
          <Logo withTagline className="h-24 text-fg" />
        </header>
        <main
          id="contenuto"
          className="flex flex-1 justify-center px-5 pt-6 pb-[calc(var(--safe-bottom)+32px)] lg:items-center lg:pt-0"
        >
          <div className="w-full max-w-[420px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
