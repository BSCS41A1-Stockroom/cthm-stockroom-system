begin;
-- Room reservations and the Lab Custodian role.
-- Apply this BEFORE the server code that uses it goes live. Safe to run again.

-- 1. The new role. A Lab Custodian always belongs to one department.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('student','professor','staff','department_head','admin','lab_custodian'));
alter table public.profiles drop constraint if exists profiles_department_role_department_required;
alter table public.profiles add constraint profiles_department_role_department_required
  check (role not in ('staff','department_head','lab_custodian') or department_id is not null) not valid;

-- 2. The requests. Only the server reads and writes them: row security is on and has no rule,
--    so the browser gets nothing.
create table if not exists public.room_reservations (
  id bigint generated always as identity primary key,
  room_id bigint not null references public.laboratory_rooms(id),
  requester_user_id uuid not null references public.profiles(user_id),
  professor_user_id uuid references public.profiles(user_id),
  reservation_date date not null,
  start_time time not null,
  end_time time not null,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 300),
  attendees integer not null check (attendees between 1 and 500),
  status text not null check (status in ('awaiting_professor','awaiting_custodian','approved','rejected','cancelled')),
  professor_approved_at timestamptz,
  decided_by uuid references public.profiles(user_id),
  decided_at timestamptz,
  decision_reason text check (decision_reason is null or char_length(decision_reason) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (start_time < end_time),
  check (status <> 'awaiting_professor' or professor_user_id is not null),
  check (status <> 'approved' or (decided_by is not null and decided_at is not null))
);
create index if not exists room_reservations_room_date_idx on public.room_reservations (room_id, reservation_date);
create index if not exists room_reservations_requester_idx on public.room_reservations (requester_user_id);
create index if not exists room_reservations_professor_idx on public.room_reservations (professor_user_id) where professor_user_id is not null;
alter table public.room_reservations enable row level security;
revoke all on public.room_reservations from anon, authenticated;

-- 3. An approved reservation has exactly one calendar event.
alter table public.calendar_events add column if not exists room_reservation_id bigint
  references public.room_reservations(id) on delete cascade;
create unique index if not exists calendar_events_room_reservation_key on public.calendar_events (room_reservation_id)
  where room_reservation_id is not null;

-- 4. A Lab Custodian works with rooms, not stock. "Restrictive" rules are added on top of the
--    existing ones, which stay as they are for everyone else.
drop policy if exists inventory_hidden_from_lab_custodian on public.inventory;
create policy inventory_hidden_from_lab_custodian on public.inventory as restrictive for select to authenticated
  using ((select public.current_user_role()) is distinct from 'lab_custodian');
drop policy if exists inventory_assets_hidden_from_lab_custodian on public.inventory_assets;
create policy inventory_assets_hidden_from_lab_custodian on public.inventory_assets as restrictive for select to authenticated
  using ((select public.current_user_role()) is distinct from 'lab_custodian');

commit;
