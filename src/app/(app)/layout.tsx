import Link from "next/link";
import { MobileTabs, NavLinks, type NavItem } from "@/components/Nav";
import { pageUser } from "@/server/auth/page";
import { logoutAction } from "@/server/auth/actions";
import { sql } from "@/server/db";
import { ROLE_LABELS } from "@/server/permissions";

const NAV: NavItem[] = [
  { href: "/", label: "Dashboard", icon: "⌂" },
  { href: "/events", label: "Events", icon: "▦" },
  { href: "/inventory", label: "Inventory", icon: "▤" },
  { href: "/kits", label: "Kits & Templates", icon: "◫" },
  { href: "/operations", label: "Operations", icon: "⇄" },
  { href: "/scan", label: "Scan", icon: "▣" },
  { href: "/transfers", label: "Transfers", icon: "⇆" },
  { href: "/stocktakes", label: "Stocktakes", icon: "☑" },
  { href: "/locations", label: "Locations", icon: "⌖" },
  { href: "/issues", label: "Issues & Maintenance", icon: "⚠" },
  { href: "/reports", label: "Reports", icon: "≡" },
  { href: "/data", label: "Import & export", icon: "⇅" },
  { href: "/settings", label: "Settings", icon: "⚙" },
  { href: "/help", label: "Help", icon: "?" },
];

const TABS: NavItem[] = [
  { href: "/", label: "Home", icon: "⌂" },
  { href: "/events", label: "Events", icon: "▦" },
  { href: "/inventory", label: "Inventory", icon: "▤" },
  { href: "/scan", label: "Scan", icon: "▣" },
];

export default async function AppLayout({ children }: LayoutProps<"/">) {
  // The layout also wraps /account, so it must not bounce users with a temporary password.
  const user = await pageUser(undefined, { allowTemporaryPassword: true });
  const [org] = await sql<{ app_name: string; name: string; is_demo: boolean; logo_url: string | null }[]>`
    SELECT app_name, name, is_demo, logo_url FROM organisations WHERE id = ${user.organisationId}`;
  const roles = [...new Set(user.grants.map((g) => ROLE_LABELS[g.role]))].join(", ");
  return (
    <div className="app-shell min-h-screen md:grid md:grid-cols-[15rem_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:p-2 focus:bg-white">Skip to content</a>
      <aside className="no-print hidden md:flex flex-col bg-[#1b2a3a] text-white px-3 py-4 sticky top-0 h-screen">
        <Link href="/" className="px-3 mb-4 block">
          {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL logo */}
          {org.logo_url && <img src={org.logo_url} alt="" className="h-10 w-auto mb-2" />}
          <div className="font-semibold">{org.app_name}</div>
          <div className="text-xs text-white/60">{org.name}</div>
        </Link>
        <nav aria-label="Main" className="flex-1 overflow-y-auto">
          <NavLinks items={NAV} />
        </nav>
        <div className="border-t border-white/15 pt-3 px-3 text-xs text-white/70">
          <Link href="/account" className="font-medium text-white hover:underline">{user.displayName}</Link>
          <div>{roles}</div>
          <form action={logoutAction} className="mt-2">
            <button className="underline">Sign out</button>
          </form>
        </div>
      </aside>
      <div className="min-w-0 pb-20 md:pb-0">
        <header className="no-print flex items-center gap-3 border-b border-line bg-white px-4 py-2.5 sticky top-0 z-10">
          <span className="md:hidden font-semibold">{org.app_name}</span>
          <form action="/search" className="flex-1 max-w-xl ml-auto md:ml-0" role="search">
            <label htmlFor="q" className="sr-only">Search equipment, assets, locations and events</label>
            <input id="q" name="q" type="search" placeholder="Search equipment, asset tags, locations, events…" className="input" />
          </form>
          <form action={logoutAction} className="md:hidden">
            <button className="text-sm underline">Sign out</button>
          </form>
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
