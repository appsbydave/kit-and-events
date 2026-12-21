import Link from "next/link";
import { visibleGroups } from "@/components/nav-items";
import { PageHeader } from "@/components/ui";
import { logoutAction } from "@/server/auth/actions";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";

export const metadata = { title: "Menu" };

/** Every screen in one list, for phones, where the bottom bar only has room for five. */
export default async function MenuPage() {
  // Sign out lives here on phones, so it must stay reachable with a temporary password.
  const user = await pageUser(undefined, { allowTemporaryPassword: true });
  const groups = visibleGroups((p) => can(user, p));
  return (
    <>
      <PageHeader title="Menu" />
      <div className="grid gap-5 max-w-2xl">
        {groups.map((g) => (
          <section key={g.title}>
            <h2 className="text-sm font-semibold text-muted mb-1.5">{g.title}</h2>
            <ul className="bg-panel border border-line rounded-lg divide-y divide-line">
              {g.items.map((i) => (
                <li key={i.href}>
                  <Link href={i.href} className="flex items-center gap-3 px-4 py-2.5 min-h-14 hover:bg-canvas">
                    <span aria-hidden="true" className="w-6 text-center text-xl text-brand">{i.icon}</span>
                    <span className="flex-1">
                      <span className="block font-medium">{i.label}</span>
                      <span className="block text-sm text-muted">{i.about}</span>
                    </span>
                    <span aria-hidden="true" className="text-muted">›</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
        <section>
          <h2 className="text-sm font-semibold text-muted mb-1.5">Signed in as {user.displayName}</h2>
          <div className="flex flex-wrap gap-2">
            <Link href="/account" className="btn btn-secondary">My account</Link>
            <form action={logoutAction}><button className="btn btn-secondary">Sign out</button></form>
          </div>
        </section>
      </div>
    </>
  );
}
