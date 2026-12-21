import { ActionForm, Field } from "@/components/ActionForm";
import { loginAction } from "@/server/auth/actions";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" ? sp.next : "/";
  return (
    <main className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-panel border border-line rounded-lg p-6">
        <h1 className="text-lg font-semibold mb-1">Kit &amp; Events</h1>
        <p className="text-sm text-muted mb-5">Sign in to continue</p>
        <ActionForm action={loginAction} submitLabel="Sign in" pendingLabel="Signing in…" className="space-y-3">
          <input type="hidden" name="next" value={next} />
          <Field label="Email" name="email">
            <input id="email" name="email" type="email" autoComplete="username" required className="input" />
          </Field>
          <Field label="Password" name="password">
            <input id="password" name="password" type="password" autoComplete="current-password" required className="input" />
          </Field>
        </ActionForm>
      </div>
    </main>
  );
}
