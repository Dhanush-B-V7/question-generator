import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  generateQuizWithGemini,
  generateQuizWithOpenAI,
} from "../src/core/generator.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method Not Allowed" });
    return;
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const provider =
      body.provider || (process.env.GEMINI_API_KEY ? "gemini" : process.env.OPENAI_API_KEY ? "openai" : "");
    const config = body.config || {};

    if (provider === "gemini") {
      const apiKey = body.apiKey || process.env.GEMINI_API_KEY || "";
      const model = body.model || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
      const quiz = await generateQuizWithGemini({ apiKey, model, config });
      res.status(200).json({ ...quiz, sourceMode: `Gemini (${model})` });
      return;
    }

    if (provider === "openai") {
      const apiKey = body.apiKey || process.env.OPENAI_API_KEY || "";
      const model = body.model || process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;
      const baseUrl = body.baseUrl || process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL;
      const quiz = await generateQuizWithOpenAI({ apiKey, model, baseUrl, config });
      res.status(200).json({ ...quiz, sourceMode: `External LLM (${model})` });
      return;
    }

    res.status(400).json({ error: "No external LLM API key configured." });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}
