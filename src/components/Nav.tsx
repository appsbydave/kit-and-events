"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./Icon";
import { activeTab, isCurrent, type NavItem } from "./nav-items";

/** The dock: main places down the left on a computer, with everything else behind "Show all". */
export function Dock({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const link = (i: NavItem, active: boolean) => (
    <Link href={i.href} aria-current={active ? "page" : undefined}
      className={`relative flex flex-col items-center gap-1 rounded-xl px-1 py-2.5 text-center text-[0.8rem] leading-tight text-white ${active ? "bg-brand" : "hover:bg-white/10"}`}>
      {active && <span aria-hidden="true" className="absolute -left-2 top-1/2 -mt-2.5 h-5 w-1 rounded-r bg-marker" />}
      <Icon name={i.icon} />
      {i.short ?? i.label}
    </Link>
  );
  return (
    <nav aria-label="Main" className="flex flex-1 flex-col justify-between gap-1 overflow-y-auto px-2 py-3">
      <ul className="space-y-1">{items.map((i) => <li key={i.href}>{link(i, isCurrent(i.href, path))}</li>)}</ul>
      {link({ href: "/menu", label: "Show all", icon: "grid" }, !items.some((i) => isCurrent(i.href, path)))}
    </nav>
  );
}

export function MobileTabs({ items }: { items: NavItem[] }) {
  const current = activeTab(usePathname());
  return (
    <nav aria-label="Quick" className="no-print md:hidden fixed bottom-0 inset-x-0 border-t border-line bg-white grid grid-cols-5 z-20">
      {items.map((i) => {
        const active = i.href === current;
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined}
            className={`relative flex flex-col items-center justify-center gap-1 min-h-16 text-xs ${active ? "font-medium text-brand-dark" : "text-muted"}`}>
            {active && <span aria-hidden="true" className="absolute top-0 h-[3px] w-7 rounded-b bg-marker" />}
            <Icon name={i.icon} />
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
