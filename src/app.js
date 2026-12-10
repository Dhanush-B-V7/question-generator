import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  evaluateQuizAttempt,
  generateQuizLocally,
  generateQuizWithGemini,
  generateQuizWithOpenAI,
  gradeResponse,
  MAX_GUEST_SETS,
} from "./core/generator.js";
import { exportQuizToAnki, exportQuizToCsv, exportQuizToPdfBytes } from "./core/export.js";
import {
  buildGoogleOAuthUrl,
  deleteUserQuizSet,
  fetchUserQuizSets,
  hasSupabaseConfig,
  saveQuestionFlag,
  saveUserQuizSet,
  signInWithEmail,
  signUpWithEmail,
} from "./core/supabase.js";

const KEYS = {
  llmProvider: "quizforge-llm-provider",
  geminiKey: "quizforge-gemini-key",
  geminiModel: "quizforge-gemini-model",
  openaiKey: "quizforge-openai-key",
  openaiBaseUrl: "quizforge-openai-base-url",
  openaiModel: "quizforge-openai-model",
  supabaseUrl: "quizforge-supabase-url",
  supabaseAnon: "quizforge-supabase-anon",
  session: "quizforge-session-v2",
  guestSets: "quizforge-guest-sets-v1",
  guestAttempts: "quizforge-guest-attempts-v1",
  flags: "quizforge-local-flags",
  theme: "quizforge-theme",
};

const SAMPLE_TEMPLATES = {
  dbms: {
    topic: "Database Normalization & Indexing",
    notes: [
      "Database normalization organizes relational tables to minimize data redundancy and update anomalies.",
      "First Normal Form (1NF) requires atomic column values with no repeating groups.",
      "Second Normal Form (2NF) removes partial dependencies on composite primary keys.",
      "Third Normal Form (3NF) eliminates transitive dependencies between non-key attributes.",
      "Boyce-Codd Normal Form (BCNF) requires every determinant to be a candidate key.",
      "B-Tree indexes accelerate range queries and equality lookups by keeping keys sorted in balanced trees.",
    ].join("\n"),
  },
  dsa: {
    topic: "Data Structures & Algorithms",
    notes: [
      "A Binary Search Tree maintains left child values smaller than the parent and right child values greater than the parent.",
      "AVL trees are self-balancing binary search trees that keep height logarithmic through rotations.",
      "Hash tables provide average constant-time lookup by mapping keys to array buckets using a hash function.",
      "Breadth-First Search explores graph nodes level by level using a queue data structure.",
      "Dijkstra's algorithm finds shortest paths in weighted graphs with non-negative edge weights.",
    ].join("\n"),
  },
  os: {
    topic: "Operating Systems Concepts",
    notes: [
      "A process is an executing program with its own isolated virtual address space, whereas threads share process memory.",
      "Round Robin CPU scheduling assigns each ready process a fixed time quantum to guarantee fairness.",
      "Deadlock occurs when mutual exclusion, hold and wait, no preemption, and circular wait hold simultaneously.",
      "Virtual memory uses paging and a translation lookaside buffer (TLB) to map virtual addresses to physical frames.",
    ].join("\n"),
  },
  cn: {
    topic: "Computer Networks & TCP/IP",
    notes: [
      "TCP provides reliable, connection-oriented byte streams using a three-way handshake and acknowledgments.",
      "UDP is a connectionless transport protocol suited for low-latency streaming and DNS lookups.",
      "HTTP is a stateless application-layer protocol running over TCP or QUIC for web communication.",
      "Domain Name System (DNS) resolves human-readable hostnames into IPv4 or IPv6 network addresses.",
    ].join("\n"),
  },
};

const state = {
  currentQuiz: null,
  currentIndex: 0,
  responses: {},
  checkedMap: {},
  timerSecondsLeft: 0,
  timerHandle: null,
  authMode: "signin",
  guestSets: loadJson(KEYS.guestSets, []),
  guestAttempts: loadJson(KEYS.guestAttempts, []),
  accountSets: [],
  accountAttempts: [],
  session: loadJson(KEYS.session, null),
  serverLlmStatus: { serverGeminiConfigured: false, serverOpenAIConfigured: false },
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage errors
  }
}

function getStorageString(key, fallback = "") {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function setStorageString(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function getSettings() {
  const storedModel = getStorageString(KEYS.geminiModel, DEFAULT_GEMINI_MODEL);
  const geminiModel = !storedModel || storedModel === "gemini-2.0-flash" ? DEFAULT_GEMINI_MODEL : storedModel;
  return {
    llmProvider: getStorageString(KEYS.llmProvider, "gemini") || "gemini",
    geminiKey: getStorageString(KEYS.geminiKey),
    geminiModel,
    openaiKey: getStorageString(KEYS.openaiKey),
    openaiBaseUrl: getStorageString(KEYS.openaiBaseUrl, DEFAULT_OPENAI_BASE_URL) || DEFAULT_OPENAI_BASE_URL,
    openaiModel: getStorageString(KEYS.openaiModel, DEFAULT_OPENAI_MODEL) || DEFAULT_OPENAI_MODEL,
    supabaseUrl: getStorageString(KEYS.supabaseUrl) || state.serverLlmStatus.supabaseUrl || "",
    supabaseAnon: getStorageString(KEYS.supabaseAnon) || state.serverLlmStatus.supabaseAnonKey || "",
  };
}

function isSupabaseCloudSession() {
  return state.session?.authProvider === "supabase";
}

function captureOAuthHash() {
  if (!window.location.hash.includes("access_token=")) return;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const accessToken = params.get("access_token");
  if (accessToken) {
    state.session = {
      access_token: accessToken,
      authProvider: "supabase",
      user: { email: params.get("email") || "Google User", id: params.get("user_id") || "" },
    };
    saveJson(KEYS.session, state.session);
    history.replaceState(null, "", window.location.pathname);
  }
}

// Tabs
const tabs = [...document.querySelectorAll('.tablist [role="tab"]')];
const panels = [...document.querySelectorAll('.tabs [role="tabpanel"]')];

function selectTab(targetTab) {
  for (const tab of tabs) {
    const selected = tab === targetTab;
    tab.setAttribute("aria-selected", String(selected));
    tab.toggleAttribute("focusgroupstart", selected);
  }
  for (const panel of panels) {
    const matches = panel.getAttribute("aria-labelledby") === targetTab.id;
    if (matches) {
      panel.removeAttribute("hidden");
      panel.setAttribute("tabindex", "0");
    } else {
      panel.setAttribute("hidden", "until-found");
      panel.removeAttribute("tabindex");
    }
  }
}

for (const tab of tabs) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (e) => {
    const idx = tabs.indexOf(tab);
    if (e.key === "ArrowRight") {
      const next = tabs[(idx + 1) % tabs.length];
      next.focus();
      selectTab(next);
    } else if (e.key === "ArrowLeft") {
      const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
      prev.focus();
      selectTab(prev);
    }
  });
}

