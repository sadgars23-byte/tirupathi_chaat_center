import { deflateRawSync } from "node:zlib";

export type ExcelCellInput =
  | string
  | number
  | null
  | undefined
  | { type: "header"; value: string }
  | { type: "title"; value: string }
  | { type: "bold"; value: string }
  | { type: "currency"; paise: number; bold?: boolean }
  | { type: "integer"; value: number; bold?: boolean }
  | { type: "number"; value: number; bold?: boolean }
  | { type: "percent"; ratio: number; bold?: boolean }
  | { type: "datetime"; iso: string; bold?: boolean }
  | { type: "date"; ymd: string; bold?: boolean };

export interface ExcelWorksheetSpec {
  name: string;
  rows: ExcelCellInput[][];
  freezeHeaderRow?: number; // 1-based row number to freeze below
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const EXCEL_EPOCH_OFFSET_DAYS = 25569; // 1899-12-30 -> 1970-01-01 in Excel 1900 date system

// Standard IEEE 802.3 CRC32 table for ZIP archive entries
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(value: string): string {
  // Strip XML-illegal ASCII control chars (keep \t, \n, \r)
  const clean = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  return clean
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colIndexToLetter(zeroBasedCol: number): string {
  let n = zeroBasedCol + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sanitizeSheetName(raw: string): string {
  const stripped = raw.replace(/[\[\]:*?/\\]/g, " ").trim() || "Sheet";
  return stripped.slice(0, 31);
}

function isoToIstExcelSerial(iso: string): number | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return (ms + IST_OFFSET_MS) / 86_400_000 + EXCEL_EPOCH_OFFSET_DAYS;
}

function ymdToExcelSerial(ymd: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000 + EXCEL_EPOCH_OFFSET_DAYS;
}

function measureDisplayWidth(cell: ExcelCellInput): number {
  if (cell === null || cell === undefined) return 4;
  if (typeof cell === "string") return Math.min(48, cell.length);
  if (typeof cell === "number") return String(cell).length + 2;
  switch (cell.type) {
    case "header":
    case "bold":
    case "title":
      return Math.min(48, cell.value.length + 2);
    case "currency":
      return Math.max(12, `₹${(cell.paise / 100).toFixed(2)}`.length + 4);
    case "integer":
    case "number":
      return Math.max(10, String(cell.value).length + 3);
    case "percent":
      return 12;
    case "datetime":
      return 19;
    case "date":
      return 13;
  }
}

/**
 * Style indices (cellXfs):
 * 0: default text
 * 1: table header (bold + amber fill + thin bottom border)
 * 2: bold text
 * 3: integer (#,##0)
 * 4: bold integer
 * 5: INR currency ("₹"#,##0.00)
 * 6: bold INR currency (with light tint fill)
 * 7: datetime (yyyy-mm-dd hh:mm)
 * 8: date (yyyy-mm-dd)
 * 9: title (bold 12pt)
 * 10: percentage (0.0%)
 */
function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="4">
    <numFmt numFmtId="164" formatCode="&quot;₹&quot;#,##0.00"/>
    <numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/>
    <numFmt numFmtId="166" formatCode="yyyy-mm-dd"/>
    <numFmt numFmtId="167" formatCode="0.0%"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF1F2937"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FF92400E"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left/><right/><top style="thin"><color rgb="FFD97706"/></top><bottom style="medium"><color rgb="FFD97706"/></bottom><diagonal/></border>
    <border><left/><right/><top style="thin"><color rgb="FF9CA3AF"/></top><bottom style="double"><color rgb="FF374151"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="11">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="3" fontId="1" fillId="3" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="164" fontId="1" fillId="3" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;
}

function renderCellXml(ref: string, cell: ExcelCellInput): string {
  if (cell === null || cell === undefined) {
    return `<c r="${ref}" t="inlineStr"><is><t></t></is></c>`;
  }
  if (typeof cell === "string") {
    return `<c r="${ref}" s="0" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
  }
  if (typeof cell === "number") {
    return `<c r="${ref}" s="3"><v>${Number.isFinite(cell) ? cell : 0}</v></c>`;
  }

  switch (cell.type) {
    case "header":
      return `<c r="${ref}" s="1" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`;
    case "bold":
      return `<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`;
    case "title":
      return `<c r="${ref}" s="9" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`;
    case "integer":
      return `<c r="${ref}" s="${cell.bold ? 4 : 3}"><v>${Math.trunc(cell.value)}</v></c>`;
    case "number":
      return `<c r="${ref}" s="${cell.bold ? 4 : 3}"><v>${Number.isFinite(cell.value) ? cell.value : 0}</v></c>`;
    case "currency":
      return `<c r="${ref}" s="${cell.bold ? 6 : 5}"><v>${(cell.paise / 100).toFixed(2)}</v></c>`;
    case "percent":
      return `<c r="${ref}" s="10"><v>${Number.isFinite(cell.ratio) ? cell.ratio.toFixed(4) : "0"}</v></c>`;
    case "datetime": {
      const serial = isoToIstExcelSerial(cell.iso);
      if (serial === null) {
        return `<c r="${ref}" s="0" t="inlineStr"><is><t>${escapeXml(cell.iso)}</t></is></c>`;
      }
      return `<c r="${ref}" s="7"><v>${serial.toFixed(6)}</v></c>`;
    }
    case "date": {
      const serial = ymdToExcelSerial(cell.ymd);
      if (serial === null) {
        return `<c r="${ref}" s="0" t="inlineStr"><is><t>${escapeXml(cell.ymd)}</t></is></c>`;
      }
      return `<c r="${ref}" s="8"><v>${serial}</v></c>`;
    }
  }
}

function buildWorksheetXml(spec: ExcelWorksheetSpec): string {
  const maxCols = Math.max(1, ...spec.rows.map((r) => r.length));
  const colWidths = Array.from({ length: maxCols }, () => 10);

  for (const row of spec.rows) {
    for (let c = 0; c < row.length; c++) {
      const w = measureDisplayWidth(row[c]);
      if (w + 3 > colWidths[c]) {
        colWidths[c] = Math.min(52, w + 3);
      }
    }
  }

  const colsXml = colWidths
    .map(
      (width, idx) =>
        `<col min="${idx + 1}" max="${idx + 1}" width="${width.toFixed(1)}" customWidth="1"/>`
    )
    .join("");

  const sheetViewsXml = spec.freezeHeaderRow
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${spec.freezeHeaderRow}" topLeftCell="A${spec.freezeHeaderRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  const rowsXml = spec.rows
    .map((row, rowIdx) => {
      const rowNum = rowIdx + 1;
      const cellsXml = row
        .map((cell, colIdx) => renderCellXml(`${colIndexToLetter(colIdx)}${rowNum}`, cell))
        .join("");
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${sheetViewsXml}
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

function createZipArchive(files: Array<{ name: string; content: string }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const rawBuf = Buffer.from(file.content, "utf8");
    const compressedBuf = deflateRawSync(rawBuf);
    const checksum = crc32(rawBuf);

    // Local file header (30 bytes + filename)
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4); // version needed
    localHdr.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHdr.writeUInt16LE(8, 8); // Deflate method
    localHdr.writeUInt16LE(0, 10); // mod time
    localHdr.writeUInt16LE(0x5421, 12); // mod date
    localHdr.writeUInt32LE(checksum, 14);
    localHdr.writeUInt32LE(compressedBuf.length, 18);
    localHdr.writeUInt32LE(rawBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28); // extra len

    localChunks.push(localHdr, nameBuf, compressedBuf);

    // Central directory header (46 bytes + filename)
    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4); // version made by
    centralHdr.writeUInt16LE(20, 6); // version needed
    centralHdr.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHdr.writeUInt16LE(8, 10); // Deflate method
    centralHdr.writeUInt16LE(0, 12); // mod time
    centralHdr.writeUInt16LE(0x5421, 14); // mod date
    centralHdr.writeUInt32LE(checksum, 16);
    centralHdr.writeUInt32LE(compressedBuf.length, 20);
    centralHdr.writeUInt32LE(rawBuf.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30); // extra len
    centralHdr.writeUInt16LE(0, 32); // comment len
    centralHdr.writeUInt16LE(0, 34); // disk start
    centralHdr.writeUInt16LE(0, 36); // internal attrs
    centralHdr.writeUInt32LE(0, 38); // external attrs
    centralHdr.writeUInt32LE(offset, 42);

    centralChunks.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compressedBuf.length;
  }

  const centralDirBuffer = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDirBuffer, eocd]);
}

/**
 * Generates a compliant OOXML (.xlsx) workbook with multiple named worksheets,
 * structured columns, INR currency formatting, and Excel serial dates/times in Asia/Kolkata.
 */
export function buildXlsxWorkbook(sheets: ExcelWorksheetSpec[]): Buffer {
  const safeSheets = sheets.map((s, idx) => ({
    ...s,
    safeName: sanitizeSheetName(s.name || `Sheet ${idx + 1}`),
  }));

  const contentTypeOverrides = safeSheets
    .map(
      (_s, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("");

  const workbookSheets = safeSheets
    .map(
      (s, idx) =>
        `<sheet name="${escapeXml(s.safeName)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
    )
    .join("");

  const workbookRels = [
    ...safeSheets.map(
      (_s, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
    ),
    `<Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  ].join("");

  const zipFiles: Array<{ name: string; content: string }> = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${contentTypeOverrides}
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${workbookSheets}</sheets>
</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${workbookRels}
</Relationships>`,
    },
    {
      name: "xl/styles.xml",
      content: buildStylesXml(),
    },
    ...safeSheets.map((s, idx) => ({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      content: buildWorksheetXml(s),
    })),
  ];

  return createZipArchive(zipFiles);
}
