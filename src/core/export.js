/**
 * Export quiz questions and answer keys to CSV, Anki-compatible TSV, or downloadable PDF.
 */

function escapeCsvCell(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

export function exportQuizToCsv(quizSet) {
  const header = ["#", "Type", "Difficulty", "Topic", "Question", "Options", "Answer", "Explanation"];
  const rows = quizSet.questions.map((q, idx) => [
    idx + 1,
    q.type,
    q.difficulty,
    q.topicTag,
    q.prompt,
    (q.options || []).join(" | "),
    q.answer,
    q.explanation,
  ]);
  return [header.map(escapeCsvCell).join(","), ...rows.map((r) => r.map(escapeCsvCell).join(","))].join("\n");
}

export function exportQuizToAnki(quizSet) {
  const sanitizeTab = (val) => String(val ?? "").replace(/[\t\r\n]+/g, " ").trim();
  return quizSet.questions
    .map((q) => {
      const opts = q.options?.length ? ` [Options: ${q.options.join(" / ")}]` : "";
      const front = sanitizeTab(`${q.prompt}${opts}`);
      const back = sanitizeTab(`${q.answer} — ${q.explanation}`);
      const tags = sanitizeTab(`${q.type} ${q.difficulty} ${q.topicTag}`).replace(/\s+/g, "_");
      return `${front}\t${back}\t${tags}`;
    })
    .join("\n");
}

function pdfAscii(text) {
  return String(text ?? "")
    .replace(/[^\x20-\x7E]/g, "-")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrapLines(text, maxChars = 84) {
  const words = String(text ?? "").split(/\s+/);
  const out = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars) cur = next;
    else {
      if (cur) out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Generate a clean, multi-page PDF containing all questions and the answer key.
 * @param {{title: string, difficulty?: string, questions: Array}} quizSet
 * @returns {Uint8Array}
 */
export function exportQuizToPdfBytes(quizSet) {
  const W = 612;
  const H = 792;
  const lines = [];

  lines.push({ font: "F2", size: 16, text: quizSet.title || "Practice Question Set" });
  lines.push({ font: "F1", size: 10, text: `${quizSet.questions.length} Questions | Difficulty: ${quizSet.difficulty || "Medium"}` });
  lines.push({ font: "F1", size: 8, text: " " });

  quizSet.questions.forEach((q, idx) => {
    for (const l of wrapLines(`Q${idx + 1} [${q.type}]: ${q.prompt}`, 82)) {
      lines.push({ font: "F2", size: 10, text: l });
    }
    if (q.options?.length) {
      q.options.forEach((opt, oi) => {
        const label = String.fromCharCode(65 + oi);
        for (const l of wrapLines(`   ${label}. ${opt}`, 82)) {
          lines.push({ font: "F1", size: 9, text: l });
        }
      });
    }
    for (const l of wrapLines(`   Answer: ${q.answer}`, 82)) {
      lines.push({ font: "F2", size: 9, text: l });
    }
    for (const l of wrapLines(`   Explanation: ${q.explanation}`, 82)) {
      lines.push({ font: "F1", size: 9, text: l });
    }
    lines.push({ font: "F1", size: 6, text: " " });
  });

  // Paginate lines across portrait pages
  const pages = [];
  let currentCmds = [];
  let y = H - 52;
  for (const item of lines) {
    const step = item.size + 4;
    if (y < 52) {
      pages.push(currentCmds.join("\n"));
      currentCmds = [];
      y = H - 52;
    }
    currentCmds.push(`BT /${item.font} ${item.size} Tf 1 0 0 1 42 ${y} Tm (${pdfAscii(item.text)}) Tj ET`);
    y -= step;
  }
  if (currentCmds.length) pages.push(currentCmds.join("\n"));

  const objs = [
    "",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  const pageIds = [];
  for (const content of pages) {
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const cid = objs.length;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cid} 0 R >>`);
    pageIds.push(objs.length);
  }
  objs[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objs.forEach((body, idx) => {
    offsets.push(pdf.length);
    pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets.slice(1)) {
    pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  return new TextEncoder().encode(pdf);
}
