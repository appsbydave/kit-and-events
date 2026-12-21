import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";

export const metadata = { title: "Kits & Templates" };

export default async function Page() {
  await pageUser();
  return (
    <>
      <PageHeader title="Kits & Templates" />
      <Panel>
        <p className="text-sm">Not built yet. Planned for Phase 2 (reusable kits, event templates, kit builder). Kits can already be applied to events through the service layer and tests.</p>
        <p className="text-sm text-muted mt-2">See DEVELOPMENT_CHECKLIST.md in the repository for current progress.</p>
      </Panel>
    </>
  );
}
