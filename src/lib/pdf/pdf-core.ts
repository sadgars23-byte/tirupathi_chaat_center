import { deflateSync } from "node:zlib";

// Standard AFM character widths (1/1000 em) for printable ASCII 32..126
// Ensures exact right-alignment and centering in Helvetica and Helvetica-Bold.
export const HELVETICA_REGULAR_WIDTHS: Record<number, number> = {
  32: 278, 33: 278, 34: 355, 35: 556, 36: 556, 37: 889, 38: 667, 39: 191,
  40: 333, 41: 333, 42: 389, 43: 584, 44: 278, 45: 333, 46: 278, 47: 278,
  48: 556, 49: 556, 50: 556, 51: 556, 52: 556, 53: 556, 54: 556, 55: 556,
  56: 556, 57: 556, 58: 278, 59: 278, 60: 584, 61: 584, 62: 584, 63: 556,
  64: 1015, 65: 667, 66: 667, 67: 722, 68: 722, 69: 667, 70: 611, 71: 778,
  72: 722, 73: 278, 74: 500, 75: 667, 76: 556, 77: 833, 78: 722, 79: 778,
  80: 667, 81: 778, 82: 722, 83: 667, 84: 611, 85: 722, 86: 667, 87: 944,
  88: 667, 89: 667, 90: 611, 91: 278, 92: 278, 93: 278, 94: 469, 95: 556,
  96: 333, 97: 556, 98: 556, 99: 500, 100: 556, 101: 556, 102: 278, 103: 556,
  104: 556, 105: 222, 106: 222, 107: 500, 108: 222, 109: 833, 110: 556, 111: 556,
  112: 556, 113: 556, 114: 333, 115: 500, 116: 278, 117: 556, 118: 500, 119: 722,
  120: 500, 121: 500, 122: 500, 123: 334, 124: 260, 125: 334, 126: 584,
};

export const HELVETICA_BOLD_WIDTHS: Record<number, number> = {
  32: 278, 33: 333, 34: 474, 35: 556, 36: 556, 37: 889, 38: 722, 39: 238,
  40: 333, 41: 333, 42: 389, 43: 584, 44: 278, 45: 333, 46: 278, 47: 278,
  48: 556, 49: 556, 50: 556, 51: 556, 52: 556, 53: 556, 54: 556, 55: 556,
  56: 556, 57: 556, 58: 333, 59: 333, 60: 584, 61: 584, 62: 584, 63: 611,
  64: 975, 65: 722, 66: 722, 67: 722, 68: 722, 69: 667, 70: 611, 71: 778,
  72: 722, 73: 278, 74: 556, 75: 722, 76: 611, 77: 833, 78: 722, 79: 778,
  80: 667, 81: 778, 82: 722, 83: 667, 84: 611, 85: 722, 86: 667, 87: 944,
  88: 667, 89: 667, 90: 611, 91: 333, 92: 278, 93: 333, 94: 584, 95: 556,
  96: 333, 97: 556, 98: 611, 99: 556, 100: 611, 101: 556, 102: 333, 103: 611,
  104: 611, 105: 278, 106: 278, 107: 556, 108: 278, 109: 889, 110: 611, 111: 611,
  112: 611, 113: 611, 114: 389, 115: 556, 116: 333, 117: 611, 118: 556, 119: 778,
  120: 556, 121: 556, 122: 500, 123: 389, 124: 280, 125: 389, 126: 584,
};

export const RUPEE_GLYPH_WIDTH = 560;

export const WIN_ANSI_EXTRAS: Record<number, { byte: number; width: number }> = {
  0x2022: { byte: 0x95, width: 350 }, // bullet •
  0x2013: { byte: 0x96, width: 556 }, // en dash –
  0x2014: { byte: 0x97, width: 1000 }, // em dash —
  0x2026: { byte: 0x85, width: 1000 }, // ellipsis …
};

export function sanitizeToPdfCharText(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u00A0\u202F\u2009]/g, " ")
    .replace(/[×]/g, "x");
}