document.querySelector(".tabs").addEventListener("beforematch", (e) => {
  const panel = e.target.closest('[role="tabpanel"]');
  if (!panel) return;
  const matchingTab = document.getElementById(panel.getAttribute("aria-labelledby"));
  if (matchingTab) selectTab(matchingTab);
});

// Elements
const generateForm = document.getElementById("generate-form");
const topicInput = document.getElementById("topic-input");
const sourceFileInput = document.getElementById("source-file");
const fileStatus = document.getElementById("file-status");
const sourceNotesInput = document.getElementById("source-notes");
const notesWordCount = document.getElementById("notes-word-count");
const countRange = document.getElementById("question-count");
const countReadout = document.getElementById("count-readout");
const difficultySelect = document.getElementById("difficulty-select");
const timerSelect = document.getElementById("timer-select");
const generateError = document.getElementById("generate-error");
const generateBtn = document.getElementById("generate-btn");
const genProgressBox = document.getElementById("generation-progress-box");

const practiceEmpty = document.getElementById("practice-empty");
const practiceActive = document.getElementById("practice-active");
const practiceSummary = document.getElementById("practice-summary");
const practiceTitle = document.getElementById("practice-quiz-title");
const practiceProgressText = document.getElementById("practice-progress-text");
const quizProgress = document.getElementById("quiz-progress");
const questionNavPills = document.getElementById("question-nav-pills");
const timerReadout = document.getElementById("timer-readout");
const questionStage = document.getElementById("question-stage");
const prevQuestionBtn = document.getElementById("prev-question-btn");
const checkAnswerBtn = document.getElementById("check-answer-btn");
const nextQuestionBtn = document.getElementById("next-question-btn");
const finishQuizBtn = document.getElementById("finish-quiz-btn");
const flagQuestionBtn = document.getElementById("flag-question-btn");

const summaryScore = document.getElementById("summary-score");
const summaryPercent = document.getElementById("summary-percent");
const summaryWeak = document.getElementById("summary-weak");
const topicBreakdownList = document.getElementById("topic-breakdown-list");
const missedReviewList = document.getElementById("missed-review-list");
const retryIncorrectBtn = document.getElementById("retry-incorrect-btn");
const retakeAllBtn = document.getElementById("retake-all-btn");

const studyTitle = document.getElementById("study-title");
const studySubtitle = document.getElementById("study-subtitle");
const studyList = document.getElementById("study-list");
const saveCurrentSetBtn = document.getElementById("save-current-set-btn");
const saveDuringPracticeBtn = document.getElementById("save-during-practice-btn");

const libraryGrid = document.getElementById("library-grid");
const librarySubtitle = document.getElementById("library-subtitle");
const attemptsList = document.getElementById("attempts-list");
const authStatusPill = document.getElementById("auth-status-pill");
const openAuthBtn = document.getElementById("open-auth-btn");
const signOutBtn = document.getElementById("sign-out-btn");

const authDialog = document.getElementById("auth-dialog");
const authForm = document.getElementById("auth-form");
const authDialogTitle = document.getElementById("auth-dialog-title");
const modeSigninBtn = document.getElementById("mode-signin-btn");
const modeSignupBtn = document.getElementById("mode-signup-btn");
const authBackendNote = document.getElementById("auth-backend-note");
const authNameField = document.getElementById("auth-name-field");
const authNameInput = document.getElementById("auth-name");
const authEmailInput = document.getElementById("auth-email");
const authPasswordInput = document.getElementById("auth-password");
const togglePasswordBtn = document.getElementById("toggle-password-btn");
const authSubmitBtn = document.getElementById("auth-submit-btn");
const authError = document.getElementById("auth-error");

const settingsDialog = document.getElementById("settings-dialog");
const settingsForm = document.getElementById("settings-form");
const llmProviderSelect = document.getElementById("llm-provider-select");
const geminiSettingsFields = document.getElementById("gemini-settings-fields");
const openaiSettingsFields = document.getElementById("openai-settings-fields");
const geminiKeyInput = document.getElementById("gemini-key-input");
const geminiModelSelect = document.getElementById("gemini-model-select");
const openaiKeyInput = document.getElementById("openai-key-input");
const openaiBaseInput = document.getElementById("openai-base-input");
const openaiModelInput = document.getElementById("openai-model-input");
const supabaseUrlInput = document.getElementById("supabase-url-input");
const supabaseAnonInput = document.getElementById("supabase-anon-input");
const systemThemeLabel = document.getElementById("system-theme-label");
const llmStatusBanner = document.getElementById("llm-status-banner");
const quickConnectLlmBtn = document.getElementById("quick-connect-llm-btn");

