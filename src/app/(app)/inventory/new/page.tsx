import { ActionForm } from "@/components/ActionForm";
import { ProductFields } from "@/components/ProductFields";
import { PageHeader, Panel } from "@/components/ui";
import { pageUser } from "@/server/auth/page";
import { can } from "@/server/auth/session";
import { listCategories } from "@/server/services/catalogue";
import { createProductAction } from "../actions";

export const metadata = { title: "New equipment" };

export default async function NewProduct() {
  const user = await pageUser("catalogue.manage");
  const cats = await listCategories(user);
  return (
    <>
      <PageHeader title="New equipment" subtitle="Create the catalogue record, then add stock or individual assets." />
      <Panel>
        <ActionForm action={createProductAction} submitLabel="Create equipment">
          <ProductFields categories={cats} showFinancial={can(user, "catalogue.view_financial")} />
        </ActionForm>
      </Panel>
    </>
  );
}