export function measureTextWidth(text: string, fontSize: number, bold = false): number {
  const clean = sanitizeToPdfCharText(text);
  const widths = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_REGULAR_WIDTHS;
  let totalEm = 0;

  for (const ch of clean) {
    const code = ch.charCodeAt(0);
    if (code === 0x20b9) {
      totalEm += RUPEE_GLYPH_WIDTH;
    } else if (code in WIN_ANSI_EXTRAS) {
      totalEm += WIN_ANSI_EXTRAS[code].width;
    } else if (code >= 32 && code <= 126) {
      totalEm += widths[code] ?? 556;
    } else if (code >= 160 && code <= 255) {
      totalEm += 556;
    } else {
      totalEm += 556;
    }
  }

  return (totalEm / 1000) * fontSize;
}

export function encodeWinAnsiPdfLiteral(segment: string): string {
  const bytes: number[] = [];
  for (const ch of segment) {
    const code = ch.charCodeAt(0);
    if (code === 0x28 || code === 0x29 || code === 0x5c) {
      bytes.push(0x5c, code);
    } else if (code >= 0x20 && code <= 0x7e) {
      bytes.push(code);
    } else if (code in WIN_ANSI_EXTRAS) {
      bytes.push(WIN_ANSI_EXTRAS[code].byte);
    } else if (code >= 0xa0 && code <= 0xff) {
      bytes.push(code);
    } else {
      bytes.push(0x3f);
    }
  }
  return Buffer.from(bytes).toString("latin1");
}

export function wrapText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const clean = sanitizeToPdfCharText(text).trim();
  if (!clean) return [""];

  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureTextWidth(candidate, fontSize, bold) <= maxWidth) {
      current = candidate;
    } else if (!current) {
      let chunk = "";
      for (const ch of word) {
        if (measureTextWidth(chunk + ch, fontSize, bold) > maxWidth && chunk) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      current = chunk;
    } else {
      lines.push(current);
      current = word;
    }
  }

  if (current) lines.push(current);
  return lines;
}

export interface PdfDrawOperation {
  render: (pageHeight: number) => string;
}

export interface PdfPageCanvas {
  cursorTop: number;
  ops: PdfDrawOperation[];
}

export function fmtPdfNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export function pdfCirclePath(cx: number, cy: number, r: number): string {
  const k = 0.5522847498 * r;
  return [
    `${fmtPdfNum(cx + r)} ${fmtPdfNum(cy)} m`,
    `${fmtPdfNum(cx + r)} ${fmtPdfNum(cy + k)} ${fmtPdfNum(cx + k)} ${fmtPdfNum(cy + r)} ${fmtPdfNum(cx)} ${fmtPdfNum(cy + r)} c`,
    `${fmtPdfNum(cx - k)} ${fmtPdfNum(cy + r)} ${fmtPdfNum(cx - r)} ${fmtPdfNum(cy + k)} ${fmtPdfNum(cx - r)} ${fmtPdfNum(cy)} c`,
    `${fmtPdfNum(cx - r)} ${fmtPdfNum(cy - k)} ${fmtPdfNum(cx - k)} ${fmtPdfNum(cy - r)} ${fmtPdfNum(cx)} ${fmtPdfNum(cy - r)} c`,
    `${fmtPdfNum(cx + k)} ${fmtPdfNum(cy - r)} ${fmtPdfNum(cx + r)} ${fmtPdfNum(cy - k)} ${fmtPdfNum(cx + r)} ${fmtPdfNum(cy)} c`,
    "h",
  ].join(" ");
}

