/** Layout of a 40 × 12 mm label at the printer's 8 dots per millimetre. Pure, so it can be tested without a browser. */
export const LABEL_W = 320;
export const LABEL_H = 96;
const EDGE = 12;
const TEXT_H = 84;
const SUB_PX = 16;
const LINE = 1.12;

export type Measure = (text: string, px: number, bold: boolean) => number;
export interface TextLine { text: string; px: number; bold: boolean; x: number; y: number }

const cut = (text: string, fits: (t: string) => boolean) => {
  let t = text;
  while (t.length > 1 && !fits(t + "…")) t = t.slice(0, -1);
  return t.trimEnd() + "…";
};

/** Wrap on spaces. `clipped` is true if words were too wide or didn't all fit. */
function wrap(text: string, max: number, maxLines: number, width: (t: string) => number) {
  const lines: string[] = [];
  let clipped = false;
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && width(`${last} ${word}`) <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length > maxLines) { lines.splice(maxLines - 1, Infinity, lines.slice(maxLines - 1).join(" ")); clipped = true; }
  const out = lines.map((l) => {
    if (width(l) <= max) return l;
    clipped = true;
    return cut(l, (t) => width(t) <= max);
  });
  return { lines: out, clipped };
}

/** QR code on the left at a whole number of dots per square, then the name as large as it will go. */
export function layoutLabel(title: string, sub: string, qrSize: number, measure: Measure) {
  const scale = Math.max(1, Math.floor(88 / qrSize));
  const qrPx = qrSize * scale;
  const x = EDGE + qrPx + 4 * scale; // four clear squares beside the code, as scanners expect
  const max = LABEL_W - 8 - x;
  const subLines = wrap(sub, max, 2, (t) => measure(t, SUB_PX, false)).lines;
  const subH = subLines.length ? subLines.length * SUB_PX * LINE + 3 : 0;

  let px = 32;
  let title_ = wrap(title, max, 1, (t) => measure(t, px, true));
  for (; px >= 18; px--) {
    const maxLines = Math.max(1, Math.floor((TEXT_H - subH) / (px * LINE)));
    title_ = wrap(title, max, maxLines, (t) => measure(t, px, true));
    if (!title_.clipped) break;
  }
  px = Math.max(px, 18);

  const lines: TextLine[] = [];
  let y = (LABEL_H - title_.lines.length * px * LINE - subH) / 2;
  for (const text of title_.lines) { lines.push({ text, px, bold: true, x, y }); y += px * LINE; }
  y += 3;
  for (const text of subLines) { lines.push({ text, px: SUB_PX, bold: false, x, y }); y += SUB_PX * LINE; }
  return { qr: { x: EDGE, y: Math.floor((LABEL_H - qrPx) / 2), scale }, lines };
}