const flagDialog = document.getElementById("flag-dialog");
const flagForm = document.getElementById("flag-form");
const flagReasonSelect = document.getElementById("flag-reason");
const statusAnnouncer = document.getElementById("status-announcer");

function announce(msg) {
  statusAnnouncer.textContent = "";
  setTimeout(() => { statusAnnouncer.textContent = msg; }, 40);
}

function updateWordCount() {
  const words = sourceNotesInput.value.trim() ? sourceNotesInput.value.trim().split(/\s+/).length : 0;
  notesWordCount.textContent = `${words} word${words === 1 ? "" : "s"}`;
}

sourceNotesInput.addEventListener("input", updateWordCount);

for (const btn of document.querySelectorAll(".sample-topic-btn")) {
  btn.addEventListener("click", () => {
    const sample = SAMPLE_TEMPLATES[btn.dataset.sample];
    if (!sample) return;
    topicInput.value = sample.topic;
    sourceNotesInput.value = sample.notes;
    document.getElementById("notes-details").open = true;
    updateWordCount();
    announce(`Loaded sample notes for ${sample.topic}.`);
  });
}

sourceFileInput.addEventListener("change", async () => {
  const file = sourceFileInput.files?.[0];
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    fileStatus.textContent = "File exceeds the 10 MB upload limit.";
    sourceFileInput.value = "";
    return;
  }

  fileStatus.textContent = `Reading ${file.name}...`;
  try {
    if (/\.(txt|md)$/i.test(file.name)) {
      sourceNotesInput.value = await file.text();
      updateWordCount();
      fileStatus.textContent = `Loaded ${sourceNotesInput.value.length} characters from ${file.name}.`;
      return;
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }

    const res = await fetch("/api/extract-text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, base64: btoa(binary) }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Extraction failed.");
    sourceNotesInput.value = data.text;
    updateWordCount();
    fileStatus.textContent = `Extracted ${data.characters} characters from ${file.name}.`;
  } catch (err) {
    fileStatus.textContent = `Upload error: ${err.message}`;
  }
});

countRange.addEventListener("input", () => {
  countReadout.textContent = countRange.value;
});

function stopTimer() {
  if (state.timerHandle) {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
  }
}

function startTimer(minutes) {
  stopTimer();
  if (!minutes || minutes <= 0) {
    timerReadout.hidden = true;
    return;
  }
  state.timerSecondsLeft = minutes * 60;
  timerReadout.hidden = false;
  const renderClock = () => {
    const mins = Math.floor(state.timerSecondsLeft / 60);
    const secs = state.timerSecondsLeft % 60;
    timerReadout.textContent = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  };
  renderClock();
  state.timerHandle = setInterval(() => {
    state.timerSecondsLeft -= 1;
    renderClock();
    if (state.timerSecondsLeft <= 0) {
      stopTimer();
      showSummaryView();
    }
  }, 1000);
}

function renderQuestionNavigator() {
  const quiz = state.currentQuiz;
  questionNavPills.textContent = "";
  if (!quiz) return;

  quiz.questions.forEach((q, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "q-pill";
    btn.textContent = String(idx + 1);
    btn.setAttribute("aria-label", `Go to question ${idx + 1}`);
    if (idx === state.currentIndex) btn.classList.add("is-current");
    if (String(state.responses[q.id] ?? "").trim() !== "") btn.classList.add("is-answered");
    if (q.flagged) btn.classList.add("is-flagged");
    btn.addEventListener("click", () => {
      state.currentIndex = idx;
      renderCurrentQuestion();
    });
    questionNavPills.append(btn);
  });
}

function startPracticeSession(quiz, timerMinutes = Number(timerSelect.value)) {
  state.currentQuiz = quiz;
  state.currentIndex = 0;
  state.responses = {};
  state.checkedMap = {};
  practiceEmpty.hidden = true;
  practiceSummary.hidden = true;
  practiceActive.hidden = false;
  startTimer(timerMinutes);
  renderCurrentQuestion();
  renderStudyView();
}

