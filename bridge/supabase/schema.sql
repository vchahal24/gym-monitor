-- GymTracker cloud history (Supabase). Paste the whole file into the SQL editor and run it.
-- Safe to run again: tables, indexes, policies and the publication are only added when missing.
-- The bridge writes with the service-role key (bypasses RLS). The website reads with the public anon key.

-- ---------------- TABLES ----------------

-- every packet the bridge accepted as a state change, boot or rejoin (bridge/data/gym.db events)
create table if not exists public.state_events (
    id         bigint generated always as identity primary key,
    machine_id text        not null,
    state      text        not null,
    ts         timestamptz not null,
    dynamic_mg integer,
    boot_id    text,
    revision   integer,
    xbee       text,
    reason     text,
    -- one row per packet, so re-uploads after a retry or a restart change nothing
    constraint state_events_packet unique nulls not distinct (machine_id, boot_id, revision)
);

-- online, offline and sensor_error spells (bridge/data/gym.db intervals). "end" is null while one is still open.
-- online spells tell "node offline" apart from "bridge not running", and give the recorded hours
create table if not exists public.offline_intervals (
    id         bigint generated always as identity primary key,
    machine_id text        not null,
    kind       text        not null check (kind in ('online', 'offline', 'sensor_error')),
    start      timestamptz not null,
    "end"      timestamptz,
    constraint offline_intervals_spell unique (machine_id, kind, start)
);

-- one row per real machine, the bridge refreshes it at most every 5 s while heartbeats arrive
create table if not exists public.nodes (
    machine_id            text primary key,
    last_heartbeat        timestamptz,
    state                 text,
    dynamic_g             real,
    profile               text,
    firmware_warning      text,
    coordinator_connected boolean     not null default false,
    motion                jsonb,  -- the bridge's /api/config (timings from motion.h)
    machine               jsonb,  -- the bridge's /api/machines entry for this node
    updated_at            timestamptz not null default now()
);

create index if not exists state_events_machine_ts on public.state_events (machine_id, ts);
create index if not exists offline_intervals_machine_start on public.offline_intervals (machine_id, start);

-- updated_at is the database's own clock, whatever the laptop's says
create or replace function public.nodes_touch() returns trigger language plpgsql as $$
begin
    new.updated_at := now();
    return new;
end $$;

drop trigger if exists nodes_touch on public.nodes;
create trigger nodes_touch before insert or update on public.nodes
    for each row execute function public.nodes_touch();

-- ---------------- ACCESS ----------------

-- RLS on with only a SELECT policy: anon can read, nobody but the service role can write
alter table public.state_events      enable row level security;
alter table public.offline_intervals enable row level security;
alter table public.nodes             enable row level security;

revoke insert, update, delete, truncate on public.state_events, public.offline_intervals, public.nodes from anon, authenticated;
grant select on public.state_events, public.offline_intervals, public.nodes to anon;

drop policy if exists "anon reads state_events" on public.state_events;
create policy "anon reads state_events" on public.state_events for select to anon using (true);
drop policy if exists "anon reads offline_intervals" on public.offline_intervals;
create policy "anon reads offline_intervals" on public.offline_intervals for select to anon using (true);
drop policy if exists "anon reads nodes" on public.nodes;
create policy "anon reads nodes" on public.nodes for select to anon using (true);

-- ---------------- REALTIME ----------------

-- the website follows new events and node updates live
do $$
declare
    t text;
begin
    foreach t in array array['state_events', 'nodes'] loop
        if not exists (select 1 from pg_publication_tables
                       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
            execute format('alter publication supabase_realtime add table public.%I', t);
        end if;
    end loop;
end $$;
