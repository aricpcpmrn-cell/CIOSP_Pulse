-- ============================================================================
-- CIOSP Pulse — Migração Idempotente 003:
-- Autenticação por CPF + Matrícula como Senha Inicial + Troca Obrigatória no 1º Login
-- ============================================================================
-- 100% IDEMPOTENTE e NÃO DESTRUTIVA (não apaga tabelas nem registros existentes).
-- ============================================================================

-- 1. Adiciona colunas cpf (11 dígitos) e must_change_password em public.profiles
alter table public.profiles
  add column if not exists cpf text;

alter table public.profiles
  add column if not exists must_change_password boolean not null default false;

-- Garante unicidade do CPF (permitindo null apenas para contas antigas ainda sem CPF preenchido)
create unique index if not exists idx_profiles_cpf_unique
  on public.profiles(cpf)
  where cpf is not null;

-- Restrição de formato: quando preenchido, o CPF deve conter exatamente 11 dígitos numéricos
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'profiles_cpf_11_digits_check'
  ) then
    alter table public.profiles
      add constraint profiles_cpf_11_digits_check
      check (cpf is null or cpf ~ '^[0-9]{11}$');
  end if;
end $$;

-- 2. Atualiza trigger de criação de perfil para gravar CPF e matrícula se presentes em metadata
create or replace function public.handle_new_supabase_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_name text;
  v_cpf text;
  v_matricula text;
begin
  v_email := lower(coalesce(new.email, new.id::text || '@supabase.local'));
  v_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'nome_completo'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
    split_part(v_email, '@', 1)
  );
  v_cpf := nullif(regexp_replace(coalesce(new.raw_user_meta_data ->> 'cpf', ''), '[^0-9]', '', 'g'), '');
  if v_cpf is not null and length(v_cpf) <> 11 then
    v_cpf := null;
  end if;
  v_matricula := nullif(trim(coalesce(new.raw_user_meta_data ->> 'matricula_funcional', '')), '');

  insert into public.profiles (
    id,
    nome_completo,
    cpf,
    email,
    matricula_funcional,
    perfil_acesso,
    status,
    must_change_password
  )
  values (
    new.id,
    v_name,
    v_cpf,
    v_email,
    v_matricula,
    'CONSULTA',
    'PENDENTE',
    false
  )
  on conflict (id) do update set
    email = excluded.email,
    cpf = coalesce(public.profiles.cpf, excluded.cpf),
    matricula_funcional = coalesce(public.profiles.matricula_funcional, excluded.matricula_funcional),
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