function renderCurrentQuestion() {
  const quiz = state.currentQuiz;
  if (!quiz || !quiz.questions.length) return;
  const q = quiz.questions[state.currentIndex];
  const total = quiz.questions.length;

  practiceTitle.textContent = quiz.title;
  practiceProgressText.textContent = `Question ${state.currentIndex + 1} of ${total} • Engine: ${quiz.sourceMode || "Local"}`;
  quizProgress.max = total;
  quizProgress.value = state.currentIndex + 1;
  renderQuestionNavigator();

  questionStage.textContent = "";
  const badges = document.createElement("div");
  badges.className = "question-badges";
  for (const label of [q.type, q.difficulty, q.topicTag, q.flagged ? "Flagged" : ""]) {
    if (!label) continue;
    const span = document.createElement("span");
    span.className = "tag";
    span.textContent = label;
    badges.append(span);
  }

  const promptEl = document.createElement("p");
  promptEl.className = "question-prompt";
  promptEl.textContent = q.prompt;
  questionStage.append(badges, promptEl);

  const savedVal = state.responses[q.id] ?? "";
  if (q.options && q.options.length > 0) {
    const stack = document.createElement("div");
    stack.className = "options-stack";
    for (const option of q.options) {
      const label = document.createElement("label");
      label.className = "option-choice";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = `answer_${q.id}`;
      radio.value = option;
      radio.checked = savedVal === option;
      radio.addEventListener("change", () => {
        state.responses[q.id] = option;
        renderQuestionNavigator();
      });
      const text = document.createElement("span");
      text.textContent = option;
      label.append(radio, text);
      stack.append(label);
    }
    questionStage.append(stack);
  } else {
    const field = document.createElement("div");
    field.className = "field";
    const label = document.createElement("label");
    label.htmlFor = "free-answer-input";
    label.textContent = "Your Answer";
    const input = document.createElement("input");
    input.type = "text";
    input.id = "free-answer-input";
    input.value = savedVal;
    input.placeholder = "Type your answer...";
    input.addEventListener("input", () => {
      state.responses[q.id] = input.value;
      renderQuestionNavigator();
    });
    field.append(label, input);
    questionStage.append(field);
  }

  if (state.checkedMap[q.id]) {
    const correct = gradeResponse(q, state.responses[q.id]);
    const box = document.createElement("div");
    box.className = `feedback-banner ${correct ? "is-correct" : "is-wrong"}`;
    const verdict = document.createElement("strong");
    verdict.textContent = correct ? "Correct!" : `Incorrect — Answer: ${q.answer}`;
    const exp = document.createElement("p");
    exp.textContent = q.explanation;
    box.append(verdict, exp);
    questionStage.append(box);
  }

  prevQuestionBtn.disabled = state.currentIndex === 0;
  const isLast = state.currentIndex === total - 1;
  nextQuestionBtn.hidden = isLast;
  finishQuizBtn.hidden = !isLast;
}

prevQuestionBtn.addEventListener("click", () => {
  if (state.currentIndex > 0) {
    state.currentIndex -= 1;
    renderCurrentQuestion();
  }
});

nextQuestionBtn.addEventListener("click", () => {
  if (state.currentQuiz && state.currentIndex < state.currentQuiz.questions.length - 1) {
    state.currentIndex += 1;
    renderCurrentQuestion();
  }
});

checkAnswerBtn.addEventListener("click", () => {
  if (!state.currentQuiz) return;
  const q = state.currentQuiz.questions[state.currentIndex];
  state.checkedMap[q.id] = true;
  renderCurrentQuestion();
});

async function recordAttempt(report) {
  const entry = {
    id: `att_${Date.now()}`,
    quizTitle: state.currentQuiz.title,
    correctCount: report.correctCount,
    total: report.total,
    scorePercent: report.scorePercent,
    weakTopics: report.weakTopics.map((w) => w.topic),
    createdAt: new Date().toISOString(),
  };

  if (state.session?.access_token && !isSupabaseCloudSession()) {
    try {
      const res = await fetch("/api/attempts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${state.session.access_token}`,
        },
        body: JSON.stringify(entry),
      });
      if (res.ok) {
        const saved = await res.json();
        state.accountAttempts.unshift(saved);
        renderAttempts();
        return;
      }
    } catch {
      // Fallback to local
    }
  }

  state.guestAttempts = [entry, ...state.guestAttempts].slice(0, 15);
  saveJson(KEYS.guestAttempts, state.guestAttempts);
  renderAttempts();
}

function showSummaryView() {
  stopTimer();
  const quiz = state.currentQuiz;
  if (!quiz) return;
  const report = evaluateQuizAttempt(quiz.questions, state.responses);
  recordAttempt(report);

  practiceActive.hidden = true;
  practiceSummary.hidden = false;
  summaryScore.textContent = `${report.correctCount} / ${report.total}`;
  summaryPercent.textContent = `${report.scorePercent}%`;
  summaryWeak.textContent = report.weakTopics.length
    ? report.weakTopics.map((w) => `${w.topic} (${w.accuracy}%)`).join(", ")
    : "None — great mastery!";

  topicBreakdownList.textContent = "";
  for (const item of report.topicBreakdown) {
    const li = document.createElement("li");
    li.className = "breakdown-item";
    const meta = document.createElement("div");
    meta.className = "breakdown-meta";
    const left = document.createElement("span");
    left.textContent = item.topic;
    const right = document.createElement("span");
    right.textContent = `${item.correct}/${item.total} (${item.accuracy}%)`;
    meta.append(left, right);
    const bar = document.createElement("progress");
    bar.max = 100;
    bar.value = item.accuracy;
    bar.setAttribute("aria-label", `${item.topic} accuracy`);
    li.append(meta, bar);
    topicBreakdownList.append(li);
  }

  missedReviewList.textContent = "";
  for (const q of quiz.questions) {
    const userAns = state.responses[q.id] || "(No answer)";
    const ok = gradeResponse(q, userAns);
    const card = document.createElement("article");
    card.className = "study-item";
    const heading = document.createElement("strong");
    heading.textContent = `${ok ? "✓" : "✕"} ${q.prompt}`;
    const ansLine = document.createElement("p");
    ansLine.textContent = `Your answer: ${userAns} | Correct answer: ${q.answer}`;
    const expLine = document.createElement("p");
    expLine.className = "muted-text";
    expLine.textContent = q.explanation;
    card.append(heading, ansLine, expLine);
    missedReviewList.append(card);
  }

  retryIncorrectBtn.disabled = report.missedQuestions.length === 0;
}

finishQuizBtn.addEventListener("click", showSummaryView);

