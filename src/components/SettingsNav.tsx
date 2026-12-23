"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./Icon";
import { currentSection, type SettingsSection } from "./settings-items";

/** Side menu for Settings on a computer. On a phone the Settings page itself is the menu. */
export function SettingsNav({ sections }: { sections: SettingsSection[] }) {
  const current = currentSection(usePathname());
  return (
    <nav aria-label="Settings" className="no-print hidden lg:block">
      <p aria-hidden="true" className="mb-3 px-3 text-2xl font-medium">Settings</p>
      <ul className="space-y-1">
        {sections.map((s) => (
          <li key={s.href}>
            <Link href={s.href} aria-current={s.href === current ? "page" : undefined}
              className={`flex min-h-12 items-center gap-3 rounded-[10px] px-3 ${s.href === current ? "bg-brand-pale font-medium text-brand-dark" : "hover:bg-panel"}`}>
              <Icon name={s.icon} className="h-5 w-5 text-brand-dark" />
              {s.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
