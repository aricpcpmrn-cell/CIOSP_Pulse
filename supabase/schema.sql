-- ============================================================================
-- CIOSP Pulse — Estrutura de Banco de Dados PostgreSQL / Supabase + PostGIS
-- Modelada a partir do Relatório de Serviço da Central de Atendimento e Despacho
-- Compatível com Supabase (PostgreSQL 15+, PostGIS, Auth + RLS) e Vercel
-- ============================================================================

create extension if not exists "pgcrypto";
create extension if not exists "postgis";

-- 1. Perfis de Usuários (sincronizado automaticamente com auth.users do Supabase)
create table if not exists public.users (
  id serial primary key,
  uid text not null unique,
  email text not null,
  display_name text,
  photo_url text,
  role text not null default 'analyst',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_users_uid on public.users(uid);
create index if not exists idx_users_email on public.users(email);

-- 2. Relatórios de Serviço Policial (cabeçalho, KPIs consolidados e síntese IA)
create table if not exists public.police_reports (
  id serial primary key,
  user_id integer not null references public.users(id) on delete cascade,
  file_name text not null,
  title text not null,
  search_scope text,
  period_start text,
  period_end text,
  issued_by text,
  issued_at text,
  cco_name text,
  rcap_name text,
  total_pages integer not null default 0,
  total_calls integer not null default 0,
  total_occurrences integer not null default 0,
  total_with_dispatch integer not null default 0,
  total_without_dispatch integer not null default 0,
  total_units_dispatched integer not null default 0,
  total_flagrantes integer not null default 0,
  avg_response_minutes real,
  ai_summary text,
  ai_key_insights jsonb,
  ai_critical_highlights jsonb,
  ai_recommendations jsonb,
  ai_model_used text,
  ai_generated_at timestamptz,
  raw_filters jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_police_reports_user_id on public.police_reports(user_id);
create index if not exists idx_police_reports_created_at on public.police_reports(created_at desc);

-- 3. Ocorrências / Chamados Detalhados (com coluna espacial PostGIS WGS84 SRID 4326)
create table if not exists public.report_incidents (
  id serial primary key,
  report_id integer not null references public.police_reports(id) on delete cascade,
  sequence_number integer not null,
  protocol text not null,
  initial_nature text not null,
  final_group text,
  final_nature text,
  caller_name text,
  caller_phone text,
  status text,
  triggered_at text,
  occurrence_at text,
  finished_at text,
  trigger_hour integer,
  duration_minutes integer,
  dispatch_delay_minutes integer,
  address text,
  location_type text,
  latitude real,
  longitude real,
  geom geometry(Point, 4326),
  agency text,
  battalion text,
  dispatched_units jsonb,
  was_dispatched boolean not null default false,
  finalization_category text,
  finalization_reason text,
  finalization_description text,
  narrative text,
  field_report text,
  severity text not null default 'media',
  linked_main_protocol text,
  is_flagrante boolean not null default false
);

-- Garante a coluna geom caso a tabela já exista de versão anterior
alter table public.report_incidents
  add column if not exists geom geometry(Point, 4326);

create index if not exists idx_report_incidents_report_id on public.report_incidents(report_id);
create index if not exists idx_report_incidents_protocol on public.report_incidents(protocol);
create index if not exists idx_report_incidents_battalion on public.report_incidents(battalion);
create index if not exists idx_report_incidents_severity on public.report_incidents(severity);
create index if not exists idx_report_incidents_coords on public.report_incidents(latitude, longitude);
create index if not exists idx_report_incidents_geom on public.report_incidents using gist (geom);

-- Trigger PostGIS: popula geom automaticamente a partir de latitude/longitude (SRID 4326)
create or replace function public.sync_report_incident_geom()
returns trigger
language plpgsql
as $$
begin
  if new.latitude is not null
     and new.longitude is not null
     and new.latitude between -90 and 90
     and new.longitude between -180 and 180
     and abs(new.latitude) > 0.0001
     and abs(new.longitude) > 0.0001 then
    new.geom := ST_SetSRID(ST_MakePoint(new.longitude::double precision, new.latitude::double precision), 4326);
  else
    new.geom := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_report_incident_geom on public.report_incidents;
create trigger trg_sync_report_incident_geom
  before insert or update of latitude, longitude on public.report_incidents
  for each row execute procedure public.sync_report_incident_geom();

-- Backfill seguro de geometrias para registros previamente inseridos
update public.report_incidents
set geom = ST_SetSRID(ST_MakePoint(longitude::double precision, latitude::double precision), 4326)
where geom is null
  and latitude is not null
  and longitude is not null
  and latitude between -90 and 90
  and longitude between -180 and 180;

-- 4. Veículos Catalogados em Ocorrências (roubados, furtados, recuperados)
create table if not exists public.report_vehicles (
  id serial primary key,
  report_id integer not null references public.police_reports(id) on delete cascade,
  incident_protocol text not null,
  plate text not null,
  brand_model text,
  color text,
  involvement text
);

create index if not exists idx_report_vehicles_report_id on public.report_vehicles(report_id);
create index if not exists idx_report_vehicles_plate on public.report_vehicles(plate);

-- 5. Quadros Estatísticos Consolidados (páginas 1–10: naturezas, bairros, operadores, VTRs, empenhos)
create table if not exists public.report_statistics (
  id serial primary key,
  report_id integer not null references public.police_reports(id) on delete cascade,
  dimension text not null,
  group_name text,
  label text not null,
  count integer not null default 0,
  secondary_count integer not null default 0
);

create index if not exists idx_report_statistics_report_dim on public.report_statistics(report_id, dimension);

-- 6. Tarefas Operacionais (compatibilidade opcional)
create table if not exists public.productivity_tasks (
  id serial primary key,
  user_id integer not null references public.users(id) on delete cascade,
  report_id integer references public.police_reports(id) on delete set null,
  incident_protocol text,
  title text not null,
  description text,
  status text not null default 'pendente',
  priority text not null default 'media',
  category text not null default 'operacional',
  battalion text,
  assignee text,
  due_date text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_productivity_tasks_user_id on public.productivity_tasks(user_id);
create index if not exists idx_productivity_tasks_status on public.productivity_tasks(status);

-- ============================================================================
-- Funções Espaciais PostGIS (respeitam RLS via SECURITY INVOKER)
-- ============================================================================

-- Busca ocorrências em um raio (em metros) a partir de um ponto GPS
create or replace function public.get_incidents_within_radius(
  p_report_id integer,
  p_lat double precision,
  p_lng double precision,
  p_radius_meters double precision default 1000
)
returns table (
  id integer,
  protocol text,
  initial_nature text,
  final_nature text,
  severity text,
  battalion text,
  address text,
  triggered_at text,
  latitude real,
  longitude real,
  is_flagrante boolean,
  distance_meters double precision
)
language sql
stable
security invoker
as $$
  select
    ri.id,
    ri.protocol,
    ri.initial_nature,
    ri.final_nature,
    ri.severity,
    ri.battalion,
    ri.address,
    ri.triggered_at,
    ri.latitude,
    ri.longitude,
    ri.is_flagrante,
    round(
      ST_Distance(
        coalesce(ri.geom, ST_SetSRID(ST_MakePoint(ri.longitude::double precision, ri.latitude::double precision), 4326))::geography,
        ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography
      )::numeric,
      1
    )::double precision as distance_meters
  from public.report_incidents ri
  where ri.report_id = p_report_id
    and ri.latitude is not null
    and ri.longitude is not null
    and ST_DWithin(
      coalesce(ri.geom, ST_SetSRID(ST_MakePoint(ri.longitude::double precision, ri.latitude::double precision), 4326))::geography,
      ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)::geography,
      p_radius_meters
    )
  order by distance_meters asc;
$$;

-- Agrupamento espacial de manchas criminais por grade métrica (SRID 3857)
create or replace function public.get_spatial_hotspots(
  p_report_id integer,
  p_cell_meters double precision default 1200
)
returns table (
  center_lat double precision,
  center_lng double precision,
  incident_count bigint,
  critical_count bigint
)
language sql
stable
security invoker
as $$
  with gridded as (
    select
      ST_SnapToGrid(
        ST_Transform(
          coalesce(geom, ST_SetSRID(ST_MakePoint(longitude::double precision, latitude::double precision), 4326)),
          3857
        ),
        p_cell_meters
      ) as cell_geom,
      coalesce(geom, ST_SetSRID(ST_MakePoint(longitude::double precision, latitude::double precision), 4326)) as pt,
      severity
    from public.report_incidents
    where report_id = p_report_id
      and latitude is not null
      and longitude is not null
  )
  select
    ST_Y(ST_Centroid(ST_Collect(pt))) as center_lat,
    ST_X(ST_Centroid(ST_Collect(pt))) as center_lng,
    count(*) as incident_count,
    count(*) filter (where severity in ('critica', 'alta')) as critical_count
  from gridded
  group by cell_geom
  order by incident_count desc, critical_count desc
  limit 20;
$$;

-- ============================================================================
-- Trigger automático: sincroniza novos cadastros do Supabase Auth em public.users
-- ============================================================================
create or replace function public.handle_new_supabase_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (uid, email, display_name, photo_url)
  values (
    new.id::text,
    coalesce(new.email, new.id::text || '@supabase.local'),
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture')
  )
  on conflict (uid) do update set
    email = excluded.email,
    display_name = coalesce(excluded.display_name, public.users.display_name),
    photo_url = coalesce(excluded.photo_url, public.users.photo_url),
    updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_supabase_user();

-- ============================================================================
-- Políticas de Row Level Security (RLS) idempotentes para Supabase
-- ============================================================================
alter table public.users enable row level security;
alter table public.police_reports enable row level security;
alter table public.report_incidents enable row level security;
alter table public.report_vehicles enable row level security;
alter table public.report_statistics enable row level security;
alter table public.productivity_tasks enable row level security;

drop policy if exists "users_self_access" on public.users;
create policy "users_self_access" on public.users
  for all
  using (uid = auth.uid()::text)
  with check (uid = auth.uid()::text);

drop policy if exists "reports_owner_access" on public.police_reports;
create policy "reports_owner_access" on public.police_reports
  for all
  using (
    user_id in (select id from public.users where uid = auth.uid()::text)
  )
  with check (
    user_id in (select id from public.users where uid = auth.uid()::text)
  );

drop policy if exists "incidents_owner_access" on public.report_incidents;
create policy "incidents_owner_access" on public.report_incidents
  for all
  using (
    report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  )
  with check (
    report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

drop policy if exists "vehicles_owner_access" on public.report_vehicles;
create policy "vehicles_owner_access" on public.report_vehicles
  for all
  using (
    report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  )
  with check (
    report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

drop policy if exists "statistics_owner_access" on public.report_statistics;
create policy "statistics_owner_access" on public.report_statistics
  for all
  using (
    report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  )
  with check (
    report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

drop policy if exists "tasks_owner_access" on public.productivity_tasks;
create policy "tasks_owner_access" on public.productivity_tasks
  for all
  using (
    user_id in (select id from public.users where uid = auth.uid()::text)
  )
  with check (
    user_id in (select id from public.users where uid = auth.uid()::text)
  );
