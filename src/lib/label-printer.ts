/**
 * Prints labels on a Marklife P15 over Web Bluetooth. Browser only.
 * The printer connection lives here, outside React, so it survives moving
 * between pages: the browser's device chooser is only needed once per visit.
 */
import QRCode from "qrcode";
import { p15Profile } from "@/vendor/thermoprint/device/profiles/p15";
import { processImage } from "@/vendor/thermoprint/image/pipeline";
import { Printer } from "@/vendor/thermoprint/printer";
import { WebBluetoothConnection } from "@/vendor/thermoprint/transport/web-bluetooth";
import { LABEL_H, LABEL_W, layoutLabel } from "./label-layout";

export interface LabelContent { title: string; sub: string; url: string }

/** A problem worded for the person printing. */
export class LabelPrintError extends Error {}

let device: BluetoothDevice | null = null;
let printer: Printer | null = null;
let busy = false;

export const canPrintLabels = () => typeof navigator !== "undefined" && !!navigator.bluetooth;

async function connect(): Promise<Printer> {
  if (printer?.isConnected) return printer;
  const known = device;
  // Must be the first thing awaited after the tap: browsers only show the chooser straight after one.
  const chosen = known ?? (await navigator.bluetooth.requestDevice({
    filters: p15Profile.namePrefixes.map((namePrefix) => ({ namePrefix })),
    optionalServices: [p15Profile.serviceUuid],
  }).catch((e: unknown) => {
    if (e instanceof DOMException && e.name === "NotFoundError") throw new LabelPrintError("No printer chosen. Check it's switched on, then try again.");
    throw new LabelPrintError("Bluetooth isn't available. Turn it on, allow it for this site, then try again.");
  }));
  try {
    const p = await Printer.connect({
      scan: () => Promise.reject(new Error("not used")),
      connect: async () => { await chosen.gatt!.connect(); return new WebBluetoothConnection(chosen); },
    }, { id: chosen.id, name: chosen.name ?? "", rssi: 0 });
    p.on("disconnected", () => { if (printer === p) printer = null; });
    device = chosen;
    printer = p;
    return p;
  } catch {
    device = null; // next press shows the chooser again
    chosen.gatt?.disconnect();
    throw new LabelPrintError("Couldn't connect to the printer. Check it's on, nearby and not in use by the Marklife app, then try again.");
  }
}

/** Draw the label as it will come out: black on white, 40 × 12 mm. */
export async function drawLabel(label: LabelContent): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = LABEL_W;
  canvas.height = LABEL_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const family = getComputedStyle(document.body).fontFamily;
  const font = (px: number, bold: boolean) => `${bold ? 700 : 500} ${px}px ${family}`;
  await Promise.all([document.fonts.load(font(20, true)), document.fonts.load(font(16, false))]).catch(() => {});
  const { modules } = QRCode.create(label.url, { errorCorrectionLevel: "M" });
  const { qr, lines } = layoutLabel(label.title, label.sub, modules.size, (t, px, bold) => { ctx.font = font(px, bold); return ctx.measureText(t).width; });

  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, LABEL_W, LABEL_H);
  ctx.fillStyle = "#000";
  for (let y = 0; y < modules.size; y++)
    for (let x = 0; x < modules.size; x++)
      if (modules.get(y, x)) ctx.fillRect(qr.x + x * qr.scale, qr.y + y * qr.scale, qr.scale, qr.scale);
  ctx.textBaseline = "top";
  for (const l of lines) { ctx.font = font(l.px, l.bold); ctx.fillText(l.text, l.x, Math.round(l.y)); }
  return canvas;
}

/** The paper feeds lengthwise, so the printer needs the label turned a quarter clockwise. */
function toBitmap(src: HTMLCanvasElement) {
  const c = document.createElement("canvas");
  c.width = src.height;
  c.height = src.width;
  const ctx = c.getContext("2d")!;
  ctx.translate(c.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(src, 0, 0);
  return processImage(ctx.getImageData(0, 0, c.width, c.height), { dither: "threshold", threshold: 150 });
}

const TROUBLE: Record<string, string> = {
  out_of_paper: "The printer is out of labels.",
  cover_open: "The printer's cover is open.",
  overheating: "The printer is too hot. Give it a minute.",
};

async function printOne(p: Printer, canvas: HTMLCanvasElement) {
  let onStatus: (s: { status: string }) => void = () => {};
  const trouble = new Promise<never>((_, reject) => {
    onStatus = ({ status }) => { if (TROUBLE[status]) reject(new LabelPrintError(TROUBLE[status])); };
  });
  p.on("status", onStatus);
  const job = p.printBitmap(toBitmap(canvas));
  job.catch(() => {}); // may still fail after `trouble` has been reported
  try {
    await Promise.race([job, trouble]);
  } catch (e) {
    // Start clean next time rather than print on top of a half-sent label.
    if (printer === p) printer = null;
    await p.disconnect().catch(() => {});
    throw e instanceof LabelPrintError ? e : new LabelPrintError("Lost contact with the printer. Check the last label, then try again.");
  } finally {
    p.off("status", onStatus);
  }
}

/**
 * Connect, fetch the labels, then print them in turn. `onLabel` is called as
 * each one starts, `onPrinted` as each one finishes.
 */
export async function printLabels(
  load: () => Promise<LabelContent[]>,
  on: { connected(): void; label(i: number, total: number, canvas: HTMLCanvasElement): void; printed(): void },
) {
  if (busy) throw new LabelPrintError("Another label is still printing.");
  busy = true;
  try {
    let p = await connect();
    on.connected();
    const labels = await load();
    for (const [i, label] of labels.entries()) {
      const canvas = await drawLabel(label);
      on.label(i, labels.length, canvas);
      if (!p.isConnected) p = await connect();
      await printOne(p, canvas);
      on.printed();
    }
  } finally {
    busy = false;
  }
}
