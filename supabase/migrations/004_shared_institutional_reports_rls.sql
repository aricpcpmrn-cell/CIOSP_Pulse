-- ============================================================================
-- Migration 004: Shared Institutional Report Read Visibility + Scoped RBAC
-- ============================================================================
-- Allows all active authorized accounts (ADMINISTRADOR, ANALISTA, CONSULTA)
-- to read institutional reports imported into CIOSP Pulse, while keeping
-- inactive/blocked/pending accounts completely blocked and enforcing strict
-- role-based permissions on import, update, and deletion.
-- ============================================================================

drop policy if exists "reports_owner_access" on public.police_reports;
drop policy if exists "reports_owner_select" on public.police_reports;
drop policy if exists "reports_active_select" on public.police_reports;
drop policy if exists "reports_owner_write" on public.police_reports;
drop policy if exists "reports_owner_update" on public.police_reports;
drop policy if exists "reports_owner_delete" on public.police_reports;

create policy "reports_active_select" on public.police_reports
  for select
  using (public.current_user_is_active());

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
  )
  with check (
    public.current_user_is_active()
    and public.current_user_role() in ('ADMINISTRADOR', 'ANALISTA')
  );

create policy "reports_owner_delete" on public.police_reports
  for delete
  using (
    public.current_user_is_active()
    and (
      public.is_active_admin()
      or (
        public.current_user_role() = 'ANALISTA'
        and user_id in (select id from public.users where uid = auth.uid()::text)
      )
    )
  );

drop policy if exists "incidents_owner_access" on public.report_incidents;
drop policy if exists "incidents_owner_select" on public.report_incidents;
drop policy if exists "incidents_active_select" on public.report_incidents;
drop policy if exists "incidents_owner_write" on public.report_incidents;

create policy "incidents_active_select" on public.report_incidents
  for select
  using (public.current_user_is_active());

create policy "incidents_owner_write" on public.report_incidents
  for all
  using (
    public.current_user_is_active()
    and (
      public.is_active_admin()
      or (
        public.current_user_role() = 'ANALISTA'
        and report_id in (
          select pr.id from public.police_reports pr
          join public.users u on u.id = pr.user_id
          where u.uid = auth.uid()::text
        )
      )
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
drop policy if exists "vehicles_active_select" on public.report_vehicles;
drop policy if exists "vehicles_owner_write" on public.report_vehicles;

create policy "vehicles_active_select" on public.report_vehicles
  for select
  using (public.current_user_is_active());

create policy "vehicles_owner_write" on public.report_vehicles
  for all
  using (
    public.current_user_is_active()
    and (
      public.is_active_admin()
      or (
        public.current_user_role() = 'ANALISTA'
        and report_id in (
          select pr.id from public.police_reports pr
          join public.users u on u.id = pr.user_id
          where u.uid = auth.uid()::text
        )
      )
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
drop policy if exists "statistics_active_select" on public.report_statistics;
drop policy if exists "statistics_owner_write" on public.report_statistics;

create policy "statistics_active_select" on public.report_statistics
  for select
  using (public.current_user_is_active());

create policy "statistics_owner_write" on public.report_statistics
  for all
  using (
    public.current_user_is_active()
    and (
      public.is_active_admin()
      or (
        public.current_user_role() = 'ANALISTA'
        and report_id in (
          select pr.id from public.police_reports pr
          join public.users u on u.id = pr.user_id
          where u.uid = auth.uid()::text
        )
      )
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
