-- ============================================================================
-- CIOSP Pulse — Migração Idempotente 002:
-- Autenticação Exclusiva Supabase Auth + Tabela public.profiles + RBAC + RLS
-- + Logs de Auditoria + Migração Segura de UIDs Legados (sem perda de dados)
-- ============================================================================
-- IMPORTANTE:
-- 1. Este script é 100% IDEMPOTENTE e NÃO DESTRUTIVO (não usa DROP TABLE nem TRUNCATE).
-- 2. NÃO cria credenciais administrativas nem senhas fixas no código.
-- 3. Após executar, crie o primeiro usuário pelo painel do Supabase
--    (Authentication -> Users -> Add user) e promova-o a ADMINISTRADOR via SQL Editor:
--
--    UPDATE public.profiles
--    SET perfil_acesso = 'ADMINISTRADOR', status = 'ATIVO', updated_at = now()
--    WHERE lower(email) = lower('admin@sua-instituicao.gov.br');
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1. Tabela public.profiles vinculada ao UUID nativo de auth.users
--    NÃO armazena senhas, hashes de senhas ou tokens de autenticação.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  nome_completo text not null,
  email text not null unique,
  matricula_funcional text,
  posto_graduacao text,
  unidade_lotacao text,
  perfil_acesso text not null default 'CONSULTA'
    check (perfil_acesso in ('ADMINISTRADOR', 'ANALISTA', 'CONSULTA')),
  status text not null default 'PENDENTE'
    check (status in ('PENDENTE', 'ATIVO', 'INATIVO', 'BLOQUEADO')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ultimo_acesso timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  session_revoked_at timestamptz
);

-- Garante colunas caso public.profiles já exista de versão anterior
alter table public.profiles add column if not exists nome_completo text;
alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists matricula_funcional text;
alter table public.profiles add column if not exists posto_graduacao text;
alter table public.profiles add column if not exists unidade_lotacao text;
alter table public.profiles add column if not exists perfil_acesso text not null default 'CONSULTA';
alter table public.profiles add column if not exists status text not null default 'PENDENTE';
alter table public.profiles add column if not exists created_at timestamptz not null default now();
alter table public.profiles add column if not exists updated_at timestamptz not null default now();
alter table public.profiles add column if not exists ultimo_acesso timestamptz;
alter table public.profiles add column if not exists created_by uuid references auth.users(id) on delete set null;
alter table public.profiles add column if not exists session_revoked_at timestamptz;

create index if not exists idx_profiles_email on public.profiles(lower(email));
create index if not exists idx_profiles_perfil_status on public.profiles(perfil_acesso, status);
create index if not exists idx_profiles_unidade on public.profiles(unidade_lotacao);

-- 2. Tabela de Logs de Auditoria (alterações administrativas, importações, exclusões e exportações)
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

-- 3. Registro de Migração Verificada de UIDs Legados (Firebase -> Supabase Auth UUID)
create table if not exists public.legacy_uid_migrations (
  id serial primary key,
  legacy_uid text not null unique,
  supabase_uid uuid not null references auth.users(id) on delete cascade,
  migrated_by uuid not null references auth.users(id) on delete restrict,
  notes text,
  migrated_at timestamptz not null default now()
);

-- 4. Funções auxiliares de segurança (SECURITY DEFINER com search_path fixo)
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

-- 5. Trigger seguro de criação automática de perfil a partir de auth.users
--    SEMPRE cria sem privilégios administrativos (CONSULTA) e com acesso bloqueado (PENDENTE)
--    até liberação explícita por um ADMINISTRADOR.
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

  insert into public.profiles (
    id,
    nome_completo,
    email,
    perfil_acesso,
    status
  )
  values (
    new.id,
    v_name,
    v_email,
    'CONSULTA',
    'PENDENTE'
  )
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

-- 6. Trigger anti-escalação de privilégios e proteção do último ADMINISTRADOR ativo
--    Impede que qualquer usuário altere o próprio perfil/status via API/RLS e impede
--    a remoção/desativação/rebaixamento do último ADMINISTRADOR ativo mesmo via SQL.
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
  -- Em sessões autenticadas via JWT (auth.uid() presente):
  if v_caller is not null then
    -- Bloqueia autoalteração de perfil_acesso ou status
    if v_caller = old.id
       and (new.perfil_acesso is distinct from old.perfil_acesso
            or new.status is distinct from old.status) then
      raise exception 'Não é permitido alterar o próprio perfil de acesso ou status da conta.';
    end if;

    -- Bloqueia alteração de perfil/status/created_by por não-administradores
    if not public.is_active_admin()
       and (new.perfil_acesso is distinct from old.perfil_acesso
            or new.status is distinct from old.status
            or new.created_by is distinct from old.created_by) then
      raise exception 'Apenas administradores ativos podem alterar perfil ou status.';
    end if;
  end if;

  -- Proteção absoluta contra perda do último ADMINISTRADOR ativo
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

