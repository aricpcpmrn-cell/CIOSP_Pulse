-- ============================================================================
-- CIOSP Pulse — Estrutura Completa PostgreSQL / Supabase + PostGIS + Auth RBAC
-- Idempotente e não destrutivo (seguro para novas instalações e atualizações)
-- ============================================================================

create extension if not exists "pgcrypto";
create extension if not exists "postgis";

-- 1. Tabela de Contas Relacionais (compatibilidade com FKs existentes)
create table if not exists public.users (
  id serial primary key,
  uid text not null unique,
  email text not null,
  display_name text,
  photo_url text,
  role text not null default 'CONSULTA',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_users_uid on public.users(uid);
create index if not exists idx_users_email on public.users(email);

-- 2. Perfis Funcionais e Controle de Acesso (vinculado ao UUID nativo de auth.users)
--    Senhas e credenciais ficam EXCLUSIVAMENTE no Supabase Auth (auth.users).
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  nome_completo text not null,
  cpf text unique check (cpf is null or cpf ~ '^[0-9]{11}$'),
  email text not null unique,
  matricula_funcional text,
  posto_graduacao text,
  unidade_lotacao text,
  perfil_acesso text not null default 'CONSULTA'
    check (perfil_acesso in ('ADMINISTRADOR', 'ANALISTA', 'CONSULTA')),
  status text not null default 'PENDENTE'
    check (status in ('PENDENTE', 'ATIVO', 'INATIVO', 'BLOQUEADO')),
  must_change_password boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ultimo_acesso timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  session_revoked_at timestamptz
);

alter table public.profiles add column if not exists cpf text;
alter table public.profiles add column if not exists must_change_password boolean not null default false;

create index if not exists idx_profiles_email on public.profiles(lower(email));
create unique index if not exists idx_profiles_cpf_unique on public.profiles(cpf) where cpf is not null;
create index if not exists idx_profiles_perfil_status on public.profiles(perfil_acesso, status);
create index if not exists idx_profiles_unidade on public.profiles(unidade_lotacao);

-- 3. Logs de Auditoria (gestão de usuários, importações, exclusões e exportações)
create table if not exists public.audit_logs (
  id serial primary key,
  actor_profile_id uuid references public.profiles(id) on delete set null,
  actor_email text,
  actor_role text,
  action text not null,
  target_type text,
  target_id text,
  details jsonb,
  ip_address text,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_logs_created_at on public.audit_logs(created_at desc);
create index if not exists idx_audit_logs_action on public.audit_logs(action);
create index if not exists idx_audit_logs_actor on public.audit_logs(actor_profile_id);

-- 4. Registro de Migração Verificada de UIDs Legados (Firebase -> Supabase UUID)
create table if not exists public.legacy_uid_migrations (
  id serial primary key,
  legacy_uid text not null unique,
  supabase_uid uuid not null references auth.users(id) on delete cascade,
  migrated_by uuid not null references auth.users(id) on delete restrict,
  notes text,
  migrated_at timestamptz not null default now()
);

-- 5. Relatórios de Serviço Policial (cabeçalho, KPIs consolidados e síntese IA)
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

-- 6. Ocorrências / Chamados Detalhados (com coluna espacial PostGIS WGS84 SRID 4326)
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

alter table public.report_incidents
  add column if not exists geom geometry(Point, 4326);

create index if not exists idx_report_incidents_report_id on public.report_incidents(report_id);
create index if not exists idx_report_incidents_protocol on public.report_incidents(protocol);
create index if not exists idx_report_incidents_battalion on public.report_incidents(battalion);
create index if not exists idx_report_incidents_severity on public.report_incidents(severity);
create index if not exists idx_report_incidents_coords on public.report_incidents(latitude, longitude);
create index if not exists idx_report_incidents_geom on public.report_incidents using gist (geom);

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

update public.report_incidents
set geom = ST_SetSRID(ST_MakePoint(longitude::double precision, latitude::double precision), 4326)
where geom is null
  and latitude is not null
  and longitude is not null
  and latitude between -90 and 90
  and longitude between -180 and 180;

-- 7. Veículos Catalogados em Ocorrências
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

-- 8. Quadros Estatísticos Consolidados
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

-- 9. Tarefas Operacionais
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
-- Funções de Segurança RBAC, Triggers de Perfil e Migração de UIDs Legados
-- ============================================================================

create or replace function public.current_user_is_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.status = 'ATIVO'
  );
$$;

create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.perfil_acesso
  from public.profiles p
  where p.id = auth.uid()
    and p.status = 'ATIVO'
  limit 1;
$$;

create or replace function public.is_active_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.perfil_acesso = 'ADMINISTRADOR'
      and p.status = 'ATIVO'
  );
$$;