retryIncorrectBtn.addEventListener("click", () => {
  if (!state.currentQuiz) return;
  const report = evaluateQuizAttempt(state.currentQuiz.questions, state.responses);
  if (report.missedQuestions.length === 0) return;
  startPracticeSession({
    ...state.currentQuiz,
    title: `${state.currentQuiz.title} (Retry Missed)`,
    questions: report.missedQuestions.map((q) => ({ ...q })),
  }, 0);
});

retakeAllBtn.addEventListener("click", () => {
  if (state.currentQuiz) startPracticeSession(state.currentQuiz);
});

function renderStudyView() {
  const quiz = state.currentQuiz;
  studyList.textContent = "";
  if (!quiz) {
    studyTitle.textContent = "Study & Answer Key View";
    studySubtitle.textContent = "Generate or select a quiz set to inspect all questions, answers, and explanations.";
    return;
  }

  studyTitle.textContent = `${quiz.title} — Answer Key`;
  studySubtitle.textContent = `${quiz.questions.length} questions • Difficulty: ${quiz.difficulty}`;

  quiz.questions.forEach((q, idx) => {
    const card = document.createElement("article");
    card.className = "study-item";
    const title = document.createElement("p");
    const strong = document.createElement("strong");
    strong.textContent = `Q${idx + 1} [${q.type} • ${q.topicTag}]: ${q.prompt}`;
    title.append(strong);
    card.append(title);

    if (q.options?.length) {
      const opts = document.createElement("p");
      opts.className = "muted-text";
      opts.textContent = `Options: ${q.options.join(" | ")}`;
      card.append(opts);
    }

    const ans = document.createElement("p");
    ans.textContent = `Answer: ${q.answer}`;
    const exp = document.createElement("p");
    exp.className = "muted-text";
    exp.textContent = `Explanation: ${q.explanation}`;
    card.append(ans, exp);
    studyList.append(card);
  });
}

generateForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  generateError.hidden = true;

  const selectedTypes = [...generateForm.querySelectorAll('input[name="types"]:checked')].map((el) => el.value);
  const config = {
    topic: topicInput.value,
    sourceText: sourceNotesInput.value,
    count: Number(countRange.value),
    types: selectedTypes,
    difficulty: difficultySelect.value,
  };

  generateBtn.disabled = true;
  genProgressBox.hidden = false;
  try {
    const s = getSettings();
    let result;
    let modeLabel = "Offline Grounded Parser";

    if (s.llmProvider === "gemini" && s.geminiKey) {
      result = await generateQuizWithGemini({ apiKey: s.geminiKey, model: s.geminiModel, config });
      modeLabel = `Gemini (${s.geminiModel})`;
    } else if (s.llmProvider === "openai" && s.openaiKey) {
      result = await generateQuizWithOpenAI({
        apiKey: s.openaiKey,
        model: s.openaiModel,
        baseUrl: s.openaiBaseUrl,
        config,
      });
      modeLabel = `External LLM (${s.openaiModel})`;
    } else if (state.serverLlmStatus.serverGeminiConfigured || state.serverLlmStatus.serverOpenAIConfigured) {
      const serverProvider = state.serverLlmStatus.serverGeminiConfigured ? "gemini" : "openai";
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: serverProvider, config }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "External LLM generation failed.");
      result = data;
      modeLabel = data.sourceMode || "Server External LLM";
    } else {
      result = generateQuizLocally(config);
    }

    const quizSet = {
      id: `set_${Date.now()}`,
      title: result.title,
      difficulty: config.difficulty,
      createdAt: new Date().toISOString(),
      questions: result.questions,
      sourceMode: modeLabel,
    };

    startPracticeSession(quizSet, Number(timerSelect.value));
    selectTab(document.getElementById("tab-practice"));
    announce(`Generated ${quizSet.questions.length} questions using ${modeLabel}.`);
  } catch (err) {
    generateError.textContent = err.message;
    generateError.hidden = false;
  } finally {
    generateBtn.disabled = false;
    genProgressBox.hidden = true;
  }
});

function updateAuthUi() {
  const isSignedIn = Boolean(state.session?.access_token);
  if (isSignedIn) {
    const label = state.session.user?.name || state.session.user?.email || "User";
    const providerTag = isSupabaseCloudSession() ? "Supabase" : "Account";
    authStatusPill.textContent = `${providerTag}: ${label}`;
    openAuthBtn.hidden = true;
    signOutBtn.hidden = false;
    librarySubtitle.textContent = isSupabaseCloudSession()
      ? "Cloud-synced library via Supabase PostgreSQL."
      : "Signed-in account library (unlimited quiz sets & attempt history).";
  } else {
    authStatusPill.textContent = `Guest Mode (${state.guestSets.length} / ${MAX_GUEST_SETS} sets)`;
    openAuthBtn.hidden = false;
    signOutBtn.hidden = true;
    librarySubtitle.textContent = `Guest mode stores up to ${MAX_GUEST_SETS} sets locally. Sign in or create an account for unlimited sets.`;
  }
}

function renderAttempts() {
  const list = state.session?.access_token && !isSupabaseCloudSession()
    ? state.accountAttempts
    : state.guestAttempts;

  attemptsList.textContent = "";
  if (!list.length) {
    const p = document.createElement("p");
    p.className = "muted-text";
    p.textContent = "Complete a practice quiz to record score analytics here.";
    attemptsList.append(p);
    return;
  }

  for (const att of list) {
    const card = document.createElement("article");
    card.className = "study-item";
    const title = document.createElement("strong");
    title.textContent = `${att.quizTitle} — ${att.scorePercent}% (${att.correctCount}/${att.total})`;
    const meta = document.createElement("p");
    meta.className = "muted-text";
    const weakText = att.weakTopics?.length ? `Weak topics: ${att.weakTopics.join(", ")}` : "All topics >= 70%";
    meta.textContent = `${new Date(att.createdAt).toLocaleString()} • ${weakText}`;
    card.append(title, meta);
    attemptsList.append(card);
  }
}

