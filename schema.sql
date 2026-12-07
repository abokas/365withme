-- Запусти целиком в Supabase: SQL Editor -> New query -> Run
create extension if not exists pgcrypto;

create table pairs (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  created_at timestamptz default now()
);
create table members (
  tg_id bigint primary key,
  pair_id uuid not null references pairs(id) on delete cascade,
  name text,
  created_at timestamptz default now()
);
create table plans (
  id uuid primary key default gen_random_uuid(),
  pair_id uuid not null references pairs(id) on delete cascade,
  title text not null check (char_length(title) <= 80),
  date date not null,
  time text default '',
  by_tg bigint,
  done boolean default false,
  created_at timestamptz default now()
);
create index plans_pair_date on plans(pair_id, date);
create table events (
  pair_id uuid primary key references pairs(id) on delete cascade,
  kind text not null,
  by_tg bigint,
  ts bigint not null
);

-- RLS включён и политик нет: напрямую из браузера к таблицам не достучаться.
-- Все запросы идут через серверную функцию api, которая проверяет подпись Телеграма.
alter table pairs   enable row level security;
alter table members enable row level security;
alter table plans   enable row level security;
alter table events  enable row level security;