create or replace function public.handle_new_supabase_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_name text;
begin
  v_email := lower(coalesce(new.email, new.id::text || '@supabase.local'));
  v_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'nome_completo'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
    split_part(v_email, '@', 1)
  );

  insert into public.profiles (id, nome_completo, email, perfil_acesso, status)
  values (new.id, v_name, v_email, 'CONSULTA', 'PENDENTE')
  on conflict (id) do update set
    email = excluded.email,
    updated_at = now();

  insert into public.users (uid, email, display_name, role)
  values (new.id::text, v_email, v_name, 'CONSULTA')
  on conflict (uid) do update set
    email = excluded.email,
    display_name = coalesce(excluded.display_name, public.users.display_name),
    updated_at = now();

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_supabase_user();

create or replace function public.guard_profile_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_active_admins integer;
begin
  if v_caller is not null then
    if v_caller = old.id
       and (new.perfil_acesso is distinct from old.perfil_acesso
            or new.status is distinct from old.status) then
      raise exception 'Não é permitido alterar o próprio perfil de acesso ou status da conta.';
    end if;

    if not public.is_active_admin()
       and (new.perfil_acesso is distinct from old.perfil_acesso
            or new.status is distinct from old.status
            or new.created_by is distinct from old.created_by) then
      raise exception 'Apenas administradores ativos podem alterar perfil ou status.';
    end if;
  end if;

  if old.perfil_acesso = 'ADMINISTRADOR'
     and old.status = 'ATIVO'
     and (new.perfil_acesso <> 'ADMINISTRADOR' or new.status <> 'ATIVO') then
    select count(*) into v_active_admins
    from public.profiles
    where perfil_acesso = 'ADMINISTRADOR'
      and status = 'ATIVO'
      and id <> old.id;

    if v_active_admins = 0 then
      raise exception 'Operação bloqueada: não é permitido remover, rebaixar ou desativar o último administrador ativo.';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_guard_profile_changes on public.profiles;
create trigger trg_guard_profile_changes
  before update on public.profiles
  for each row execute procedure public.guard_profile_changes();

create or replace function public.guard_profile_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_active_admins integer;
begin
  if old.perfil_acesso = 'ADMINISTRADOR' and old.status = 'ATIVO' then
    select count(*) into v_active_admins
    from public.profiles
    where perfil_acesso = 'ADMINISTRADOR'
      and status = 'ATIVO'
      and id <> old.id;

    if v_active_admins = 0 then
      raise exception 'Operação bloqueada: não é permitido excluir o último administrador ativo.';
    end if;
  end if;
  return old;
end;
$$;

drop trigger if exists trg_guard_profile_delete on public.profiles;
create trigger trg_guard_profile_delete
  before delete on public.profiles
  for each row execute procedure public.guard_profile_delete();

