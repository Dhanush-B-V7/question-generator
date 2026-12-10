import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import {
  evaluateQuizAttempt,
  generateQuizLocally,
  generateQuizWithGemini,
  generateQuizWithOpenAI,
  gradeResponse,
  parseGeminiQuizJson,
  validateGenerationConfig,
} from "../src/core/generator.js";
import { exportQuizToAnki, exportQuizToCsv, exportQuizToPdfBytes } from "../src/core/export.js";
import { extractTextFromUpload, MAX_UPLOAD_BYTES } from "../src/server/extractors.js";
import { buildGoogleOAuthUrl, hasSupabaseConfig } from "../src/core/supabase.js";
import {
  addQuestionFlag,
  addUserAttempt,
  addUserQuiz,
  authenticateEmail,
  authenticateGoogleLocal,
  createAccount,
  listUserAttempts,
  listUserQuizzes,
  removeUserQuiz,
  verifyToken,
} from "../src/server/store.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function buildMinimalZipDocx(xmlText) {
  const fileName = Buffer.from("word/document.xml", "utf8");
  const compressed = zlib.deflateRawSync(Buffer.from(xmlText, "utf8"));
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8); // Deflate
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt16LE(fileName.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, fileName, compressed]);
}

test("validateGenerationConfig enforces source, 5-50 count, and types", () => {
  assert.throws(() => validateGenerationConfig({ count: 10, types: ["Multiple Choice"] }), /Provide study notes/);
  assert.throws(() => validateGenerationConfig({ topic: "Trees", count: 3, types: ["Multiple Choice"] }), /5 and 50/);
  assert.throws(() => validateGenerationConfig({ topic: "Trees", count: 10, types: [] }), /at least one/);

  const valid = validateGenerationConfig({
    topic: "AVL Trees",
    count: 10,
    types: ["Multiple Choice", "True/False"],
    difficulty: "Hard",
  });
  assert.equal(valid.count, 10);
  assert.equal(valid.difficulty, "Hard");
});

test("generateQuizLocally produces requested count across all 4 question types", () => {
  const quiz = generateQuizLocally({
    topic: "DBMS Normalization",
    sourceText: [
      "Database normalization reduces redundancy and avoids update anomalies.",
      "First Normal Form ensures atomic attributes with no repeating groups.",
      "Third Normal Form eliminates transitive dependencies on candidate keys.",
      "Boyce-Codd Normal Form strengthens 3NF so every determinant is a candidate key.",
    ].join(" "),
    count: 8,
    types: ["Multiple Choice", "True/False", "Short Answer", "Fill-in-the-Blank"],
    difficulty: "Medium",
  });
  assert.equal(quiz.questions.length, 8);
  assert.ok(quiz.questions.every((q) => q.prompt && q.answer && q.explanation));

  const topicOnly = generateQuizLocally({
    topic: "Graph Algorithms",
    count: 10,
    types: ["Multiple Choice", "True/False"],
    difficulty: "Medium",
  });
  assert.equal(new Set(topicOnly.questions.map((q) => q.prompt)).size, 10);
});

test("parseGeminiQuizJson and generateQuizWithGemini parse structured output", async () => {
  const sampleJson = JSON.stringify({
    title: "OS Scheduling",
    questions: [
      {
        id: "q1",
        type: "Multiple Choice",
        topicTag: "CPU Scheduling",
        difficulty: "Easy",
        prompt: "Which scheduler prevents starvation with aging?",
        options: ["FCFS", "SJF", "Priority with Aging", "Round Robin"],
        answer: "Priority with Aging",
        explanation: "Aging gradually increases priority of waiting jobs.",
      },
    ],
  });

  const parsed = parseGeminiQuizJson(`\`\`\`json\n${sampleJson}\n\`\`\``);
  assert.equal(parsed.title, "OS Scheduling");
  assert.equal(parsed.questions[0].answer, "Priority with Aging");

  const apiQuiz = await generateQuizWithGemini({
    apiKey: "test-key",
    config: { topic: "OS Scheduling", count: 5, types: ["Multiple Choice"], difficulty: "Easy" },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: sampleJson }] } }] }),
    }),
  });
  assert.equal(apiQuiz.questions.length, 1);

  const openAiQuiz = await generateQuizWithOpenAI({
    apiKey: "test-openai-key",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    config: { topic: "OS Scheduling", count: 5, types: ["Multiple Choice"], difficulty: "Easy" },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: sampleJson } }] }),
    }),
  });
  assert.equal(openAiQuiz.questions[0].prompt, "Which scheduler prevents starvation with aging?");
});

