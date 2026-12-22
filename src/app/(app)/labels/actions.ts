"use server";

import { z } from "zod";
import { runAction } from "@/server/action";
import { requirePermission } from "@/server/auth/session";
import { appOrigin } from "@/server/origin";
import { prepareLabels, type LabelTarget } from "@/server/services/labels";

const Targets = z.array(z.object({ kind: z.enum(["product", "asset", "location"]), id: z.uuid() })).min(1).max(500, "Print at most 500 labels at a time.");

export async function prepareLabelsAction(targets: LabelTarget[]) {
  return runAction(async () => {
    const u = await requirePermission("catalogue.view");
    return { data: await prepareLabels(u, Targets.parse(targets), await appOrigin()) };
  });
}