function renderLibrary() {
  updateAuthUi();
  const sets = state.session?.access_token ? state.accountSets : state.guestSets;
  libraryGrid.textContent = "";

  if (!sets.length) {
    const p = document.createElement("p");
    p.className = "muted-text";
    p.textContent = "No saved quiz sets yet. Generate a quiz and click Save Set or Save to Library.";
    libraryGrid.append(p);
  } else {
    for (const set of sets) {
      const card = document.createElement("article");
      card.className = "library-card";
      const h3 = document.createElement("h3");
      h3.textContent = set.title;
      const meta = document.createElement("p");
      meta.className = "muted-text";
      meta.textContent = `${set.questions?.length || 0} questions • ${set.difficulty || "Medium"}`;

      const actions = document.createElement("div");
      actions.className = "library-actions";

      const practiceBtn = document.createElement("button");
      practiceBtn.type = "button";
      practiceBtn.className = "btn btn-primary";
      practiceBtn.textContent = "Practice";
      practiceBtn.addEventListener("click", () => {
        startPracticeSession(set, 0);
        selectTab(document.getElementById("tab-practice"));
      });

      const studyBtn = document.createElement("button");
      studyBtn.type = "button";
      studyBtn.className = "btn btn-secondary";
      studyBtn.textContent = "Answer Key";
      studyBtn.addEventListener("click", () => {
        state.currentQuiz = set;
        renderStudyView();
        selectTab(document.getElementById("tab-study"));
      });

      actions.append(practiceBtn, studyBtn);
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-danger";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        const s = getSettings();
        if (state.session?.access_token && isSupabaseCloudSession()) {
          await deleteUserQuizSet({ url: s.supabaseUrl, anonKey: s.supabaseAnon }, state.session.access_token, set.id).catch(() => {});
          state.accountSets = state.accountSets.filter((x) => x.id !== set.id);
        } else if (state.session?.access_token) {
          await fetch(`/api/quizzes/${encodeURIComponent(set.id)}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${state.session.access_token}` },
          }).catch(() => {});
          state.accountSets = state.accountSets.filter((x) => x.id !== set.id);
        } else {
          state.guestSets = state.guestSets.filter((x) => x.id !== set.id);
          saveJson(KEYS.guestSets, state.guestSets);
        }
        renderLibrary();
      });
      actions.append(delBtn);

      card.append(h3, meta, actions);
      libraryGrid.append(card);
    }
  }
  renderAttempts();
}

async function saveCurrentQuizToLibrary() {
  if (!state.currentQuiz) return;
  const settings = getSettings();
  const supaCfg = { url: settings.supabaseUrl, anonKey: settings.supabaseAnon };

  if (state.session?.access_token && isSupabaseCloudSession() && hasSupabaseConfig(supaCfg)) {
    try {
      const saved = await saveUserQuizSet(supaCfg, state.session.access_token, state.session.user?.id, state.currentQuiz);
      state.accountSets = [saved, ...state.accountSets];
      renderLibrary();
      announce("Saved quiz set to Supabase cloud library.");
    } catch (err) {
      announce(`Cloud save failed: ${err.message}`);
    }
    return;
  }

  if (state.session?.access_token) {
    try {
      const res = await fetch("/api/quizzes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${state.session.access_token}`,
        },
        body: JSON.stringify(state.currentQuiz),
      });
      const saved = await res.json();
      if (!res.ok) throw new Error(saved.error || "Save failed.");
      state.accountSets = [saved, ...state.accountSets.filter((s) => s.id !== saved.id)];
      renderLibrary();
      announce("Saved quiz set to your account library.");
    } catch (err) {
      announce(`Save failed: ${err.message}`);
    }
    return;
  }

  if (state.guestSets.length >= MAX_GUEST_SETS && !state.guestSets.some((s) => s.id === state.currentQuiz.id)) {
    setAuthMode("signup");
    authError.textContent = `Guest mode is limited to ${MAX_GUEST_SETS} saved sets. Create a free account or sign in to save unlimited sets.`;
    authError.hidden = false;
    openAuthModal();
    return;
  }

  state.guestSets = [state.currentQuiz, ...state.guestSets.filter((s) => s.id !== state.currentQuiz.id)].slice(0, MAX_GUEST_SETS);
  saveJson(KEYS.guestSets, state.guestSets);
  renderLibrary();
  announce("Saved quiz set to local guest library.");
}

saveCurrentSetBtn.addEventListener("click", saveCurrentQuizToLibrary);
saveDuringPracticeBtn.addEventListener("click", saveCurrentQuizToLibrary);