test("gradeResponse and evaluateQuizAttempt compute score and weak topics", () => {
  const questions = [
    { id: "q1", type: "Multiple Choice", topicTag: "SQL", answer: "SELECT", prompt: "Q1", explanation: "E1" },
    { id: "q2", type: "Fill-in-the-Blank", topicTag: "Normalization", answer: "3NF", prompt: "Q2", explanation: "E2" },
  ];
  assert.equal(gradeResponse(questions[0], "select"), true);
  assert.equal(gradeResponse(questions[1], "2NF"), false);

  const report = evaluateQuizAttempt(questions, { q1: "SELECT", q2: "2NF" });
  assert.equal(report.correctCount, 1);
  assert.equal(report.scorePercent, 50);
  assert.equal(report.weakTopics[0].topic, "Normalization");
  assert.equal(report.missedQuestions.length, 1);
});

test("exportQuizToCsv, exportQuizToAnki, and exportQuizToPdfBytes format outputs cleanly", () => {
  const quiz = {
    title: "Sample",
    difficulty: "Easy",
    questions: [
      {
        type: "True/False",
        difficulty: "Easy",
        topicTag: "TCP",
        prompt: "TCP is connection-oriented.",
        options: ["True", "False"],
        answer: "True",
        explanation: "TCP performs a three-way handshake.",
      },
    ],
  };
  assert.match(exportQuizToCsv(quiz), /"TCP is connection-oriented\."/);
  assert.match(exportQuizToAnki(quiz), /\tTrue — TCP performs a three-way handshake\.\t/);
  const pdfBytes = exportQuizToPdfBytes(quiz);
  assert.equal(Buffer.from(pdfBytes.slice(0, 5)).toString("latin1"), "%PDF-");
});

test("extractTextFromUpload parses TXT, DOCX, PDF, and rejects >10MB", () => {
  assert.equal(extractTextFromUpload("notes.txt", Buffer.from("Hello notes", "utf8")), "Hello notes");

  const docxBuf = buildMinimalZipDocx("<w:document><w:body><w:p><w:r><w:t>Docx Study Text</w:t></w:r></w:p></w:body></w:document>");
  assert.equal(extractTextFromUpload("lecture.docx", docxBuf), "Docx Study Text");

  const pdfBuf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Length 25 >>\nstream\nBT (PDF Study Text) Tj ET\nendstream\nendobj\n%%EOF", "latin1");
  assert.equal(extractTextFromUpload("slides.pdf", pdfBuf), "PDF Study Text");

  const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
  assert.throws(() => extractTextFromUpload("huge.txt", oversized), /10 MB/);
});

test("Supabase helpers validate config and build Google OAuth URL", () => {
  assert.equal(hasSupabaseConfig({ url: "https://xyz.supabase.co/", anonKey: "abc" }), true);
  assert.equal(hasSupabaseConfig({ url: "", anonKey: "abc" }), false);
  assert.equal(
    buildGoogleOAuthUrl({ url: "https://xyz.supabase.co/" }, "http://localhost:3000"),
    "https://xyz.supabase.co/auth/v1/authorize?provider=google&redirect_to=http%3A%2F%2Flocalhost%3A3000"
  );
});

test("Local auth and user library CRUD work end-to-end", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "quizforge-store-"));
  const dbPath = path.join(tmpDir, "db.json");

  try {
    const signup = await createAccount({ name: "Dev", email: "dev@example.com", password: "secret123" }, dbPath);
    assert.ok(verifyToken(signup.access_token));
    assert.equal(signup.user.email, "dev@example.com");

    await assert.rejects(() => createAccount({ email: "dev@example.com", password: "secret123" }, dbPath), /already exists/);
    await assert.rejects(() => authenticateEmail({ email: "dev@example.com", password: "wrong" }, dbPath), /Invalid email/);

    const signin = await authenticateEmail({ email: "dev@example.com", password: "secret123" }, dbPath);
    assert.equal(signin.user.id, signup.user.id);

    const gAuth = await authenticateGoogleLocal({ email: "google.student@gmail.com", name: "Google Student" }, dbPath);
    assert.equal(gAuth.user.provider, "google");

    await addUserQuiz(signin.user.id, { id: "s1", title: "DBMS Set", questions: [{ id: "q1" }] }, dbPath);
    assert.equal((await listUserQuizzes(signin.user.id, dbPath)).length, 1);

    await addUserAttempt(signin.user.id, { quizTitle: "DBMS Set", correctCount: 4, total: 5, scorePercent: 80 }, dbPath);
    assert.equal((await listUserAttempts(signin.user.id, dbPath)).length, 1);

    await addQuestionFlag(signin.user.id, { quizTitle: "DBMS Set", questionId: "q1", prompt: "Q1", reason: "Unclear" }, dbPath);
    await removeUserQuiz(signin.user.id, "s1", dbPath);
    assert.equal((await listUserQuizzes(signin.user.id, dbPath)).length, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