-- 7. Backfill seguro: garante linha em public.profiles para contas já existentes em auth.users
--    (sempre como CONSULTA + PENDENTE para exigir autorização explícita)
insert into public.profiles (id, nome_completo, email, perfil_acesso, status)
select
  au.id,
  coalesce(
    nullif(trim(au.raw_user_meta_data ->> 'nome_completo'), ''),
    nullif(trim(au.raw_user_meta_data ->> 'full_name'), ''),
    split_part(coalesce(au.email, au.id::text), '@', 1)
  ),
  lower(coalesce(au.email, au.id::text || '@supabase.local')),
  'CONSULTA',
  'PENDENTE'
from auth.users au
where not exists (select 1 from public.profiles p where p.id = au.id)
on conflict (id) do nothing;

-- 8. Estratégia segura de migração de registros legados (UIDs do Firebase -> UUID do Supabase)
--    Requer verificação e execução manual por um ADMINISTRADOR; NUNCA associa contas automaticamente.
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
  -- Verifica que p_admin_uuid é um ADMINISTRADOR ATIVO
  if not exists (
    select 1 from public.profiles
    where id = p_admin_uuid and perfil_acesso = 'ADMINISTRADOR' and status = 'ATIVO'
  ) then
    raise exception 'Migração negada: p_admin_uuid deve ser um ADMINISTRADOR ATIVO.';
  end if;

  -- Verifica que a conta de destino existe em auth.users e public.profiles
  select email, nome_completo into v_target_email, v_target_name
  from public.profiles
  where id = p_supabase_uuid;

  if v_target_email is null then
    raise exception 'Conta Supabase de destino não encontrada em public.profiles.';
  end if;

  -- Localiza registro legado em public.users
  select id into v_legacy_user_id
  from public.users
  where uid = p_legacy_uid;

  if v_legacy_user_id is null then
    raise exception 'UID legado (%) não encontrado em public.users.', p_legacy_uid;
  end if;

  -- Garante linha de destino em public.users vinculada ao UUID do Supabase
  insert into public.users (uid, email, display_name, role)
  values (p_supabase_uuid::text, v_target_email, v_target_name, 'CONSULTA')
  on conflict (uid) do nothing;

  select id into v_target_user_id
  from public.users
  where uid = p_supabase_uuid::text;

  if v_legacy_user_id <> v_target_user_id then
    update public.police_reports
    set user_id = v_target_user_id
    where user_id = v_legacy_user_id;
    get diagnostics v_moved_reports = row_count;

    update public.productivity_tasks
    set user_id = v_target_user_id
    where user_id = v_legacy_user_id;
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
-- 9. Row Level Security (RLS) rigoroso em TODAS as tabelas sensíveis
--    - Bloqueia imediatamente contas com status <> 'ATIVO'
--    - Preserva isolamento estrito de dados por conta (user_id)
--    - Impõe RBAC no banco: CONSULTA só lê; ANALISTA e ADMINISTRADOR gravam no próprio escopo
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

-- PROFILES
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

-- AUDIT LOGS (somente ADMINISTRADOR ATIVO visualiza; inserção via backend/triggers)
drop policy if exists "audit_logs_admin_select" on public.audit_logs;
create policy "audit_logs_admin_select" on public.audit_logs
  for select
  using (public.is_active_admin());

-- LEGACY UID MIGRATIONS (somente ADMINISTRADOR ATIVO)
drop policy if exists "legacy_migrations_admin_select" on public.legacy_uid_migrations;
create policy "legacy_migrations_admin_select" on public.legacy_uid_migrations
  for select
  using (public.is_active_admin());

-- USERS (usuário ativo lê próprio registro; admin ativo lê todos)
drop policy if exists "users_self_access" on public.users;
drop policy if exists "users_active_select" on public.users;
create policy "users_active_select" on public.users
  for select
  using (
    (uid = auth.uid()::text and public.current_user_is_active())
    or public.is_active_admin()
  );

-- POLICE REPORTS (isolamento estrito por conta + bloqueio de inativos + RBAC)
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

-- REPORT INCIDENTS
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

-- REPORT VEHICLES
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

-- REPORT STATISTICS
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

-- PRODUCTIVITY TASKS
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
