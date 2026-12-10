-- Example schema for rrls. DDL only, no RLS, no seed data.
-- Shape matches the relations in docs/RULES-FORMAT.md and docs/PURPOSE.md.

create extension if not exists pgcrypto;

create type membership_role as enum ('member', 'admin');
create type invoice_status  as enum ('draft', 'sent', 'paid');
create type expense_status  as enum ('pending', 'approved', 'rejected');

create table orgs (
  id   uuid primary key default gen_random_uuid(),
  name text not null
);

create table users (
  id    uuid primary key default gen_random_uuid(),
  email text not null unique
);

create table memberships (
  user_id uuid not null references users (id) on delete cascade,
  org_id  uuid not null references orgs  (id) on delete cascade,
  role    membership_role not null default 'member',
  primary key (user_id, org_id)
);

create table invoices (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs  (id) on delete cascade,
  created_by uuid not null references users (id),
  status     invoice_status not null default 'draft',
  amount     numeric(12, 2) not null default 0
);

create table expenses (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs  (id) on delete cascade,
  submitted_by uuid not null references users (id),
  status       expense_status not null default 'pending',
  amount       numeric(12, 2) not null default 0
);

create table folders (
  id     uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id) on delete cascade,
  name   text not null
);

create table documents (
  id        uuid primary key default gen_random_uuid(),
  folder_id uuid not null references folders (id) on delete cascade,
  title     text not null
);

create table document_shares (
  document_id uuid not null references documents (id) on delete cascade,
  user_id     uuid not null references users     (id) on delete cascade,
  primary key (document_id, user_id)
);
