import zlib from "node:zlib";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB per PRD

function decodeXmlEntities(text) {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

/**
 * Extract plain text from a .docx ZIP buffer using built-in node:zlib.
 * @param {Buffer} buffer
 * @returns {string}
 */
export function extractTextFromDocxBuffer(buffer) {
  // Scan ZIP local file headers (PK\x03\x04) for word/document.xml
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) {
      offset += 1;
      continue;
    }
    const compression = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + fileNameLen + extraLen;
    const fileName = buffer.subarray(nameStart, nameStart + fileNameLen).toString("utf8");

    if (fileName === "word/document.xml" && compressedSize > 0 && dataStart + compressedSize <= buffer.length) {
      const rawData = buffer.subarray(dataStart, dataStart + compressedSize);
      const xmlBytes = compression === 8 ? zlib.inflateRawSync(rawData) : rawData;
      const xml = xmlBytes.toString("utf8");
      const text = xml
        .replace(/<\/w:p>/g, "\n")
        .replace(/<[^>]+>/g, " ");
      return decodeXmlEntities(text).replace(/[ \t]+/g, " ").replace(/\n\s+/g, "\n").trim();
    }
    offset = Math.max(offset + 1, dataStart + compressedSize);
  }
  throw new Error("Could not locate word/document.xml in DOCX file.");
}

function unescapePdfString(str) {
  return str
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
}

function extractTextOperators(chunk) {
  const pieces = [];
  const tjMatches = chunk.matchAll(/\(((?:\\.|[^\\()])*)\)\s*Tj/g);
  for (const m of tjMatches) {
    pieces.push(unescapePdfString(m[1]));
  }
  const tjArrayMatches = chunk.matchAll(/\[((?:\\.|[^\[\]])*)\]\s*TJ/g);
  for (const m of tjArrayMatches) {
    const inner = m[1].matchAll(/\(((?:\\.|[^\\()])*)\)/g);
    const joined = [...inner].map((x) => unescapePdfString(x[1])).join("");
    if (joined) pieces.push(joined);
  }
  return pieces.join(" ");
}

/**
 * Extract readable text from PDF streams (supports uncompressed and FlateDecode streams).
 * @param {Buffer} buffer
 * @returns {string}
 */
export function extractTextFromPdfBuffer(buffer) {
  const rawLatin = buffer.toString("latin1");
  if (!rawLatin.startsWith("%PDF")) {
    throw new Error("Invalid PDF file header.");
  }

  const chunks = [extractTextOperators(rawLatin)];
  let pos = 0;
  while (pos < buffer.length) {
    const startIdx = rawLatin.indexOf("stream", pos);
    if (startIdx === -1) break;
    let dataStart = startIdx + 6;
    if (rawLatin[dataStart] === "\r" && rawLatin[dataStart + 1] === "\n") dataStart += 2;
    else if (rawLatin[dataStart] === "\n") dataStart += 1;

    const endIdx = rawLatin.indexOf("endstream", dataStart);
    if (endIdx === -1) break;

    const slice = buffer.subarray(dataStart, endIdx);
    try {
      const inflated = zlib.inflateSync(slice).toString("latin1");
      const extracted = extractTextOperators(inflated);
      if (extracted) chunks.push(extracted);
    } catch {
      // Not a zlib stream or unsupported filter; skip cleanly
    }
    pos = endIdx + 9;
  }

  const combined = chunks.join("\n").replace(/\s+/g, " ").trim();
  if (!combined) {
    throw new Error("No selectable text found in PDF (scanned image PDFs are out of scope for v1).");
  }
  return combined;
}

/**
 * Dispatch file extraction based on extension for TXT, DOCX, or PDF up to 10 MB.
 */
export function extractTextFromUpload(filename, buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error("Upload payload must be a binary buffer.");
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error("File exceeds the 10 MB size limit.");
  }

  const ext = String(filename ?? "").toLowerCase().split(".").pop();
  if (ext === "txt" || ext === "md") {
    return buffer.toString("utf8").trim();
  }
  if (ext === "docx") {
    return extractTextFromDocxBuffer(buffer);
  }
  if (ext === "pdf") {
    return extractTextFromPdfBuffer(buffer);
  }
  throw new Error(`Unsupported file type ".${ext}". Allowed: PDF, DOCX, TXT.`);
}