export function pushTextOp(
  canvas: PdfPageCanvas,
  text: string,
  x: number,
  topBaseline: number,
  fontSize: number,
  options?: {
    bold?: boolean;
    rgb?: [number, number, number];
  }
) {
  const clean = sanitizeToPdfCharText(text);
  const bold = options?.bold ?? false;
  const rgb = options?.rgb ?? [0.1, 0.1, 0.12];
  const widths = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_REGULAR_WIDTHS;
  const fontRef = bold ? "/F2" : "/F1";

  canvas.ops.push({
    render: (pageHeight: number) => {
      const baseY = pageHeight - topBaseline;
      const parts: string[] = [];
      let curX = x;
      let asciiRun = "";

      const flushAsciiRun = () => {
        if (!asciiRun) return;
        const encoded = encodeWinAnsiPdfLiteral(asciiRun);
        parts.push(
          `${fmtPdfNum(rgb[0])} ${fmtPdfNum(rgb[1])} ${fmtPdfNum(rgb[2])} rg ${fmtPdfNum(rgb[0])} ${fmtPdfNum(rgb[1])} ${fmtPdfNum(rgb[2])} RG ` +
            `BT ${fontRef} ${fmtPdfNum(fontSize)} Tf 1 0 0 1 ${fmtPdfNum(curX)} ${fmtPdfNum(baseY)} Tm (${encoded}) Tj ET`
        );
        for (const ch of asciiRun) {
          const code = ch.charCodeAt(0);
          const w =
            code in WIN_ANSI_EXTRAS
              ? WIN_ANSI_EXTRAS[code].width
              : widths[code] ?? 556;
          curX += (w / 1000) * fontSize;
        }
        asciiRun = "";
      };

      for (const ch of clean) {
        if (ch === "\u20B9") {
          flushAsciiRun();
          parts.push(
            `${fmtPdfNum(rgb[0])} ${fmtPdfNum(rgb[1])} ${fmtPdfNum(rgb[2])} rg ${fmtPdfNum(rgb[0])} ${fmtPdfNum(rgb[1])} ${fmtPdfNum(rgb[2])} RG ` +
              `BT /F3 ${fmtPdfNum(fontSize)} Tf 1 0 0 1 ${fmtPdfNum(curX)} ${fmtPdfNum(baseY)} Tm (R) Tj ET`
          );
          curX += (RUPEE_GLYPH_WIDTH / 1000) * fontSize;
        } else {
          asciiRun += ch;
        }
      }
      flushAsciiRun();

      return parts.join("\n");
    },
  });
}

export function pushCenteredTextOp(
  canvas: PdfPageCanvas,
  text: string,
  pageWidth: number,
  marginX: number,
  topBaseline: number,
  fontSize: number,
  options?: { bold?: boolean; rgb?: [number, number, number] }
) {
  const width = measureTextWidth(text, fontSize, options?.bold);
  const x = Math.max(marginX, (pageWidth - width) / 2);
  pushTextOp(canvas, text, x, topBaseline, fontSize, options);
}

export function pushRightTextOp(
  canvas: PdfPageCanvas,
  text: string,
  rightX: number,
  topBaseline: number,
  fontSize: number,
  options?: { bold?: boolean; rgb?: [number, number, number] }
) {
  const width = measureTextWidth(text, fontSize, options?.bold);
  pushTextOp(canvas, text, rightX - width, topBaseline, fontSize, options);
}

export function pushRuleOp(
  canvas: PdfPageCanvas,
  xStart: number,
  xEnd: number,
  topY: number,
  dashed = false,
  rgb: [number, number, number] = [0.75, 0.75, 0.78],
  lineWidth = 0.6
) {
  canvas.ops.push({
    render: (pageHeight: number) => {
      const y = pageHeight - topY;
      const dashCmd = dashed ? "[3 2.5] 0 d" : "[] 0 d";
      return `q ${fmtPdfNum(rgb[0])} ${fmtPdfNum(rgb[1])} ${fmtPdfNum(rgb[2])} RG ${fmtPdfNum(lineWidth)} w ${dashCmd} ${fmtPdfNum(xStart)} ${fmtPdfNum(y)} m ${fmtPdfNum(xEnd)} ${fmtPdfNum(y)} l S Q`;
    },
  });
}

