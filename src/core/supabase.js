/**
 * Lightweight zero-dependency Supabase Auth & PostgREST client.
 * Requires user-configured Supabase Project URL and Anon Key.
 */

export function normalizeSupabaseUrl(url) {
  return String(url ?? "")
    .trim()
    .replace(/\/rest\/v1\/?$/i, "")
    .replace(/\/+$/, "");
}

export function hasSupabaseConfig(cfg) {
  return Boolean(normalizeSupabaseUrl(cfg?.url) && String(cfg?.anonKey ?? "").trim());
}

function authHeaders(cfg, accessToken) {
  const key = String(cfg.anonKey).trim();
  const headers = {
    "Content-Type": "application/json",
    apikey: key,
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  } else if (key.startsWith("eyJ")) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export async function signUpWithEmail(cfg, email, password, fetchImpl = fetch) {
  const base = normalizeSupabaseUrl(cfg.url);
  const res = await fetchImpl(`${base}/auth/v1/signup`, {
    method: "POST",
    headers: authHeaders(cfg),
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.msg || data.error_description || "Supabase sign-up failed.");
  }
  return data;
}

export async function signInWithEmail(cfg, email, password, fetchImpl = fetch) {
  const base = normalizeSupabaseUrl(cfg.url);
  const res = await fetchImpl(`${base}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: authHeaders(cfg),
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error_description || data.msg || "Invalid email or password.");
  }
  return data;
}

export function buildGoogleOAuthUrl(cfg, redirectTo) {
  const base = normalizeSupabaseUrl(cfg.url);
  const params = new URLSearchParams({
    provider: "google",
    redirect_to: redirectTo,
  });
  return `${base}/auth/v1/authorize?${params.toString()}`;
}

export async function fetchUserQuizSets(cfg, accessToken, fetchImpl = fetch) {
  const base = normalizeSupabaseUrl(cfg.url);
  const res = await fetchImpl(`${base}/rest/v1/quiz_sets?select=*&order=created_at.desc`, {
    headers: authHeaders(cfg, accessToken),
  });
  const data = await res.json().catch(() => []);
  if (!res.ok) {
    throw new Error(data.message || "Could not load quiz sets from Supabase.");
  }
  return data;
}

export async function saveUserQuizSet(cfg, accessToken, userId, quizSet, fetchImpl = fetch) {
  const base = normalizeSupabaseUrl(cfg.url);
  const res = await fetchImpl(`${base}/rest/v1/quiz_sets`, {
    method: "POST",
    headers: {
      ...authHeaders(cfg, accessToken),
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      user_id: userId,
      title: quizSet.title,
      difficulty: quizSet.difficulty,
      questions: quizSet.questions,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || "Could not save quiz set to Supabase.");
  }
  return Array.isArray(data) ? data[0] : data;
}

export async function deleteUserQuizSet(cfg, accessToken, quizId, fetchImpl = fetch) {
  const base = normalizeSupabaseUrl(cfg.url);
  const res = await fetchImpl(`${base}/rest/v1/quiz_sets?id=eq.${encodeURIComponent(quizId)}`, {
    method: "DELETE",
    headers: authHeaders(cfg, accessToken),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || "Could not delete quiz set from Supabase.");
  }
}

export async function saveQuestionFlag(cfg, accessToken, userId, flagRecord, fetchImpl = fetch) {
  const base = normalizeSupabaseUrl(cfg.url);
  const res = await fetchImpl(`${base}/rest/v1/question_flags`, {
    method: "POST",
    headers: authHeaders(cfg, accessToken),
    body: JSON.stringify({
      user_id: userId || null,
      quiz_title: flagRecord.quizTitle,
      question_id: flagRecord.questionId,
      prompt: flagRecord.prompt,
      reason: flagRecord.reason,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || "Could not submit question flag.");
  }
}
