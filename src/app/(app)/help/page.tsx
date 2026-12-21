import Link from "next/link";
import type { ReactNode } from "react";
import { PrintButton } from "@/components/PrintButton";
import { PageHeader, Panel } from "@/components/ui";
import { GUIDES, type Guide } from "@/content/guides";
import { pageUser } from "@/server/auth/page";

export const metadata = { title: "Help" };

/** **bold** inside a line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/).map((part, i) => (part.startsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : part));
}

/** Render the small Markdown subset used in src/content/guides.ts. */
function GuideBody({ body }: { body: string }) {
  const blocks = body.trim().split(/\n\s*\n/);
  return (
    <div className="grid gap-3 text-sm leading-relaxed">
      {blocks.map((b, i) => {
        const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
        if (lines[0].startsWith("## ")) {
          return <h3 key={i} className="font-semibold text-base mt-2">{lines[0].slice(3)}</h3>;
        }
        if (lines.every((l) => /^\d+\. /.test(l))) {
          return <ol key={i} className="list-decimal pl-6 grid gap-1">{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\d+\. /, ""))}</li>)}</ol>;
        }
        if (lines.every((l) => l.startsWith("- "))) {
          return <ul key={i} className="list-disc pl-6 grid gap-1">{lines.map((l, j) => <li key={j}>{inline(l.slice(2))}</li>)}</ul>;
        }
        return <p key={i}>{inline(lines.join(" "))}</p>;
      })}
    </div>
  );
}

/** Headings and their lists are separate blocks; keep a heading with what follows it. */
function sections(g: Guide) {
  return g.body.replace(/^(## .*)\n(?!\n)/gm, "$1\n\n");
}

export default async function HelpPage({ searchParams }: PageProps<"/help">) {
  const user = await pageUser();
  const sp = await searchParams;
  const roles = new Set(user.grants.map((g) => g.role));
  const mine = roles.has("admin") ? "admin" : roles.has("event_manager") ? "event-manager" : "volunteer";
  const wanted = typeof sp.guide === "string" ? sp.guide : mine;
  const guide = GUIDES.find((g) => g.slug === wanted) ?? GUIDES[0];
  return (
    <>
      <div className="no-print">
        <PageHeader title="Help" subtitle="Quick-start guides. Pick the one for what you do." actions={<PrintButton label="Print this guide" />} />
        <nav aria-label="Guides" className="flex flex-wrap gap-2 mb-4">
          {GUIDES.map((g) => (
            <Link key={g.slug} href={`/help?guide=${g.slug}`} aria-current={g.slug === guide.slug ? "page" : undefined}
              className={`btn ${g.slug === guide.slug ? "btn-primary" : "btn-secondary"}`}>{g.title}</Link>
          ))}
        </nav>
      </div>
      <Panel title={guide.title}>
        <p className="text-sm text-muted mb-3">{guide.audience}</p>
        <GuideBody body={sections(guide)} />
      </Panel>
    </>
  );
}