export function pushRectOp(
  canvas: PdfPageCanvas,
  x: number,
  topY: number,
  width: number,
  height: number,
  options: {
    fillRgb?: [number, number, number];
    strokeRgb?: [number, number, number];
    lineWidth?: number;
  }
) {
  canvas.ops.push({
    render: (pageHeight: number) => {
      const yBottom = pageHeight - topY - height;
      const cmds: string[] = ["q"];
      if (options.fillRgb) {
        cmds.push(
          `${fmtPdfNum(options.fillRgb[0])} ${fmtPdfNum(options.fillRgb[1])} ${fmtPdfNum(options.fillRgb[2])} rg`
        );
      }
      if (options.strokeRgb) {
        cmds.push(
          `${fmtPdfNum(options.strokeRgb[0])} ${fmtPdfNum(options.strokeRgb[1])} ${fmtPdfNum(options.strokeRgb[2])} RG ${fmtPdfNum(options.lineWidth ?? 0.8)} w [] 0 d`
        );
      }
      cmds.push(`${fmtPdfNum(x)} ${fmtPdfNum(yBottom)} ${fmtPdfNum(width)} ${fmtPdfNum(height)} re`);
      if (options.fillRgb && options.strokeRgb) {
        cmds.push("B");
      } else if (options.fillRgb) {
        cmds.push("f");
      } else {
        cmds.push("S");
      }
      cmds.push("Q");
      return cmds.join(" ");
    },
  });
}

export function pushVectorLogoOp(
  canvas: PdfPageCanvas,
  centerX: number,
  centerTopY: number,
  monogram: string
) {
  const outerR = 14;
  const innerR = 11.8;
  const dashedR = 10.4;

  canvas.ops.push({
    render: (pageHeight: number) => {
      const cy = pageHeight - centerTopY;
      return [
        "q",
        `0.851 0.467 0.024 rg ${pdfCirclePath(centerX, cy, outerR)} f`,
        `1.0 0.984 0.922 rg ${pdfCirclePath(centerX, cy, innerR)} f`,
        `0.851 0.467 0.024 RG 0.7 w [1.5 1.1] 0 d ${pdfCirclePath(centerX, cy, dashedR)} S [] 0 d`,
        `0.706 0.325 0.035 rg ${fmtPdfNum(centerX - 6.2)} ${fmtPdfNum(cy - 1)} m ${fmtPdfNum(centerX + 6.2)} ${fmtPdfNum(cy - 1)} l ${fmtPdfNum(centerX + 5)} ${fmtPdfNum(cy - 6)} l ${fmtPdfNum(centerX - 5)} ${fmtPdfNum(cy - 6)} l h f`,
        `0.471 0.208 0.059 rg ${fmtPdfNum(centerX - 3.2)} ${fmtPdfNum(cy - 6)} m ${fmtPdfNum(centerX + 3.2)} ${fmtPdfNum(cy - 6)} l ${fmtPdfNum(centerX + 2.4)} ${fmtPdfNum(cy - 7.8)} l ${fmtPdfNum(centerX - 2.4)} ${fmtPdfNum(cy - 7.8)} l h f`,
        `0.961 0.620 0.043 rg ${pdfCirclePath(centerX - 3.4, cy + 0.5, 1.5)} f`,
        `0.918 0.345 0.047 rg ${pdfCirclePath(centerX, cy + 1.1, 1.7)} f`,
        `0.961 0.620 0.043 rg ${pdfCirclePath(centerX + 3.4, cy + 0.5, 1.5)} f`,
        "Q",
      ].join("\n");
    },
  });

  pushTextOp(
    canvas,
    monogram,
    centerX - measureTextWidth(monogram, 4.4, true) / 2,
    centerTopY - 4.4,
    4.4,
    { bold: true, rgb: [0.471, 0.208, 0.059] }
  );
}

export interface SerializedPdfPage {
  width: number;
  height: number;
  streamContent: string;
}

