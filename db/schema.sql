-- The Hiring Desk — candidate, interviewer, and interview pipeline.
-- Run this once in the Supabase SQL Editor (or psql) before deploying.
-- Resume text is never stored by any table in this schema.

create extension if not exists pgcrypto;

create table if not exists public.candidates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null unique,
  role text not null default '',
  score integer check (score is null or (score >= 0 and score <= 100)),
  status text not null default 'selected'
    check (status in ('selected', 'scheduled', 'interviewed', 'rejected')),
  created_at timestamptz not null default now()
);

create table if not exists public.interviewers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  role text not null,
  email text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.interviews (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references public.candidates(id) on delete restrict,
  interviewer_id uuid references public.interviewers(id) on delete set null,
  -- Snapshots keep past interviews readable after an interviewer is deleted.
  interviewer_name text not null,
  interviewer_email text not null,
  interviewer_role text not null default '',
  round text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  send_at timestamptz not null,
  timezone text not null,
  provider text not null default 'google'
    check (provider in ('google', 'jitsi')),
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'cancelled')),
  meet_link text,
  google_event_id text,
  error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint interviews_time_order check (ends_at > starts_at),
  constraint interviews_send_before_start check (send_at <= starts_at)
);

create index if not exists interviews_due_idx
  on public.interviews (send_at)
  where status in ('pending', 'sending');

create index if not exists interviews_interviewer_window_idx
  on public.interviews (interviewer_id, starts_at, ends_at)
  where status <> 'cancelled';

create index if not exists interviews_candidate_window_idx
  on public.interviews (candidate_id, starts_at, ends_at)
  where status <> 'cancelled';

create unique index if not exists interviews_google_event_uidx
  on public.interviews (google_event_id)
  where google_event_id is not null;

-- Server-only access uses DATABASE_URL. RLS is enabled on every table with no
-- public policies, so anon/authenticated Supabase API clients cannot read or
-- write these rows directly.
alter table public.candidates enable row level security;
alter table public.interviewers enable row level security;
alter table public.interviews enable row level security;
