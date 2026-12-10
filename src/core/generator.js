export const QUESTION_TYPES = Object.freeze([
  "Multiple Choice",
  "True/False",
  "Short Answer",
  "Fill-in-the-Blank",
]);

export const DIFFICULTIES = Object.freeze(["Easy", "Medium", "Hard"]);
export const MAX_GUEST_SETS = 2;
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
export const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

/**
 * Validate quiz generation configuration per PRD (5-50 questions, at least 1 type).
 * @param {{sourceText?: string, topic?: string, count?: number, types?: string[], difficulty?: string}} cfg
 */
export function validateGenerationConfig(cfg) {
  const sourceText = String(cfg?.sourceText ?? "").trim();
  const topic = String(cfg?.topic ?? "").trim();
  const count = Number(cfg?.count ?? 10);
  const types = Array.isArray(cfg?.types) ? cfg.types.filter((t) => QUESTION_TYPES.includes(t)) : [];
  const difficulty = DIFFICULTIES.includes(cfg?.difficulty) ? cfg.difficulty : "Medium";

  if (!sourceText && !topic) {
    throw new Error("Provide study notes, upload a file, or enter a topic prompt.");
  }
  if (!Number.isInteger(count) || count < 5 || count > 50) {
    throw new Error("Question count must be an integer between 5 and 50.");
  }
  if (types.length === 0) {
    throw new Error("Select at least one question type.");
  }

  return { sourceText, topic, count, types, difficulty };
}

export function buildLlmPrompt({ sourceText, topic, count, types, difficulty }) {
  const material = sourceText
    ? `STUDY MATERIAL (strictly ground all questions in this text):\n${sourceText.slice(0, 24000)}`
    : `TOPIC PROMPT:\n${topic}`;

  return [
    "You are an expert educational assessment designer.",
    `Generate exactly ${count} DISTINCT, non-repeating ${difficulty}-difficulty practice questions.`,
    `Allowed question types: ${types.join(", ")}. Distribute types across the allowed list.`,
    "Diversity requirement: Every single question MUST test a different concept, detail, scenario, comparison, or edge case. Never repeat or paraphrase the same question.",
    sourceText
      ? "Strict grounding rule: Base every question strictly on facts present in the STUDY MATERIAL."
      : "Topic coverage rule: Cover varied subtopics, definitions, applications, and tricky edge cases for the TOPIC PROMPT.",
    "Return ONLY valid JSON (no markdown fences) matching this schema:",
    JSON.stringify({
      title: "Short descriptive quiz title",
      questions: [
        {
          id: "q1",
          type: "Multiple Choice | True/False | Short Answer | Fill-in-the-Blank",
          topicTag: "2-3 word subtopic",
          difficulty: "Easy | Medium | Hard",
          prompt: "Unique question text (for Fill-in-the-Blank include ____)",
          options: ["Option A", "Option B", "Option C", "Option D"],
          answer: "Exact correct answer string",
          explanation: "Clear 1-2 sentence explanation",
        },
      ],
    }),
    "",
    "Rules by type:",
    "- Multiple Choice: 4 plausible, distinct options; answer matches one option verbatim.",
    '- True/False: options must be ["True", "False"]; answer is "True" or "False".',
    "- Short Answer: options must be []; concise 2-6 word canonical answer.",
    "- Fill-in-the-Blank: options must be []; prompt contains ____; answer is the missing term.",
    "",
    material,
  ].join("\n");
}

/**
 * Parse structured JSON returned by an external LLM (handling optional ```json fences).
 * @param {string} rawText
 */