export function serializePdfDocument(pages: SerializedPdfPage[], title: string): Buffer {
  const objects: Array<{ id: number; body: Buffer }> = [];

  const rupeeCharProc = [
    "560 0 40 -20 520 730 d1",
    "0 J",
    "1 j",
    "66 w",
    "65 675 m 490 675 l S",
    "65 480 m 455 480 l S",
    "205 675 m",
    "365 675 385 570 385 495 c",
    "385 400 325 325 120 325 c",
    "365 15 l",
    "S",
  ].join("\n");

  const toUnicodeCMap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<52> <52>",
    "endcodespacerange",
    "1 beginbfchar",
    "<52> <20B9>",
    "endbfchar",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");

  const pageStartId = 9;
  const pageIds: number[] = [];

  for (let i = 0; i < pages.length; i++) {
    const pageObjId = pageStartId + i * 2;
    const streamObjId = pageObjId + 1;
    pageIds.push(pageObjId);

    const compressed = deflateSync(Buffer.from(pages[i].streamContent, "latin1"));

    objects.push({
      id: pageObjId,
      body: Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmtPdfNum(pages[i].width)} ${fmtPdfNum(pages[i].height)}] ` +
          `/Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents ${streamObjId} 0 R >>`,
        "latin1"
      ),
    });

    objects.push({
      id: streamObjId,
      body: Buffer.concat([
        Buffer.from(
          `<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
          "latin1"
        ),
        compressed,
        Buffer.from("\nendstream", "latin1"),
      ]),
    });
  }

  const fixedObjects: Array<{ id: number; body: Buffer }> = [
    {
      id: 1,
      body: Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"),
    },
    {
      id: 2,
      body: Buffer.from(
        `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
        "latin1"
      ),
    },
    {
      id: 3,
      body: Buffer.from(
        `<< /Title (${encodeWinAnsiPdfLiteral(title)}) /Producer (Tirupati Chaat Centre POS) >>`,
        "latin1"
      ),
    },
    {
      id: 4,
      body: Buffer.from(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        "latin1"
      ),
    },
    {
      id: 5,
      body: Buffer.from(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
        "latin1"
      ),
    },
    {
      id: 6,
      body: Buffer.from(
        "<< /Type /Font /Subtype /Type3 /FontBBox [0 -20 560 730] /FontMatrix [0.001 0 0 0.001 0 0] " +
          "/CharProcs << /rupee 7 0 R >> /Encoding << /Type /Encoding /Differences [82 /rupee] >> " +
          "/FirstChar 82 /LastChar 82 /Widths [560] /ToUnicode 8 0 R >>",
        "latin1"
      ),
    },
    {
      id: 7,
      body: Buffer.from(
        `<< /Length ${rupeeCharProc.length} >>\nstream\n${rupeeCharProc}\nendstream`,
        "latin1"
      ),
    },
    {
      id: 8,
      body: Buffer.from(
        `<< /Length ${toUnicodeCMap.length} >>\nstream\n${toUnicodeCMap}\nendstream`,
        "latin1"
      ),
    },
  ];

  const allObjects = [...fixedObjects, ...objects].sort((a, b) => a.id - b.id);
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  let offset = chunks[0].length;
  const offsets: number[] = [0];

  for (const obj of allObjects) {
    offsets[obj.id] = offset;
    const header = Buffer.from(`${obj.id} 0 obj\n`, "latin1");
    const footer = Buffer.from("\nendobj\n", "latin1");
    const entry = Buffer.concat([header, obj.body, footer]);
    chunks.push(entry);
    offset += entry.length;
  }

  const xrefOffset = offset;
  const xrefLines = [`xref\n0 ${allObjects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= allObjects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  xrefLines.push(
    `trailer\n<< /Size ${allObjects.length + 1} /Root 1 0 R /Info 3 0 R >>\n` +
      `startxref\n${xrefOffset}\n%%EOF\n`
  );

  chunks.push(Buffer.from(xrefLines.join(""), "latin1"));
  return Buffer.concat(chunks);
}