// Exports
function downloadBlob(filename, data, mimeType) {
  const blob = new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

document.getElementById("print-worksheet-btn").addEventListener("click", () => window.print());
document.getElementById("download-pdf-btn").addEventListener("click", () => {
  if (state.currentQuiz) downloadBlob("quizforge-worksheet.pdf", exportQuizToPdfBytes(state.currentQuiz), "application/pdf");
});
document.getElementById("export-csv-btn").addEventListener("click", () => {
  if (state.currentQuiz) downloadBlob("quizforge-questions.csv", exportQuizToCsv(state.currentQuiz), "text/csv;charset=utf-8");
});
document.getElementById("export-anki-btn").addEventListener("click", () => {
  if (state.currentQuiz) downloadBlob("quizforge-anki.txt", exportQuizToAnki(state.currentQuiz), "text/plain;charset=utf-8");
});

// Flagging
flagQuestionBtn.addEventListener("click", () => {
  if (state.currentQuiz) flagDialog.showModal();
});

flagForm.addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "flag" || !state.currentQuiz) return;
  const q = state.currentQuiz.questions[state.currentIndex];
  q.flagged = true;
  renderCurrentQuestion();

  const settings = getSettings();
  const supaCfg = { url: settings.supabaseUrl, anonKey: settings.supabaseAnon };
  const flagRecord = {
    quizTitle: state.currentQuiz.title,
    questionId: q.id,
    prompt: q.prompt,
    reason: flagReasonSelect.value,
  };

  if (state.session?.access_token && isSupabaseCloudSession() && hasSupabaseConfig(supaCfg)) {
    saveQuestionFlag(supaCfg, state.session.access_token, state.session.user?.id, flagRecord).catch(() => {});
  } else {
    fetch("/api/flags", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(state.session?.access_token ? { Authorization: `Bearer ${state.session.access_token}` } : {}),
      },
      body: JSON.stringify(flagRecord),
    }).catch(() => {});
  }
  announce("Question flagged for review.");
});

// Auth Dialog (works locally AND via Supabase)
function setAuthMode(mode) {
  state.authMode = mode;
  const isSignup = mode === "signup";
  modeSigninBtn.setAttribute("aria-pressed", String(!isSignup));
  modeSignupBtn.setAttribute("aria-pressed", String(isSignup));
  authNameField.hidden = !isSignup;
  authDialogTitle.textContent = isSignup ? "Create Your QuizForge Account" : "Sign In to QuizForge";
  authSubmitBtn.textContent = isSignup ? "Create Account" : "Sign In";
  authPasswordInput.autocomplete = isSignup ? "new-password" : "current-password";
}

modeSigninBtn.addEventListener("click", () => setAuthMode("signin"));
modeSignupBtn.addEventListener("click", () => setAuthMode("signup"));

togglePasswordBtn.addEventListener("click", () => {
  const show = authPasswordInput.type === "password";
  authPasswordInput.type = show ? "text" : "password";
  togglePasswordBtn.setAttribute("aria-pressed", String(show));
  togglePasswordBtn.textContent = show ? "Hide" : "Show";
});

function openAuthModal() {
  const settings = getSettings();
  const hasSupa = hasSupabaseConfig({ url: settings.supabaseUrl, anonKey: settings.supabaseAnon });
  authBackendNote.textContent = hasSupa
    ? "Connected to Supabase Cloud Auth."
    : "Using built-in local account database (add Supabase keys in Settings anytime for cloud sync).";
  authDialog.showModal();
}

openAuthBtn.addEventListener("click", () => {
  authError.hidden = true;
  setAuthMode("signin");
  openAuthModal();
});

signOutBtn.addEventListener("click", () => {
  state.session = null;
  state.accountSets = [];
  state.accountAttempts = [];
  setStorageString(KEYS.session, "");
  renderLibrary();
  announce("Signed out.");
});

async function refreshLibraryData() {
  const settings = getSettings();
  const supaCfg = { url: settings.supabaseUrl, anonKey: settings.supabaseAnon };
  if (state.session?.access_token) {
    if (isSupabaseCloudSession() && hasSupabaseConfig(supaCfg)) {
      try {
        state.accountSets = await fetchUserQuizSets(supaCfg, state.session.access_token);
      } catch {
        // Ignore transient network errors
      }
    } else {
      try {
        const [qRes, aRes] = await Promise.all([
          fetch("/api/quizzes", { headers: { Authorization: `Bearer ${state.session.access_token}` } }),
          fetch("/api/attempts", { headers: { Authorization: `Bearer ${state.session.access_token}` } }),
        ]);
        if (qRes.ok) state.accountSets = (await qRes.json()).items || [];
        if (aRes.ok) state.accountAttempts = (await aRes.json()).items || [];
        if (qRes.status === 401) {
          state.session = null;
          setStorageString(KEYS.session, "");
        }
      } catch {
        // Ignore offline errors
      }
    }
  }
  renderLibrary();
}

document.getElementById("refresh-library-btn").addEventListener("click", refreshLibraryData);

authForm.addEventListener("submit", async (e) => {
  if (e.submitter?.value === "cancel") return;
  e.preventDefault();
  authError.hidden = true;

  const email = authEmailInput.value.trim();
  const password = authPasswordInput.value;
  const name = authNameInput.value.trim();

  if (!email || password.length < 6) {
    authError.textContent = "Enter a valid email and a password of at least 6 characters.";
    authError.hidden = false;
    return;
  }

  const settings = getSettings();
  const supaCfg = { url: settings.supabaseUrl, anonKey: settings.supabaseAnon };
  const useSupabase = hasSupabaseConfig(supaCfg);

  try {
    let sessionRes;
    if (useSupabase) {
      sessionRes =
        state.authMode === "signup"
          ? await signUpWithEmail(supaCfg, email, password)
          : await signInWithEmail(supaCfg, email, password);
      if (!sessionRes.access_token) {
        authError.textContent = "Account created! Please check your email to confirm, then sign in.";
        authError.hidden = false;
        return;
      }
      sessionRes.authProvider = "supabase";
    } else {
      const endpoint = state.authMode === "signup" ? "/api/auth/signup" : "/api/auth/signin";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Authentication failed.");
      sessionRes = { ...data, authProvider: "local" };
    }

    state.session = sessionRes;
    saveJson(KEYS.session, sessionRes);
    authForm.reset();
    authDialog.close("ok");
    await refreshLibraryData();
    announce(`Signed in as ${sessionRes.user?.email || email}.`);
  } catch (err) {
    authError.textContent = err.message;
    authError.hidden = false;
  }
});

