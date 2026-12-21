"use server";

import { revalidatePath } from "next/cache";
import { runAction, type ActionResult } from "@/server/action";
import { requirePermission } from "@/server/auth/session";
import { applyImport, previewImport, type ImportKind, type ImportMode, type ImportResult, type Preview } from "@/server/services/imports";

interface ImportInput { kind: ImportKind; mode: ImportMode; csv: string; mapping?: Record<string, number | null> }

/** Validate only: nothing is saved. */
export async function previewImportAction(input: ImportInput): Promise<ActionResult<Preview>> {
  return runAction(async () => {
    const u = await requirePermission("data.import");
    return { data: await previewImport(u, input) };
  });
}

export async function applyImportAction(input: ImportInput & { onlyIfNoErrors: boolean }): Promise<ActionResult<ImportResult>> {
  return runAction(async () => {
    const u = await requirePermission("data.import");
    const r = await applyImport(u, input);
    revalidatePath("/inventory");
    revalidatePath("/locations");
    return { data: r, message: `${r.created} created, ${r.updated} updated, ${r.skipped} skipped, ${r.failed.length} not imported` };
  });
}
