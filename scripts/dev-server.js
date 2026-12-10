import http from "node:http";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  generateQuizWithGemini,
  generateQuizWithOpenAI,
} from "../src/core/generator.js";
import { extractTextFromUpload, MAX_UPLOAD_BYTES } from "../src/server/extractors.js";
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

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT) || 3000;

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, ".env");
  try {
    const raw = fsSync.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {
    // .env is optional
  }
}

loadDotEnv();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
};

const rateBuckets = new Map();
function allowRequest(ip) {
  const now = Date.now();
  const windowMs = 60_000;
  const recent = (rateBuckets.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= 60) return false;
  recent.push(now);
  rateBuckets.set(ip, recent);
  return true;
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req, maxBytes = 14 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error("Request body exceeds maximum upload limit.");
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function getBearerUser(req) {
  const auth = String(req.headers.authorization || "");
  if (!auth.startsWith("Bearer ")) return null;
  return verifyToken(auth.slice(7).trim());
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  const clientIp = req.socket.remoteAddress || "local";

  if (urlPath.startsWith("/api/") && !allowRequest(clientIp)) {
    sendJson(res, 429, { error: "Rate limit exceeded. Please wait a minute." });
    return;
  }

  try {
    if (req.method === "GET" && urlPath === "/api/llm-status") {
      sendJson(res, 200, {
        serverGeminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        serverOpenAIConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
        geminiModel: process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
        openaiModel: process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
        supabaseUrl: process.env.SUPABASE_URL?.trim() || "",
        supabaseAnonKey: process.env.SUPABASE_ANON_KEY?.trim() || "",
      });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/generate") {
      const body = await readJsonBody(req);
      const provider = body.provider || (process.env.GEMINI_API_KEY ? "gemini" : process.env.OPENAI_API_KEY ? "openai" : "");
      const config = body.config || {};

      if (provider === "gemini") {
        const apiKey = body.apiKey || process.env.GEMINI_API_KEY || "";
        const model = body.model || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
        const quiz = await generateQuizWithGemini({ apiKey, model, config });
        sendJson(res, 200, { ...quiz, sourceMode: `Gemini (${model})` });
        return;
      }

      if (provider === "openai") {
        const apiKey = body.apiKey || process.env.OPENAI_API_KEY || "";
        const model = body.model || process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;
        const baseUrl = body.baseUrl || process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL;
        const quiz = await generateQuizWithOpenAI({ apiKey, model, baseUrl, config });
        sendJson(res, 200, { ...quiz, sourceMode: `External LLM (${model})` });
        return;
      }

      sendJson(res, 400, {
        error: "No external LLM API key configured. Add GEMINI_API_KEY or OPENAI_API_KEY in .env or API & Theme Settings.",
      });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/extract-text") {
      const body = await readJsonBody(req);
      const buffer = Buffer.from(String(body.base64 || ""), "base64");
      if (buffer.length > MAX_UPLOAD_BYTES) {
        sendJson(res, 413, { error: "File exceeds the 10 MB size limit." });
        return;
      }
      const text = extractTextFromUpload(body.filename, buffer);
      sendJson(res, 200, { text, characters: text.length });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/auth/signup") {
      const body = await readJsonBody(req);
      const session = await createAccount(body);
      sendJson(res, 201, session);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/auth/signin") {
      const body = await readJsonBody(req);
      const session = await authenticateEmail(body);
      sendJson(res, 200, session);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/auth/google") {
      const body = await readJsonBody(req);
      const session = await authenticateGoogleLocal(body);
      sendJson(res, 200, session);
      return;
    }

    if (req.method === "GET" && urlPath === "/api/auth/me") {
      const user = getBearerUser(req);
      if (!user) {
        sendJson(res, 401, { error: "Not signed in." });
        return;
      }
      sendJson(res, 200, { user: { id: user.sub, email: user.email, name: user.name } });
      return;
    }

    if (urlPath === "/api/quizzes") {
      const user = getBearerUser(req);
      if (!user) {
        sendJson(res, 401, { error: "Sign in required to access cloud/account library." });
        return;
      }
      if (req.method === "GET") {
        sendJson(res, 200, { items: await listUserQuizzes(user.sub) });
        return;
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const saved = await addUserQuiz(user.sub, body);
        sendJson(res, 201, saved);
        return;
      }
    }

    if (req.method === "DELETE" && urlPath.startsWith("/api/quizzes/")) {
      const user = getBearerUser(req);
      if (!user) {
        sendJson(res, 401, { error: "Sign in required." });
        return;
      }
      const quizId = decodeURIComponent(urlPath.slice("/api/quizzes/".length));
      await removeUserQuiz(user.sub, quizId);
      sendJson(res, 200, { deleted: true });
      return;
    }

    if (urlPath === "/api/attempts") {
      const user = getBearerUser(req);
      if (!user) {
        sendJson(res, 401, { error: "Sign in required." });
        return;
      }
      if (req.method === "GET") {
        sendJson(res, 200, { items: await listUserAttempts(user.sub) });
        return;
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const saved = await addUserAttempt(user.sub, body);
        sendJson(res, 201, saved);
        return;
      }
    }

    if (req.method === "POST" && urlPath === "/api/flags") {
      const user = getBearerUser(req);
      const body = await readJsonBody(req);
      const saved = await addQuestionFlag(user?.sub || null, body);
      sendJson(res, 201, saved);
      return;
    }
  } catch (err) {
    sendJson(res, 400, { error: err.message });
    return;
  }

  const relativePath = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const safePath = path.resolve(ROOT_DIR, relativePath);
  if (!safePath.startsWith(ROOT_DIR)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  try {
    const content = await fs.readFile(safePath);
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Internal Server Error");
  }
});

server.listen(PORT, () => {
  console.log(`QuizForge running at http://localhost:${PORT}`);
});
