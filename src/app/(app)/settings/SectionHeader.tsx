import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/Icon";
import { PageHeader } from "@/components/ui";

/** Page heading with a way back up, for phones where there is no side menu. */
export function SectionHeader({ back = { href: "/settings", label: "Settings" }, backAlways = false, ...header }: {
  title: string; subtitle?: ReactNode; actions?: ReactNode;
  back?: { href: string; label: string };
  /** Also show the way back on a computer: for pages the side menu doesn't list. */
  backAlways?: boolean;
}) {
  return (
    <>
      <Link href={back.href} className={`-ml-1 inline-flex min-h-11 items-center gap-1 text-sm underline ${backAlways ? "" : "lg:hidden"}`}>
        <Icon name="chevron" className="h-4 w-4 rotate-180" />{back.label}
      </Link>
      <PageHeader {...header} />
    </>
  );
}
