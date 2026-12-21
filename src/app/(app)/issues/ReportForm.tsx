import { randomUUID } from "node:crypto";
import { ActionForm, Field } from "@/components/ActionForm";
import { ISSUE_KINDS, KIND_LABELS, SEVERITIES } from "@/server/services/issues";
import { reportIssueAction } from "./actions";

export interface StockChoice { value: string; label: string }

/** "Report a problem" for one equipment type. Choices: "asset:<id>" or "pool:<home>|<current>". */
export function ReportForm({ productId, choices, isBulk, allowsDecimal, unit }: { productId: string; choices: StockChoice[]; isBulk: boolean; allowsDecimal: boolean; unit: string }) {
  if (!choices.length) return <p className="text-sm text-muted">Nothing in the store to report against.</p>;
  return (
    <ActionForm action={reportIssueAction} submitLabel="Report problem" className="grid gap-3">
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="idem" value={randomUUID()} />
      <Field label={isBulk ? "Which stock" : "Which item"} name="stock">
        <select id="stock" name="stock" required className="input">{choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>
      </Field>
      {isBulk && <Field label={`How many (${unit})`} name="quantity"><input id="quantity" name="quantity" type="number" min="0" step={allowsDecimal ? "any" : "1"} defaultValue={1} required className="input" /></Field>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Problem" name="kind">
          <select id="kind" name="kind" className="input">{ISSUE_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}</select>
        </Field>
        <Field label="Severity" name="severity">
          <select id="severity" name="severity" defaultValue="medium" className="input">{SEVERITIES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select>
        </Field>
      </div>
      <Field label="What's wrong" name="description"><textarea id="description" name="description" required rows={2} className="input" /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="takeOutOfService" defaultChecked /> Take it out of service until it&apos;s sorted (always for unsafe or missing)</label>
    </ActionForm>
  );
}
