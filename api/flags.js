export default function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method Not Allowed" });
    return;
  }
  const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
  res.status(201).json({
    id: `flg_${Date.now()}`,
    quizTitle: String(body.quizTitle || ""),
    questionId: String(body.questionId || ""),
    reason: String(body.reason || "Unspecified"),
    createdAt: new Date().toISOString(),
  });
}
