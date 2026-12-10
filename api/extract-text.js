import { extractTextFromUpload, MAX_UPLOAD_BYTES } from "../src/server/extractors.js";

export default function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method Not Allowed" });
    return;
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const buffer = Buffer.from(String(body.base64 || ""), "base64");
    if (buffer.length > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: "File exceeds the 10 MB size limit." });
      return;
    }
    const text = extractTextFromUpload(body.filename, buffer);
    res.status(200).json({ text, characters: text.length });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}
