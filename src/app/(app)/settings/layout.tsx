import { SettingsNav } from "@/components/SettingsNav";
import { SETTINGS_SECTIONS } from "@/components/settings-items";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";

export default async function SettingsLayout({ children }: LayoutProps<"/settings">) {
  const user = await pageUser("users.manage");
  return (
    <div className="grid gap-8 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <SettingsNav sections={SETTINGS_SECTIONS.filter((s) => !s.perm || can(user, s.perm))} />
      <div className="min-w-0 max-w-4xl">{children}</div>
    </div>
  );
}
