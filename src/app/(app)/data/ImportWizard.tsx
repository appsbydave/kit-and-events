"use client";

import { useState, useTransition } from "react";
import type { ImportKind, ImportMode, ImportResult, Preview } from "@/server/services/imports";
import { applyImportAction, previewImportAction } from "./actions";

interface Field { key: string; label: string; required: boolean; hint?: string }

const STATUS: Record<string, { label: string; cls: string }> = {
  create: { label: "New", cls: "text-ok" }, update: { label: "Update", cls: "text-info" },
  skip: { label: "Skip", cls: "text-muted" }, error: { label: "Error", cls: "text-bad font-semibold" },
};

/** Upload → preview (nothing saved) → import. */
export function ImportWizard({ kinds, fields }: { kinds: { kind: ImportKind; label: string }[]; fields: Record<ImportKind, Field[]> }) {
  const [kind, setKind] = useState<ImportKind>(kinds[0].kind);
  const [mode, setMode] = useState<ImportMode>("create");
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, number | null> | undefined>();
  const [skipErrors, setSkipErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [pending, start] = useTransition();

  const reset = () => { setPreview(null); setResult(null); setError(null); setMapping(undefined); };
  const runPreview = (text: string, map?: Record<string, number | null>) =>
    start(async () => {
      setError(null); setResult(null);
      const r = await previewImportAction({ kind, mode, csv: text, mapping: map });
      if (r.ok) { setPreview(r.data!); setMapping(r.data!.mapping); } else { setPreview(null); setError(r.error); }
    });
  const runImport = () =>
    start(async () => {
      if (!csv) return;
      const r = await applyImportAction({ kind, mode, csv, mapping, onlyIfNoErrors: !skipErrors });
      if (r.ok) { setResult(r.data!); setPreview(null); } else setError(r.error);
    });

  const f = fields[kind];
  const toApply = preview ? preview.counts.create + preview.counts.update : 0;
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="field"><label htmlFor="importKind">What are you importing?</label>
          <select id="importKind" className="input" value={kind} onChange={(e) => { setKind(e.target.value as ImportKind); setMode("create"); reset(); }}>
            {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}</select>
          <a className="hint underline" href={`/api/import-template/${kind}`}>Download a template for this</a></div>
        {kind === "products" && (
          <div className="field"><label htmlFor="importMode">If the code already exists</label>
            <select id="importMode" className="input" value={mode} onChange={(e) => { setMode(e.target.value as ImportMode); reset(); }}>
              <option value="create">Report it as an error (create only)</option><option value="create_or_update">Update that item</option></select></div>
        )}
        <div className="field"><label htmlFor="importFile">CSV file</label>
          <input id="importFile" type="file" accept=".csv,text/csv" className="input" onChange={async (e) => {
            const file = e.target.files?.[0]; reset();
            if (!file) { setCsv(null); return; }
            if (file.size > 900_000) { setError("That file is too big for one import (900 KB). Split it into parts."); setCsv(null); return; }
            const text = await file.text(); setCsv(text); setFileName(file.name); runPreview(text);
          }} />
          <span className="hint">Save from Excel as “CSV UTF-8”. Nothing is saved until you press Import.</span></div>
      </div>
      {pending && <p role="status" className="text-sm">Working…</p>}
      {error && <p role="status" className="text-sm text-bad font-medium">✕ {error}</p>}

      {preview && csv && (
        <div className="grid gap-3">
          <details open={preview.missingRequired.length > 0} className="border border-line rounded p-3">
            <summary className="cursor-pointer font-medium text-sm">Columns ({preview.missingRequired.length ? `${preview.missingRequired.length} required not matched` : "all required matched"})</summary>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 mt-2">
              {f.map((field) => (
                <div key={field.key} className="field"><label htmlFor={`map-${field.key}`}>{field.label}{field.required ? " *" : ""}</label>
                  <select id={`map-${field.key}`} className="input" value={mapping?.[field.key] ?? ""} onChange={(e) => {
                    const next = { ...mapping, [field.key]: e.target.value === "" ? null : Number(e.target.value) };
                    setMapping(next); runPreview(csv, next);
                  }}>
                    <option value="">(not in file)</option>
                    {preview.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                  </select>{field.hint && <span className="hint">{field.hint}</span>}</div>
              ))}
            </div>
          </details>
          <p className="text-sm"><strong>{fileName}</strong>: {preview.rows.length} rows. {preview.counts.create} new, {preview.counts.update} to update, {preview.counts.skip} to skip, <span className={preview.counts.error ? "text-bad font-semibold" : ""}>{preview.counts.error} with errors</span>.</p>
          <div className="overflow-x-auto max-h-[28rem] border border-line rounded"><table className="tbl">
            <thead><tr><th>Line</th><th>Result</th>{f.filter((x) => mapping?.[x.key] !== null && mapping?.[x.key] !== undefined).map((x) => <th key={x.key}>{x.label}</th>)}<th>Messages</th></tr></thead>
            <tbody>{preview.rows.map((r) => (
              <tr key={r.line} className={r.status === "error" ? "bg-bad-bg" : ""}>
                <td className="num">{r.line}</td><td className={STATUS[r.status].cls}>{STATUS[r.status].label}</td>
                {f.filter((x) => mapping?.[x.key] !== null && mapping?.[x.key] !== undefined).map((x) => <td key={x.key} className="text-sm">{r.values[x.key]}</td>)}
                <td className="text-sm">{r.messages.join(". ")}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {preview.counts.error > 0 && (
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skipErrors} onChange={(e) => setSkipErrors(e.target.checked)} />
              Import the valid rows and skip the {preview.counts.error} with errors</label>
          )}
          <div><button type="button" className="btn btn-primary" disabled={pending || toApply === 0 || (preview.counts.error > 0 && !skipErrors)} onClick={runImport}>
            Import {toApply} row{toApply === 1 ? "" : "s"}</button></div>
        </div>
      )}

      {result && (
        <div role="status" className="border border-line rounded p-3 text-sm">
          <p className="text-ok font-medium">✓ Import finished: {result.created} created, {result.updated} updated, {result.skipped} skipped, {result.failed.length} not imported.</p>
          {result.failed.length > 0 && <ul className="list-disc pl-5 mt-1">{result.failed.map((x) => <li key={x.line}>Line {x.line}: {x.message}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}