export function parseGeminiQuizJson(rawText) {
  let cleaned = String(rawText ?? "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  const parsed = JSON.parse(cleaned);
  if (!parsed || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
    throw new Error("LLM response did not include any questions.");
  }

  return {
    title: String(parsed.title || "Practice Quiz").trim(),
    questions: parsed.questions.map((q, idx) => ({
      id: String(q.id || `q${idx + 1}`),
      type: QUESTION_TYPES.includes(q.type) ? q.type : "Short Answer",
      topicTag: String(q.topicTag || "General").trim(),
      difficulty: DIFFICULTIES.includes(q.difficulty) ? q.difficulty : "Medium",
      prompt: String(q.prompt || "").trim(),
      options: Array.isArray(q.options) ? q.options.map(String) : [],
      answer: String(q.answer ?? "").trim(),
      explanation: String(q.explanation || "Review the source material for details.").trim(),
      flagged: false,
    })),
  };
}

/**
 * Generate diverse questions via Google AI Studio Gemini REST API,
 * retrying transient 503/high-demand errors across fallback Gemini models.
 */
export async function generateQuizWithGemini({ apiKey, model = DEFAULT_GEMINI_MODEL, config, fetchImpl = fetch }) {
  const clean = validateGenerationConfig(config);
  const trimmedKey = String(apiKey ?? "").trim();
  if (!trimmedKey) {
    throw new Error("Missing Gemini API key.");
  }

  const primary = model.trim() || DEFAULT_GEMINI_MODEL;
  const candidates = [
    ...new Set([
      primary,
      "gemini-3.8-flash",
      "gemini-3.7-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash",
      "gemini-3.5-flash-lite",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-flash-latest",
    ]),
  ];
  let lastError = null;

  for (const candidateModel of candidates) {
    const safeModel = encodeURIComponent(candidateModel);
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;

    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": trimmedKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildLlmPrompt(clean) }] }],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 8192,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            required: ["title", "questions"],
            properties: {
              title: { type: "STRING" },
              questions: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  required: ["id", "type", "topicTag", "difficulty", "prompt", "options", "answer", "explanation"],
                  properties: {
                    id: { type: "STRING" },
                    type: { type: "STRING" },
                    topicTag: { type: "STRING" },
                    difficulty: { type: "STRING" },
                    prompt: { type: "STRING" },
                    options: { type: "ARRAY", items: { type: "STRING" } },
                    answer: { type: "STRING" },
                    explanation: { type: "STRING" },
                  },
                },
              },
            },
          },
        },
      }),
    });

    const payload = await response.json().catch(() => ({}));
    if (response.ok) {
      const text = payload?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("\n") || "";
      return parseGeminiQuizJson(text);
    }

    lastError = new Error(payload?.error?.message || `Gemini API error (${response.status})`);
    const retriable = response.status === 503 || response.status === 429 || response.status === 404 || response.status === 400;
    if (!retriable) {
      throw lastError;
    }
  }

  throw lastError;
}

/**
 * Generate diverse questions via OpenAI or any OpenAI-compatible Chat Completions API
 * (OpenAI, Groq, OpenRouter, Together, etc.).
 */
