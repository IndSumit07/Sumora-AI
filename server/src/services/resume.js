import { PDFParse } from "pdf-parse";
import { CONFIG } from "../configs/app.config.js";

export async function resumeSource(req, res) {
  let text = req.body?.resumeText;
  if (req.file) {
    const { buffer, mimetype } = req.file;
    if (mimetype !== "application/pdf" || !buffer.subarray(0, 1024).includes("%PDF-")) {
      res.status(400).json({ message: "Please select a valid PDF." });
      return;
    }
    let parser;
    try {
      parser = new PDFParse({ data: buffer });
      text = (await parser.getText({ pageJoiner: "" })).text;
    } catch {
      text = "";
    } finally {
      await parser?.destroy().catch(() => {});
    }
  }
  if (typeof text !== "string" || !/[\p{L}\p{N}]/u.test(text)) {
    res.status(422).json({ message: "Could not read this resume. Paste the text or choose a searchable PDF." });
    return;
  }
  if (text.trim().length > CONFIG.limits.RESUME_TEXT_MAX) {
    res.status(422).json({ message: `Resume exceeds ${CONFIG.limits.RESUME_TEXT_MAX} characters. Please shorten it and retry.` });
    return;
  }
  return text.trim();
}

// The model may identify headings and relevant lines, never author facts or HTML.
export function renderResume(lines, { headings = [], highlights = [] }) {
  const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const content = lines.map((line, index) => {
    const tag = index === 0 ? "h1" : headings.includes(index) ? "h2" : "p";
    const text = escape(line);
    return `<${tag}>${highlights.includes(index) ? `<strong>${text}</strong>` : text}</${tag}>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font:12pt/1.35 Arial,sans-serif;color:#152135;overflow-wrap:anywhere}
    h1{font-size:19pt;margin:0 0 6pt}h2{font-size:13pt;margin:10pt 0 4pt;border-bottom:1px solid #abbaca}
    h1,h2{break-after:avoid;color:#153c5b}p{margin:2pt 0;white-space:pre-wrap}
    </style></head><body>${content.join("")}</body></html>`;
}
