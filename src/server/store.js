import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_DB = {
  users: [],
  quizSets: [],
  attempts: [],
  flags: [],
};

const TOKEN_SECRET = process.env.QUIZFORGE_SECRET || crypto.randomBytes(32).toString("hex");

export function resolveDbPath(customPath) {
  if (customPath) return path.resolve(customPath);
  if (process.env.QUIZFORGE_DB) return path.resolve(process.env.QUIZFORGE_DB);
  return path.resolve(process.cwd(), "data", "quizforge-db.json");
}

export async function loadDb(dbPath = resolveDbPath()) {
  try {
    const raw = await fs.readFile(dbPath, "utf8");
    const parsed = JSON.parse(raw);
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      quizSets: Array.isArray(parsed.quizSets) ? parsed.quizSets : [],
      attempts: Array.isArray(parsed.attempts) ? parsed.attempts : [],
      flags: Array.isArray(parsed.flags) ? parsed.flags : [],
    };
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return structuredClone(DEFAULT_DB);
    }
    throw err;
  }
}

export async function saveDb(db, dbPath = resolveDbPath()) {
  await fs.mkdir(path.dirname(dbPath), { recursive: true });
  await fs.writeFile(dbPath, `${JSON.stringify(db, null, 2)}\n`, "utf8");
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const [salt, originalHex] = String(storedHash || "").split(":");
  if (!salt || !originalHex) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, "hex");
  if (candidate.length !== original.length) return false;
  return crypto.timingSafeEqual(candidate, original);
}

export function issueToken(user) {
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      name: user.name,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    }),
    "utf8"
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyToken(token) {
  const [payload, sig] = String(token || "").split(".");
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", TOKEN_SECRET).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data.exp || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function sanitizeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    provider: user.provider || "email",
    createdAt: user.createdAt,
  };
}

export async function createAccount({ name, email, password }, dbPath = resolveDbPath()) {
  const cleanEmail = String(email ?? "").trim().toLowerCase();
  const cleanName = String(name ?? "").trim() || cleanEmail.split("@")[0];
  const cleanPassword = String(password ?? "");

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error("Enter a valid email address.");
  }
  if (cleanPassword.length < 6) {
    throw new Error("Password must be at least 6 characters.");
  }

  const db = await loadDb(dbPath);
  if (db.users.some((u) => u.email === cleanEmail)) {
    throw new Error("An account with this email already exists. Please sign in.");
  }

  const user = {
    id: `usr_${crypto.randomUUID()}`,
    name: cleanName,
    email: cleanEmail,
    provider: "email",
    passwordHash: hashPassword(cleanPassword),
    createdAt: new Date().toISOString(),
  };

  db.users.push(user);
  await saveDb(db, dbPath);

  return {
    access_token: issueToken(user),
    user: sanitizeUser(user),
  };
}

export async function authenticateEmail({ email, password }, dbPath = resolveDbPath()) {
  const cleanEmail = String(email ?? "").trim().toLowerCase();
  const cleanPassword = String(password ?? "");
  const db = await loadDb(dbPath);
  const user = db.users.find((u) => u.email === cleanEmail);

  if (!user || !verifyPassword(cleanPassword, user.passwordHash)) {
    throw new Error("Invalid email or password.");
  }

  return {
    access_token: issueToken(user),
    user: sanitizeUser(user),
  };
}

export async function authenticateGoogleLocal({ email, name }, dbPath = resolveDbPath()) {
  const cleanEmail = String(email ?? "student@gmail.com").trim().toLowerCase();
  const cleanName = String(name ?? "").trim() || "Google Student";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error("Enter a valid Google email address.");
  }

  const db = await loadDb(dbPath);
  let user = db.users.find((u) => u.email === cleanEmail);
  if (!user) {
    user = {
      id: `usr_${crypto.randomUUID()}`,
      name: cleanName,
      email: cleanEmail,
      provider: "google",
      passwordHash: null,
      createdAt: new Date().toISOString(),
    };
    db.users.push(user);
    await saveDb(db, dbPath);
  }

  return {
    access_token: issueToken(user),
    user: sanitizeUser(user),
  };
}

export async function listUserQuizzes(userId, dbPath = resolveDbPath()) {
  const db = await loadDb(dbPath);
  return db.quizSets.filter((q) => q.userId === userId);
}

export async function addUserQuiz(userId, quizSet, dbPath = resolveDbPath()) {
  const db = await loadDb(dbPath);
  const record = {
    id: quizSet.id || `set_${crypto.randomUUID()}`,
    userId,
    title: String(quizSet.title || "Practice Quiz"),
    difficulty: quizSet.difficulty || "Medium",
    questions: Array.isArray(quizSet.questions) ? quizSet.questions : [],
    sourceMode: quizSet.sourceMode || "Local",
    createdAt: quizSet.createdAt || new Date().toISOString(),
  };
  db.quizSets = [record, ...db.quizSets.filter((q) => !(q.userId === userId && q.id === record.id))];
  await saveDb(db, dbPath);
  return record;
}

export async function removeUserQuiz(userId, quizId, dbPath = resolveDbPath()) {
  const db = await loadDb(dbPath);
  const before = db.quizSets.length;
  db.quizSets = db.quizSets.filter((q) => !(q.userId === userId && q.id === quizId));
  if (db.quizSets.length === before) {
    throw new Error("Quiz set not found.");
  }
  await saveDb(db, dbPath);
}

export async function listUserAttempts(userId, dbPath = resolveDbPath()) {
  const db = await loadDb(dbPath);
  return db.attempts.filter((a) => a.userId === userId);
}

export async function addUserAttempt(userId, attempt, dbPath = resolveDbPath()) {
  const db = await loadDb(dbPath);
  const record = {
    id: `att_${crypto.randomUUID()}`,
    userId,
    quizTitle: String(attempt.quizTitle || "Practice Quiz"),
    correctCount: Number(attempt.correctCount) || 0,
    total: Number(attempt.total) || 0,
    scorePercent: Number(attempt.scorePercent) || 0,
    weakTopics: Array.isArray(attempt.weakTopics) ? attempt.weakTopics : [],
    createdAt: new Date().toISOString(),
  };
  db.attempts.unshift(record);
  await saveDb(db, dbPath);
  return record;
}

export async function addQuestionFlag(userId, flagRecord, dbPath = resolveDbPath()) {
  const db = await loadDb(dbPath);
  const record = {
    id: `flg_${crypto.randomUUID()}`,
    userId: userId || null,
    quizTitle: String(flagRecord.quizTitle || ""),
    questionId: String(flagRecord.questionId || ""),
    prompt: String(flagRecord.prompt || ""),
    reason: String(flagRecord.reason || "Unspecified"),
    createdAt: new Date().toISOString(),
  };
  db.flags.unshift(record);
  await saveDb(db, dbPath);
  return record;
}
