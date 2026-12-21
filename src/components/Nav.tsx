"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
  icon: string;
  soon?: boolean;
}

export function NavLinks({ items }: { items: NavItem[] }) {
  const path = usePathname();
  return (
    <ul className="space-y-0.5">
      {items.map((i) => {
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
              {i.soon && <span className="text-[0.65rem] uppercase tracking-wide text-white/50">soon</span>}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function MobileTabs({ items }: { items: NavItem[] }) {
  const path = usePathname();
  return (
    <nav aria-label="Quick" className="no-print md:hidden fixed bottom-0 inset-x-0 bg-white border-t border-line grid grid-cols-4 z-20">
      {items.map((i) => {
        const active = i.href === "/" ? path === "/" : path.startsWith(i.href);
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
