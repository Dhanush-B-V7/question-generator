-- QuizForge Supabase Schema with Row-Level Security (RLS)
-- Run this in your Supabase SQL Editor

create extension if not exists "pgcrypto";

create table if not exists public.quiz_sets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  difficulty text not null check (difficulty in ('Easy', 'Medium', 'Hard')),
  questions jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.quiz_sets enable row level security;

create policy "Users can view own quiz sets"
  on public.quiz_sets for select
  using (auth.uid() = user_id);

create policy "Users can insert own quiz sets"
  on public.quiz_sets for insert
  with check (auth.uid() = user_id);

create policy "Users can delete own quiz sets"
  on public.quiz_sets for delete
  using (auth.uid() = user_id);

create table if not exists public.question_flags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  quiz_title text not null,
  question_id text not null,
  prompt text not null,
  reason text not null,
  created_at timestamptz not null default now()
);

alter table public.question_flags enable row level security;

create policy "Authenticated or anon users can submit flags"
  on public.question_flags for insert
  with check (true);