document.getElementById("auth-google-btn").addEventListener("click", async () => {
  const settings = getSettings();
  const supaCfg = { url: settings.supabaseUrl, anonKey: settings.supabaseAnon };
  if (hasSupabaseConfig(supaCfg)) {
    window.location.href = buildGoogleOAuthUrl(supaCfg, window.location.href);
    return;
  }

  try {
    const email = authEmailInput.value.trim() || "devendran.student@gmail.com";
    const res = await fetch("/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: email.split("@")[0] }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Google local sign-in failed.");
    state.session = { ...data, authProvider: "local" };
    saveJson(KEYS.session, state.session);
    authDialog.close("ok");
    await refreshLibraryData();
    announce(`Signed in with Google account (${email}).`);
  } catch (err) {
    authError.textContent = err.message;
    authError.hidden = false;
  }
});

// Settings & Theme
function toggleProviderFields(provider) {
  const isOpenAi = provider === "openai";
  geminiSettingsFields.hidden = isOpenAi;
  openaiSettingsFields.hidden = !isOpenAi;
}

function updateLlmStatusBanner() {
  const s = getSettings();
  const hasClientGemini = s.llmProvider === "gemini" && Boolean(s.geminiKey);
  const hasClientOpenAI = s.llmProvider === "openai" && Boolean(s.openaiKey);
  const hasServer = state.serverLlmStatus.serverGeminiConfigured || state.serverLlmStatus.serverOpenAIConfigured;

  if (hasClientGemini) {
    llmStatusBanner.textContent = `Connected: Google Gemini (${s.geminiModel})`;
    llmStatusBanner.className = "status-banner is-connected";
  } else if (hasClientOpenAI) {
    llmStatusBanner.textContent = `Connected: External LLM (${s.openaiModel})`;
    llmStatusBanner.className = "status-banner is-connected";
  } else if (hasServer) {
    const label = state.serverLlmStatus.serverGeminiConfigured
      ? `Server Gemini (${state.serverLlmStatus.geminiModel})`
      : `Server OpenAI (${state.serverLlmStatus.openaiModel})`;
    llmStatusBanner.textContent = `Connected via .env: ${label}`;
    llmStatusBanner.className = "status-banner is-connected";
  } else {
    llmStatusBanner.textContent = "Offline Mode: Add a Gemini, OpenAI, or Groq API key for rich non-repeating AI questions.";
    llmStatusBanner.className = "status-banner is-offline";
  }
}

async function fetchLlmStatus() {
  try {
    const res = await fetch("/api/llm-status");
    if (res.ok) state.serverLlmStatus = await res.json();
  } catch {
    // Ignore offline status check failure
  }
  updateLlmStatusBanner();
  await refreshLibraryData();
}

function openSettingsModal() {
  const s = getSettings();
  llmProviderSelect.value = s.llmProvider;
  toggleProviderFields(s.llmProvider);
  geminiKeyInput.value = s.geminiKey;
  geminiModelSelect.value = s.geminiModel;
  openaiKeyInput.value = s.openaiKey;
  openaiBaseInput.value = s.openaiBaseUrl;
  openaiModelInput.value = s.openaiModel;
  supabaseUrlInput.value = s.supabaseUrl;
  supabaseAnonInput.value = s.supabaseAnon;
  const savedTheme = getStorageString(KEYS.theme, "system") || "system";
  const radio = settingsForm.querySelector(`input[name="theme"][value="${savedTheme}"]`);
  if (radio) radio.checked = true;
  updateSystemThemeLabel();
  settingsDialog.showModal();
}

function updateSystemThemeLabel() {
  const current = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  systemThemeLabel.textContent = `System (Currently ${current})`;
}

llmProviderSelect.addEventListener("change", () => toggleProviderFields(llmProviderSelect.value));
document.getElementById("open-settings-btn").addEventListener("click", openSettingsModal);
quickConnectLlmBtn.addEventListener("click", openSettingsModal);

settingsForm.addEventListener("submit", (e) => {
  if (e.submitter?.value !== "save") return;
  setStorageString(KEYS.llmProvider, llmProviderSelect.value);
  setStorageString(KEYS.geminiKey, geminiKeyInput.value.trim());
  setStorageString(KEYS.geminiModel, geminiModelSelect.value);
  setStorageString(KEYS.openaiKey, openaiKeyInput.value.trim());
  setStorageString(KEYS.openaiBaseUrl, openaiBaseInput.value.trim() || DEFAULT_OPENAI_BASE_URL);
  setStorageString(KEYS.openaiModel, openaiModelInput.value.trim() || DEFAULT_OPENAI_MODEL);
  setStorageString(KEYS.supabaseUrl, supabaseUrlInput.value.trim());
  setStorageString(KEYS.supabaseAnon, supabaseAnonInput.value.trim());
  const theme = settingsForm.querySelector('input[name="theme"]:checked')?.value || "system";
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (theme === "light" || theme === "dark") {
    setStorageString(KEYS.theme, theme);
    meta.content = theme;
  } else {
    setStorageString(KEYS.theme, "");
    meta.content = "light dark";
  }
  updateLlmStatusBanner();
  announce("Settings saved.");
});

for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("close", () => { dialog.returnValue = ""; });
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    let pressedOutside = false;
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dialog.addEventListener("pointerdown", (e) => { pressedOutside = outside(e); });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && outside(e)) dialog.close("cancel");
    });
  }
}

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", updateSystemThemeLabel);

captureOAuthHash();
fetchLlmStatus();