export async function generateQuizWithOpenAI({
  apiKey,
  model = DEFAULT_OPENAI_MODEL,
  baseUrl = DEFAULT_OPENAI_BASE_URL,
  config,
  fetchImpl = fetch,
}) {
  const clean = validateGenerationConfig(config);
  const trimmedKey = String(apiKey ?? "").trim();
  if (!trimmedKey) {
    throw new Error("Missing OpenAI-compatible API key.");
  }

  const cleanBase = String(baseUrl || DEFAULT_OPENAI_BASE_URL).trim().replace(/\/+$/, "");
  const endpoint = `${cleanBase}/chat/completions`;

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${trimmedKey}`,
    },
    body: JSON.stringify({
      model: model.trim() || DEFAULT_OPENAI_MODEL,
      temperature: 0.7,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "You output strictly valid JSON containing distinct educational quiz questions." },
        { role: "user", content: buildLlmPrompt(clean) },
      ],
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.error?.message || `External LLM API error (${response.status})`);
  }

  const text = payload?.choices?.[0]?.message?.content || "";
  return parseGeminiQuizJson(text);
}

/**
 * Deterministic offline fallback generator when no external LLM key is configured.
 * Ensures distinct prompts and varied question angles across items.
 */
export function generateQuizLocally(config) {
  const clean = validateGenerationConfig(config);
  const topicLabel = clean.topic || "Study Material";
  const topicStems = [
    `${topicLabel} relies on structured fundamentals and accurate terminology to solve real problems.`,
    `In ${topicLabel}, analyzing time and space trade-offs prevents performance bottlenecks.`,
    `Core definitions in ${topicLabel} distinguish standard behavior from edge-case failures.`,
    `Applying ${topicLabel} effectively requires validating inputs before processing state changes.`,
    `Comparing alternative approaches in ${topicLabel} reveals when simplicity outweighs complexity.`,
    `Testing boundary conditions in ${topicLabel} uncovers subtle logical errors early.`,
    `Modular organization improves maintainability and clarity across ${topicLabel} workflows.`,
    `Optimization in ${topicLabel} focuses on reducing redundant operations and overhead.`,
    `Practical use cases of ${topicLabel} balance reliability, accuracy, and resource limits.`,
    `Reviewing foundational rules in ${topicLabel} strengthens long-term active recall.`,
  ];

  const rawSentences = clean.sourceText
    ? clean.sourceText
        .split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 20)
    : [];

  const pool = rawSentences.length >= 4 ? rawSentences : [...rawSentences, ...topicStems];

  const stopwords = new Set([
    "about", "above", "after", "again", "could", "every", "first", "found", "great",
    "other", "should", "their", "there", "these", "thing", "think", "those", "through",
    "under", "using", "where", "which", "while", "would", "requires", "between",
  ]);

  const keywordPool = [
    ...new Set(
      pool
        .join(" ")
        .replace(/[^a-zA-Z0-9\s-]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 5 && !stopwords.has(w.toLowerCase()))
    ),
  ];
  const fallbackWords = ["reliability", "modularity", "abstraction", "validation", "throughput", "consistency", "latency", "indexing", "scalability", "accuracy"];
  for (const fw of fallbackWords) {
    if (!keywordPool.includes(fw)) keywordPool.push(fw);
  }

  const usedTargets = new Set();
  const questions = [];

  for (let i = 0; i < clean.count; i += 1) {
    const sentence = pool[i % pool.length];
    const type = clean.types[i % clean.types.length];
    const sentenceWords = sentence
      .replace(/[^a-zA-Z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 5 && !stopwords.has(w.toLowerCase()));

    let targetWord = sentenceWords.find((w) => !usedTargets.has(w.toLowerCase()));
    if (!targetWord) {
      targetWord = sentenceWords[i % Math.max(1, sentenceWords.length)] || keywordPool[i % keywordPool.length];
    }
    usedTargets.add(targetWord.toLowerCase());

    const topicTag = clean.topic ? `${clean.topic.slice(0, 18)} #${(i % 5) + 1}` : targetWord;
    const masked = sentence.replace(new RegExp(`\\b${targetWord}\\b`, "i"), "______");
    const hasMask = masked !== sentence;

    if (type === "Multiple Choice") {
      const distractors = keywordPool.filter((w) => w.toLowerCase() !== targetWord.toLowerCase()).slice(i % 4, (i % 4) + 3);
      while (distractors.length < 3) {
        const extra = fallbackWords[(i + distractors.length) % fallbackWords.length];
        if (extra.toLowerCase() !== targetWord.toLowerCase() && !distractors.includes(extra)) distractors.push(extra);
        else distractors.push(`Term ${distractors.length + 1}`);
      }
      const options = [targetWord, ...distractors];
      const shift = i % 4;
      const rotated = [...options.slice(shift), ...options.slice(0, shift)];
      questions.push({
        id: `q${i + 1}`,
        type,
        topicTag,
        difficulty: clean.difficulty,
        prompt: hasMask
          ? `Q${i + 1}: Which term best completes the statement? "${masked}"`
          : `Q${i + 1}: Which concept is most directly highlighted in "${sentence}"?`,
        options: rotated,
        answer: targetWord,
        explanation: `Grounded statement: "${sentence}"`,
        flagged: false,
      });
    } else if (type === "True/False") {
      const isTrue = i % 2 === 0;
      const swapWord = keywordPool[(i + 4) % keywordPool.length];
      const statement = isTrue || !hasMask
        ? sentence
        : sentence.replace(new RegExp(`\\b${targetWord}\\b`, "i"), swapWord);
      questions.push({
        id: `q${i + 1}`,
        type,
        topicTag,
        difficulty: clean.difficulty,
        prompt: `Q${i + 1} (True/False): ${statement}`,
        options: ["True", "False"],
        answer: isTrue || !hasMask ? "True" : "False",
        explanation: isTrue || !hasMask
          ? `True — matches: "${sentence}"`
          : `False — the original text states "${targetWord}", not "${swapWord}".`,
        flagged: false,
      });
    } else if (type === "Fill-in-the-Blank") {
      const blanked = sentence.replace(new RegExp(`\\b${targetWord}\\b`, "i"), "____");
      questions.push({
        id: `q${i + 1}`,
        type,
        topicTag,
        difficulty: clean.difficulty,
        prompt: blanked.includes("____") ? `Q${i + 1}: ${blanked}` : `Q${i + 1}: Fill in the blank for ${topicLabel}: ____ (${sentence})`,
        options: [],
        answer: targetWord,
        explanation: `Missing term "${targetWord}" comes from: "${sentence}"`,
        flagged: false,
      });
    } else {
      questions.push({
        id: `q${i + 1}`,
        type: "Short Answer",
        topicTag,
        difficulty: clean.difficulty,
        prompt: hasMask
          ? `Q${i + 1}: Name the key term replaced by ______ in: "${masked}"`
          : `Q${i + 1}: Identify the key term in "${sentence}"`,
        options: [],
        answer: targetWord,
        explanation: `Expected term: "${targetWord}" based on "${sentence}"`,
        flagged: false,
      });
    }
  }

  return {
    title: clean.topic ? `${clean.topic} Practice Set` : "Study Notes Practice Set",
    questions,
  };
}

