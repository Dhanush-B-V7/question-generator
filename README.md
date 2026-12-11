# QuizForge — Practice Question Generator Website

[Open QuizForge](https://practice-quiz-gen.vercel.app/)

## Project Description

**QuizForge** is a zero-dependency web application built from the **Practice Question Generator PRD** that converts study notes, topic prompts, or uploaded files (`PDF`, `DOCX`, `TXT` up to 10 MB) into customizable practice quizzes with instant grading, step-by-step explanations, weak-topic analytics, and printable/CSV/Anki exports.

## Technologies Used

- **Frontend:** Semantic HTML5 (`<dialog>`, `<progress>`, accessible `role="tablist"` / `hidden="until-found"`), Modern CSS3 (`color-scheme: light dark`, `light-dark()`, CSS Grid, print worksheet stylesheet), Vanilla JavaScript (ES Modules)
- **Backend & File Parsing:** Zero-dependency Node.js (`node:http`, `node:zlib`, `node:test`, `node:assert/strict`) handling `/api/extract-text` (`.txt`, `.docx`, `.pdf` up to 10 MB) with IP rate limiting
- **AI Generation:** Google AI Studio Gemini REST API (`gemini-3.8-flash`, `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-2.5-flash-lite`) with strict JSON grounding + built-in offline study-note parser fallback
- **Auth & Database:** Supabase REST Auth (Email/Password + Google OAuth) & PostgreSQL (`supabase/schema.sql` with RLS) + Guest Mode (up to 2 local sets)

## Features

- **Flexible Input Sources:** Paste study notes, enter a topic prompt, or upload `.pdf`, `.docx`, or `.txt` files (up to 10 MB).
- **Generation Controls:** Configure `5–50` questions, difficulty (`Easy`, `Medium`, `Hard`), optional timer, and question types (`Multiple Choice`, `True/False`, `Short Answer`, `Fill-in-the-Blank`).
- **Interactive Practice Mode:** Native `<progress>` bar, clickable question navigator pills, optional countdown timer, instant answer checking with explanations, and a **Flag Question** workflow.
- **Review & Analytics:** End-of-quiz score summary, topic accuracy breakdown, recent attempt history, and one-click **Retry Incorrect**.
- **Study View & Export:** Full answer key view, one-click **Download PDF** worksheet (`exportQuizToPdfBytes`), **Print**, **Export CSV**, and **Export Anki** (`.txt` TSV).
- **Accounts & Cloud Sync:** Built-in Sign In / Create Account / Google Sign-In (`node:crypto` scrypt + HMAC tokens) works immediately out of the box, with Guest Mode capped at 2 sets and optional Supabase PostgreSQL + Google OAuth sync when configured in Settings.

## Execution Instructions

### 1. Run Automated Tests

```bash
npm test
```

### 2. Start the Application

```bash
npm start
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### 3. Optional: Configure Gemini API & Supabase

1. Run [supabase/schema.sql](supabase/schema.sql) in your Supabase project's SQL Editor to create `quiz_sets` and `question_flags` with Row-Level Security.
2. In the app, click **API & Theme Settings** and enter your **Gemini API Key** (from Google AI Studio) and/or **Supabase Project URL + Anon Key**.
3. Even without API keys, you can click **Insert Sample Notes** and **Generate Practice Questions** immediately using the built-in offline grounded generator.
