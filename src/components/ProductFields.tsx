import { Field } from "@/components/ActionForm";

export interface ProductValue {
  name?: string; code?: string; tracking_type?: string; category_id?: string | null; unit?: string; allows_decimal?: boolean;
  barcode?: string | null; description?: string | null; manufacturer?: string | null; model?: string | null;
  specifications?: string | null; handling_instructions?: string | null; min_stock?: number | null;
  replacement_value?: number | null; maintenance_interval_days?: number | null; tags?: string[]; notes?: string | null;
}

export function ProductFields({ categories, v = {}, showFinancial }: { categories: { id: string; label: string }[]; v?: ProductValue; showFinancial: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Equipment name" name="name"><input id="name" name="name" required className="input" defaultValue={v.name} /></Field>
      <Field label="Inventory code" name="code" hint="Unique, human-readable, e.g. AUD-SPK-01"><input id="code" name="code" required className="input" defaultValue={v.code} /></Field>
      <Field label="Tracking" name="trackingType" hint="Individual = each item has its own asset tag. Quantity = interchangeable. Consumable = used up.">
        <select id="trackingType" name="trackingType" className="input" defaultValue={v.tracking_type ?? "bulk"}>
          <option value="serialised">Individually tracked</option>
          <option value="bulk">Quantity-based</option>
          <option value="consumable">Consumable</option>
        </select>
      </Field>
      <Field label="Category" name="categoryId">
        <select id="categoryId" name="categoryId" className="input" defaultValue={v.category_id ?? ""}>
          <option value="">— None —</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </Field>
      <Field label="Unit" name="unit" hint="each, m, box, pack…"><input id="unit" name="unit" className="input" defaultValue={v.unit ?? "each"} /></Field>
      <div className="field justify-end">
        <label className="inline-flex items-center gap-2 font-normal"><input type="checkbox" name="allowsDecimal" defaultChecked={v.allows_decimal} /> Allow part quantities (measured units only)</label>
      </div>
      <Field label="Barcode / QR value" name="barcode"><input id="barcode" name="barcode" className="input" defaultValue={v.barcode ?? ""} /></Field>
      <Field label="Tags" name="tags" hint="Comma separated"><input id="tags" name="tags" className="input" defaultValue={(v.tags ?? []).join(", ")} /></Field>
      <Field label="Manufacturer" name="manufacturer"><input id="manufacturer" name="manufacturer" className="input" defaultValue={v.manufacturer ?? ""} /></Field>
      <Field label="Model" name="model"><input id="model" name="model" className="input" defaultValue={v.model ?? ""} /></Field>
      <Field label="Minimum stock (consumables)" name="minStock"><input id="minStock" name="minStock" type="number" step="any" min="0" className="input" defaultValue={v.min_stock ?? ""} /></Field>
      <Field label="Maintenance interval (days)" name="maintenanceIntervalDays"><input id="maintenanceIntervalDays" name="maintenanceIntervalDays" type="number" min="1" className="input" defaultValue={v.maintenance_interval_days ?? ""} /></Field>
      {showFinancial && (
        <Field label="Replacement value (£)" name="replacementValue"><input id="replacementValue" name="replacementValue" type="number" step="0.01" min="0" className="input" defaultValue={v.replacement_value ?? ""} /></Field>
      )}
      <div className="sm:col-span-2 grid gap-3">
        <Field label="Description" name="description"><textarea id="description" name="description" rows={2} className="input" defaultValue={v.description ?? ""} /></Field>
        <Field label="Technical specifications" name="specifications"><textarea id="specifications" name="specifications" rows={2} className="input" defaultValue={v.specifications ?? ""} /></Field>
        <Field label="Handling instructions" name="handlingInstructions"><textarea id="handlingInstructions" name="handlingInstructions" rows={2} className="input" defaultValue={v.handling_instructions ?? ""} /></Field>
        <Field label="Notes" name="notes"><textarea id="notes" name="notes" rows={2} className="input" defaultValue={v.notes ?? ""} /></Field>
      </div>
    </div>
  );
}
