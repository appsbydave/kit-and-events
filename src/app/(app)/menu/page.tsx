import Link from "next/link";
import { Icon } from "@/components/Icon";
import { visibleGroups } from "@/components/nav-items";
import { logoutAction } from "@/server/auth/actions";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";

export const metadata = { title: "Menu" };

/** Every screen as a grid of large icons: the Menu tab on phones, "Show all" on a computer. */
export default async function MenuPage() {
  // Sign out lives here on phones, so it must stay reachable with a temporary password.
  const user = await pageUser(undefined, { allowTemporaryPassword: true });
  const groups = visibleGroups((p) => can(user, p));
  return (
    <div className="-m-4 min-h-[calc(100dvh-8rem)] bg-white p-4 md:m-0 md:min-h-0 md:max-w-3xl md:rounded-2xl md:border md:border-line md:p-8">
      <h1 className="mb-5 text-2xl font-medium">Menu</h1>
      <div className="grid gap-6">
        {groups.map((g) => (
          <section key={g.title}>
            <h2 className="mb-3 font-medium">{g.title}</h2>
            <ul className="grid grid-cols-3 gap-x-2 gap-y-4 min-[380px]:grid-cols-4 md:grid-cols-6">
              {g.items.map((i) => (
                <li key={i.href}>
                  <Link href={i.href} className="group flex flex-col items-center gap-2 text-center text-sm leading-tight">
                    <span className={`flex h-15 w-15 items-center justify-center rounded-2xl text-brand-dark group-hover:ring-2 group-hover:ring-brand ${i.href === "/settings" ? "bg-highlight" : "bg-brand-pale"}`}>
                      <Icon name={i.icon} className="h-7 w-7" />
                    </span>
                    {i.short ?? i.label}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line px-4 py-3">
          <Icon name="user" />
          <Link href="/account" className="flex-1 font-medium hover:underline">
            {user.displayName}
            <span className="block text-sm font-normal text-muted">My account</span>
          </Link>
          <form action={logoutAction}><button className="btn btn-secondary">Sign out</button></form>
        </div>
      </div>
    </div>
  );
}
