import type { Tone } from "@/components/ui";

export const ST_TONE: Record<string, Tone> = { counting: "info", submitted: "warn", reconciled: "ok", cancelled: "off" };
export const ST_LABEL: Record<string, string> = { counting: "Counting", submitted: "Waiting for reconciliation", reconciled: "Reconciled", cancelled: "Cancelled" };
