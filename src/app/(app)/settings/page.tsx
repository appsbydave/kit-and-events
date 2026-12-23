import { ListRow, PageHeader } from "@/components/ui";
import { SETTINGS_SECTIONS } from "@/components/settings-items";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { OrganisationForm } from "./organisation/OrganisationForm";

export const metadata = { title: "Settings" };

/** On a phone this is the list of sections. A computer has them in the side menu, so it goes straight to the first one. */
export default async function SettingsPage() {
  const user = await pageUser("users.manage");
  return (
    <>
      <div className="lg:hidden">
        <PageHeader title="Settings" />
        <ul className="list-card">
          {SETTINGS_SECTIONS.filter((s) => !s.perm || can(user, s.perm)).map((s) => <ListRow key={s.href} href={s.href} icon={s.icon} title={s.label} detail={s.detail} />)}
        </ul>
      </div>
      {can(user, "settings.manage") && (
        <div className="hidden lg:block">
          <PageHeader title="Organisation" />
          <OrganisationForm user={user} />
        </div>
      )}
    </>
  );
}