/**
 * Grade a single user response against a question's canonical answer.
 */
export function gradeResponse(question, userAnswer) {
  const actual = String(userAnswer ?? "").trim().toLowerCase();
  const expected = String(question?.answer ?? "").trim().toLowerCase();
  if (!actual) return false;
  if (question.type === "Multiple Choice" || question.type === "True/False") {
    return actual === expected;
  }
  return actual === expected || (expected.length >= 4 && actual.includes(expected));
}

/**
 * Compute end-of-quiz analytics including overall score and weak-topic breakdown.
 */
export function evaluateQuizAttempt(questions, responses) {
  let correctCount = 0;
  const topicStats = new Map();
  const missedQuestions = [];

  for (const q of questions) {
    const userAnswer = responses[q.id] ?? "";
    const isCorrect = gradeResponse(q, userAnswer);
    if (isCorrect) correctCount += 1;
    else missedQuestions.push({ ...q, userAnswer });

    const tag = q.topicTag || "General";
    const prev = topicStats.get(tag) || { topic: tag, total: 0, correct: 0 };
    prev.total += 1;
    if (isCorrect) prev.correct += 1;
    topicStats.set(tag, prev);
  }

  const total = questions.length;
  const scorePercent = total > 0 ? Math.round((correctCount / total) * 100) : 0;
  const topicBreakdown = [...topicStats.values()]
    .map((t) => ({
      ...t,
      accuracy: Math.round((t.correct / t.total) * 100),
    }))
    .sort((a, b) => a.accuracy - b.accuracy);

  return {
    total,
    correctCount,
    scorePercent,
    topicBreakdown,
    weakTopics: topicBreakdown.filter((t) => t.accuracy < 70),
    missedQuestions,
  };
}
