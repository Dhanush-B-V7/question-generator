import { DEFAULT_GEMINI_MODEL, DEFAULT_OPENAI_MODEL } from "../src/core/generator.js";

export default function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "Method Not Allowed" });
    return;
  }
  res.status(200).json({
    serverGeminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    serverOpenAIConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
    geminiModel: process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
    openaiModel: process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
    supabaseUrl: process.env.SUPABASE_URL?.trim() || "",
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY?.trim() || "",
  });
}
