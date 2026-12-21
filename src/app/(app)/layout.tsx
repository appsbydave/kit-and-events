import Link from "next/link";
import { Icon } from "@/components/Icon";
import { Dock, MobileTabs } from "@/components/Nav";
import { TABS, visibleGroups } from "@/components/nav-items";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { sql } from "@/server/db";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  // The layout also wraps /account, so it must not bounce users with a temporary password.
  const user = await pageUser(undefined, { allowTemporaryPassword: true });
  const [org] = await sql<{ app_name: string; is_demo: boolean; logo_url: string | null }[]>`
    SELECT app_name, is_demo, logo_url FROM organisations WHERE id = ${user.organisationId}`;
  const dock = visibleGroups((p) => can(user, p)).flatMap((g) => g.items).filter((i) => i.dock);
  return (
    <div className="app-shell min-h-screen md:grid md:grid-cols-[6.5rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-30 focus:p-2 focus:bg-white">Skip to content</a>
      <aside className="no-print hidden md:flex flex-col bg-brand-dark text-white sticky top-0 h-screen">
        <Dock items={dock} />
      </aside>
      <div className="min-w-0 pb-20 md:pb-0">
        <header className="no-print sticky top-0 z-10 flex min-h-16 items-center gap-2 bg-brand-dark px-3 text-white md:gap-4 md:border-b md:border-line md:bg-white md:px-6 md:text-ink">
          <Link href="/" className="hidden min-w-0 flex-1 items-center gap-2.5 font-medium md:flex">
            {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL logo */}
            {org.logo_url && <img src={org.logo_url} alt="" className="h-9 w-auto" />}
            <span className="truncate">{org.app_name}</span>
          </Link>
          <form action="/search" className="relative min-w-0 flex-1 md:max-w-md md:flex-[2]" role="search">
            <label htmlFor="q" className="sr-only">Search equipment, assets, locations and events</label>
            <Icon name="search" className="pointer-events-none absolute left-3.5 top-3 h-5 w-5 text-muted" />
            <input id="q" name="q" type="search" placeholder="Find kit, a place or an event" className="input !rounded-full !pl-11 text-ink" />
          </form>
          <div className="flex items-center justify-end md:flex-1">
            {can(user, "users.manage") && (
              <Link href="/settings" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-[10px] hover:bg-white/10 md:px-3 md:hover:bg-canvas">
                <Icon name="cog" />
                <span className="sr-only md:not-sr-only">Settings</span>
              </Link>
            )}
            <Link href="/account" className="hidden min-h-11 max-w-48 items-center gap-2 rounded-[10px] px-3 hover:bg-canvas md:inline-flex">
              <Icon name="user" />
              <span className="truncate">{user.displayName}</span>
            </Link>
          </div>
        </header>
        {org.is_demo && (
          <div className="no-print bg-warn-bg text-warn text-sm px-4 py-1.5 border-b border-line">
            Demonstration organisation: the data here is invented sample data.
          </div>
        )}
        <main id="main" className="p-4 md:p-6 max-w-[90rem]">{children}</main>
      </div>
      <MobileTabs items={TABS} />
    </div>
  );
}