create or replace function public.migrate_legacy_user_to_supabase(
  p_legacy_uid text,
  p_supabase_uuid uuid,
  p_admin_uuid uuid,
  p_notes text default 'Migração manual verificada pelo administrador'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_legacy_user_id integer;
  v_target_user_id integer;
  v_moved_reports integer := 0;
  v_moved_tasks integer := 0;
  v_target_email text;
  v_target_name text;
begin
  if not exists (
    select 1 from public.profiles
    where id = p_admin_uuid and perfil_acesso = 'ADMINISTRADOR' and status = 'ATIVO'
  ) then
    raise exception 'Migração negada: p_admin_uuid deve ser um ADMINISTRADOR ATIVO.';
  end if;

  select email, nome_completo into v_target_email, v_target_name
  from public.profiles
  where id = p_supabase_uuid;

  if v_target_email is null then
    raise exception 'Conta Supabase de destino não encontrada em public.profiles.';
  end if;

  select id into v_legacy_user_id
  from public.users
  where uid = p_legacy_uid;

  if v_legacy_user_id is null then
    raise exception 'UID legado (%) não encontrado em public.users.', p_legacy_uid;
  end if;

  insert into public.users (uid, email, display_name, role)
  values (p_supabase_uuid::text, v_target_email, v_target_name, 'CONSULTA')
  on conflict (uid) do nothing;

  select id into v_target_user_id
  from public.users
  where uid = p_supabase_uuid::text;

  if v_legacy_user_id <> v_target_user_id then
    update public.police_reports set user_id = v_target_user_id where user_id = v_legacy_user_id;
    get diagnostics v_moved_reports = row_count;

    update public.productivity_tasks set user_id = v_target_user_id where user_id = v_legacy_user_id;
    get diagnostics v_moved_tasks = row_count;
  end if;

  insert into public.legacy_uid_migrations (legacy_uid, supabase_uid, migrated_by, notes)
  values (p_legacy_uid, p_supabase_uuid, p_admin_uuid, p_notes)
  on conflict (legacy_uid) do nothing;

  insert into public.audit_logs (
    actor_profile_id, actor_role, action, target_type, target_id, details
  )
  values (
    p_admin_uuid,
    'ADMINISTRADOR',
    'LEGACY_UID_MIGRATION',
    'user',
    p_supabase_uuid::text,
    jsonb_build_object(
      'legacy_uid', p_legacy_uid,
      'moved_reports', v_moved_reports,
      'moved_tasks', v_moved_tasks,
      'notes', p_notes
    )
  );

  return jsonb_build_object(
    'migrated', true,
    'legacy_uid', p_legacy_uid,
    'supabase_uid', p_supabase_uuid,
    'moved_reports', v_moved_reports,
    'moved_tasks', v_moved_tasks
  );
end;
$$;

-- ============================================================================
-- Políticas Row Level Security (RLS) com RBAC e bloqueio imediato de inativos
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.audit_logs enable row level security;
alter table public.legacy_uid_migrations enable row level security;
alter table public.users enable row level security;
alter table public.police_reports enable row level security;
alter table public.report_incidents enable row level security;
alter table public.report_vehicles enable row level security;
alter table public.report_statistics enable row level security;
alter table public.productivity_tasks enable row level security;

drop policy if exists "profiles_select_self_or_admin" on public.profiles;
create policy "profiles_select_self_or_admin" on public.profiles
  for select
  using (
    (id = auth.uid() and public.current_user_is_active())
    or public.is_active_admin()
  );

drop policy if exists "profiles_update_admin_only" on public.profiles;
create policy "profiles_update_admin_only" on public.profiles
  for update
  using (public.is_active_admin())
  with check (public.is_active_admin());

drop policy if exists "profiles_insert_admin_only" on public.profiles;
create policy "profiles_insert_admin_only" on public.profiles
  for insert
  with check (public.is_active_admin());

drop policy if exists "audit_logs_admin_select" on public.audit_logs;
create policy "audit_logs_admin_select" on public.audit_logs
  for select
  using (public.is_active_admin());

drop policy if exists "legacy_migrations_admin_select" on public.legacy_uid_migrations;
create policy "legacy_migrations_admin_select" on public.legacy_uid_migrations
  for select
  using (public.is_active_admin());

drop policy if exists "users_self_access" on public.users;
drop policy if exists "users_active_select" on public.users;
create policy "users_active_select" on public.users
  for select
  using (
    (uid = auth.uid()::text and public.current_user_is_active())
    or public.is_active_admin()
  );

drop policy if exists "reports_owner_access" on public.police_reports;
drop policy if exists "reports_owner_select" on public.police_reports;
drop policy if exists "reports_owner_write" on public.police_reports;
drop policy if exists "reports_owner_update" on public.police_reports;
drop policy if exists "reports_owner_delete" on public.police_reports;

create policy "reports_owner_select" on public.police_reports
  for select
  using (
    public.current_user_is_active()
    and user_id in (select id from public.users where uid = auth.uid()::text)
  );

create policy "reports_owner_write" on public.police_reports
  for insert
  with check (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and user_id in (select id from public.users where uid = auth.uid()::text)
  );

create policy "reports_owner_update" on public.police_reports
  for update
  using (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and user_id in (select id from public.users where uid = auth.uid()::text)
  )
  with check (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and user_id in (select id from public.users where uid = auth.uid()::text)
  );

create policy "reports_owner_delete" on public.police_reports
  for delete
  using (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and user_id in (select id from public.users where uid = auth.uid()::text)
  );

drop policy if exists "incidents_owner_access" on public.report_incidents;
drop policy if exists "incidents_owner_select" on public.report_incidents;
drop policy if exists "incidents_owner_write" on public.report_incidents;

create policy "incidents_owner_select" on public.report_incidents
  for select
  using (
    public.current_user_is_active()
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

create policy "incidents_owner_write" on public.report_incidents
  for all
  using (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  )
  with check (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

drop policy if exists "vehicles_owner_access" on public.report_vehicles;
drop policy if exists "vehicles_owner_select" on public.report_vehicles;
drop policy if exists "vehicles_owner_write" on public.report_vehicles;

create policy "vehicles_owner_select" on public.report_vehicles
  for select
  using (
    public.current_user_is_active()
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

create policy "vehicles_owner_write" on public.report_vehicles
  for all
  using (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  )
  with check (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

drop policy if exists "statistics_owner_access" on public.report_statistics;
drop policy if exists "statistics_owner_select" on public.report_statistics;
drop policy if exists "statistics_owner_write" on public.report_statistics;

create policy "statistics_owner_select" on public.report_statistics
  for select
  using (
    public.current_user_is_active()
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

create policy "statistics_owner_write" on public.report_statistics
  for all
  using (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  )
  with check (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and report_id in (
      select pr.id from public.police_reports pr
      join public.users u on u.id = pr.user_id
      where u.uid = auth.uid()::text
    )
  );

drop policy if exists "tasks_owner_access" on public.productivity_tasks;
drop policy if exists "tasks_owner_select" on public.productivity_tasks;
drop policy if exists "tasks_owner_write" on public.productivity_tasks;

create policy "tasks_owner_select" on public.productivity_tasks
  for select
  using (
    public.current_user_is_active()
    and user_id in (select id from public.users where uid = auth.uid()::text)
  );

create policy "tasks_owner_write" on public.productivity_tasks
  for all
  using (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and user_id in (select id from public.users where uid = auth.uid()::text)
  )
  with check (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
    and user_id in (select id from public.users where uid = auth.uid()::text)
  );
