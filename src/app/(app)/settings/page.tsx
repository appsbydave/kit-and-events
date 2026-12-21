import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";

export const metadata = { title: "Settings" };

export default async function Page() {
  await pageUser();
  return (
    <>
      <PageHeader title="Settings" />
      <Panel>
        <p className="text-sm">Not built yet. Planned for Phase 4 (branding, users and roles UI). Users are currently created with `npm run user:create`.</p>
        <p className="text-sm text-muted mt-2">See DEVELOPMENT_CHECKLIST.md in the repository for current progress.</p>
      </Panel>
    </>
  );
}
