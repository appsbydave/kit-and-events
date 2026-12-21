"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { activeTab, type NavGroup, type NavItem } from "./nav-items";

export function NavLinks({ groups }: { groups: NavGroup[] }) {
  const path = usePathname();
  return groups.map((g) => (
    <div key={g.title} className="mb-4">
      <h2 className="px-3 mb-1 text-xs font-semibold text-white/65">{g.title}</h2>
      <ul className="space-y-0.5">
        {g.items.map((i) => {
          const active = i.href === "/" ? path === "/" : path.startsWith(i.href);
          return (
            <li key={i.href}>
              <Link
                href={i.href}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm ${
                  active ? "bg-white/15 text-white font-semibold" : "text-white/80 hover:bg-white/10 hover:text-white"
                }`}
              >
                <span aria-hidden="true" className="w-4 text-center">{i.icon}</span>
                <span className="flex-1">{i.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  ));
}

export function MobileTabs({ items }: { items: NavItem[] }) {
  const current = activeTab(usePathname());
  return (
    <nav aria-label="Quick" className="no-print md:hidden fixed bottom-0 inset-x-0 bg-white border-t border-line grid grid-cols-5 z-20">
      {items.map((i) => {
        const active = i.href === current;
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined}
            className={`flex flex-col items-center justify-center py-2 min-h-14 text-xs ${active ? "text-brand font-semibold" : "text-muted"}`}>
            <span aria-hidden="true" className="text-lg leading-none">{i.icon}</span>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
