import { pageUser } from "@/server/auth/page";
import { SectionHeader } from "../SectionHeader";
import { OrganisationForm } from "./OrganisationForm";

export const metadata = { title: "Organisation" };

export default async function OrganisationPage() {
  const user = await pageUser("settings.manage");
  return (
    <>
      <SectionHeader title="Organisation" />
      <OrganisationForm user={user} />
    </>
  );
}
