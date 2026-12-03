import { useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  KeyRound,
  Layers,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../lib/api.ts';

interface DatabaseSchemaViewProps {
  getToken: () => Promise<string>;
}

const TABLE_SPECS = [
  {
    name: 'profiles',
    purpose: 'Perfis funcionais e controle RBAC vinculados ao UUID nativo de auth.users (sem senhas ou tokens).',
    columns: [
      'id (uuid PK -> auth.users.id)',
      'nome_completo, cpf (unique, 11 dígitos), email (unique)',
      'matricula_funcional, posto_graduacao, unidade_lotacao',
      'perfil_acesso (ADMINISTRADOR | ANALISTA | CONSULTA)',
      'status (PENDENTE | ATIVO | INATIVO | BLOQUEADO)',
      'must_change_password (boolean — obriga troca no 1º acesso)',
      'created_at, updated_at, ultimo_acesso, created_by, session_revoked_at',
    ],
  },
  {
    name: 'audit_logs',
    purpose: 'Trilha de auditoria para alterações administrativas, importações, exclusões e exportações.',
    columns: [
      'id (serial PK)',
      'actor_profile_id (FK -> profiles), actor_email, actor_role',
      'action (USER_CREATE, USER_STATUS_CHANGE, REPORT_IMPORT, REPORT_EXPORT, ...)',
      'target_type, target_id, details (jsonb)',
      'ip_address, created_at',
    ],
  },
  {
    name: 'legacy_uid_migrations',
    purpose: 'Registro auditável de migrações manuais e verificadas de UIDs legados para UUIDs do Supabase.',
    columns: [
      'id (serial PK)',
      'legacy_uid (text unique)',
      'supabase_uid (uuid -> auth.users.id)',
      'migrated_by (uuid -> auth.users.id)',
      'notes, migrated_at',
    ],
  },
  {
    name: 'users',
    purpose: 'Tabela relacional sincronizada com Supabase Auth (preserva FKs de relatórios existentes sem perda de dados).',
    columns: [
      'id (serial PK)',
      'uid (text unique — auth.users.id)',
      'email, display_name, role',
      'created_at / updated_at',
    ],
  },
  {
    name: 'police_reports',
    purpose: 'Cabeçalho de cada relatório PDF/CSV/Excel importado, KPIs consolidados e síntese operacional.',
    columns: [
      'id (serial PK), user_id (FK -> users)',
      'file_name, title, search_scope, period_start, period_end',
      'total_pages, total_calls, total_occurrences, total_flagrantes',
      'total_with_dispatch, total_without_dispatch, avg_response_minutes',
      'ai_summary, ai_key_insights, ai_critical_highlights, ai_recommendations',
    ],
  },
  {
    name: 'report_incidents',
    purpose: 'Ocorrências georreferenciadas com geometria PostGIS SRID 4326 e índice espacial GIST.',
    columns: [
      'id (serial PK), report_id (FK -> police_reports)',
      'sequence_number, protocol, initial_nature, final_nature, severity, is_flagrante',
      'address, latitude, longitude, geom (PostGIS Point 4326 + GIST)',
      'battalion, dispatched_units (jsonb), was_dispatched, narrative, field_report',
    ],
  },
];

const ENV_VARS = [
  {
    name: 'DATABASE_URL',
    scope: 'Servidor',
    purpose: 'Connection Pooler do Supabase (porta 6543, Transaction Mode) usado pelas Serverless Functions da Vercel.',
  },
  {
    name: 'DIRECT_URL',
    scope: 'Servidor / CLI',
    purpose: 'Conexão direta PostgreSQL (porta 5432) para migrações via Drizzle CLI.',
  },
  {
    name: 'VITE_SUPABASE_URL',
    scope: 'Frontend',
    purpose: 'URL pública do projeto Supabase para gestão de sessão autenticada por CPF no navegador.',
  },
  {
    name: 'VITE_SUPABASE_ANON_KEY',
    scope: 'Frontend',
    purpose: 'Chave pública anon do Supabase Auth usada pelo cliente React.',
  },
  {
    name: 'SUPABASE_URL',
    scope: 'Servidor',
    purpose: 'URL do Supabase usada no backend Serverless para validação de tokens JWT.',
  },
  {
    name: 'SUPABASE_SERVICE_ROLE_KEY',
    scope: 'Servidor',
    purpose: 'Chave exclusiva do servidor para criação/convite administrativo de contas, bloqueio e revogação de sessões.',
  },
  {
    name: 'VITE_OSM_TILE_URL',
    scope: 'Opcional',
    purpose: 'Servidor próprio de tiles OpenStreetMap (se omitido, usa tiles OpenStreetMap gratuitos sem chave de API).',
  },
  {
    name: 'VITE_OSM_TILE_ATTRIBUTION',
    scope: 'Opcional',
    purpose: 'Atribuição cartográfica customizada quando VITE_OSM_TILE_URL for definido.',
  },
  {
    name: 'OPENROUTER_API_KEY',
    scope: 'Servidor (Opcional)',
    purpose: 'Chave OpenRouter usada exclusivamente no servidor quando OPENROUTER_AI_AUTHORIZED=true.',
  },
];

const FIRST_ADMIN_SQL = `-- Execute no SQL Editor do Supabase após criar o usuário em Authentication -> Users
-- Substitua o CPF (apenas 11 dígitos), matrícula e e-mail pelos dados reais do primeiro administrador
UPDATE public.profiles
SET
  nome_completo = 'Nome Completo do Administrador',
  cpf = '00000000000',
  matricula_funcional = '000000',
  posto_graduacao = 'Coordenação CIOSP',
  unidade_lotacao = 'CIOSP Central',
  perfil_acesso = 'ADMINISTRADOR',
  status = 'ATIVO',
  must_change_password = false,
  updated_at = now()
WHERE lower(email) = lower('admin@sua-instituicao.gov.br');`;

export function DatabaseSchemaView({ getToken }: DatabaseSchemaViewProps) {
  const [schemaSql, setSchemaSql] = useState<string>('');
  const [migrationSql, setMigrationSql] = useState<string>('');
  const [migration003Sql, setMigration003Sql] = useState<string>('');
  const [activeScript, setActiveScript] = useState<'migration003' | 'migration002' | 'full'>(
    'migration003'
  );
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState<'sql' | 'admin' | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getSchemaSql(getToken)
      .then((res) => {
        if (active) {
          setSchemaSql(res.sql || '');
          setMigrationSql(res.migrationSql || '');
          setMigration003Sql(res.migration003Sql || '');
        }
      })
      .catch(() => {
        if (active) {
          setSchemaSql('-- Consulte /supabase/schema.sql no repositório.');
          setMigrationSql('-- Consulte /supabase/migrations/002_supabase_auth_rbac_profiles.sql no repositório.');
          setMigration003Sql('-- Consulte /supabase/migrations/003_cpf_auth_first_login_password.sql no repositório.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [getToken]);

  const currentSql =
    activeScript === 'migration003'
      ? migration003Sql
      : activeScript === 'migration002'
        ? migrationSql
        : schemaSql;

  const handleCopy = async (text: string, kind: 'sql' | 'admin') => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(kind);
    setTimeout(() => setCopied(null), 2000);
  };

  const handleDownload = () => {
    if (!currentSql) return;
    const blob = new Blob([currentSql], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download =
      activeScript === 'migration003'
        ? '003_cpf_auth_first_login_password.sql'
        : activeScript === 'migration002'
          ? '002_supabase_auth_rbac_profiles.sql'
          : 'ciosp_pulse_supabase_postgis_schema.sql';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-xl font-semibold text-[#0F172A]">
          Base de Dados, Migração RBAC e Configuração Supabase / Vercel
        </h2>
        <p className="text-sm text-[#64748B] mt-1">
          Acesso exclusivo para administradores. Scripts idempotentes e não destrutivos para Supabase Auth, <span className="font-mono text-[#0F172A]">public.profiles</span>, PostGIS e RLS.
        </p>
      </div>

      {/* Step-by-step Migration Guide */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <div className="flex items-center gap-2 mb-4">
          <Cloud className="w-4 h-4 text-[#1D4ED8]" />
          <h3 className="font-display text-base font-semibold text-[#0F172A]">
            Instruções para Executar a Migração no Supabase
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-[#475569]">
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-1.5">
            <p className="font-semibold text-[#0F172A]">1. Executar SQL Idempotente</p>
            <p className="leading-relaxed">
              No Supabase, abra <strong>SQL Editor</strong> e execute <span className="font-mono text-[#0F172A]">002_supabase_auth_rbac_profiles.sql</span> e <span className="font-mono text-[#0F172A]">003_cpf_auth_first_login_password.sql</span> (banco existente) ou <span className="font-mono text-[#0F172A]">schema.sql</span> (instalação nova). Nenhum registro existente é apagado.
            </p>
          </div>
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-1.5">
            <p className="font-semibold text-[#0F172A]">2. Criar o Primeiro Administrador</p>
            <p className="leading-relaxed">
              Vá em <strong>Authentication -&gt; Users -&gt; Add user</strong>, crie o usuário inicial e execute o comando <span className="font-mono">UPDATE public.profiles</span> abaixo informando o <strong>CPF</strong> e a <strong>matrícula</strong> para habilitar o login imediato por CPF como <span className="font-mono">ADMINISTRADOR</span>.
            </p>
          </div>
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-1.5">
            <p className="font-semibold text-[#0F172A]">3. Cadastro por CPF e 1º Acesso</p>
            <p className="leading-relaxed">
              Os demais usuários são cadastrados pelo Administrador com <strong>Nome completo</strong>, <strong>CPF</strong> e <strong>Matrícula</strong>. No 1º login, entram com CPF + Matrícula e são redirecionados para cadastrar uma senha pessoal.
            </p>
          </div>
        </div>
      </div>

      {/* First Admin SQL Promotion Card (Zero hardcoded credentials) */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
            <h3 className="font-display text-base font-semibold text-[#0F172A]">
              Promoção do Primeiro Administrador (SQL Editor)
            </h3>
          </div>
          <button
            type="button"
            onClick={() => void handleCopy(FIRST_ADMIN_SQL, 'admin')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#0F172A] cursor-pointer"
          >
            {copied === 'admin' ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copied === 'admin' ? 'Copiado' : 'Copiar SQL'}
          </button>
        </div>
        <p className="text-xs text-[#64748B]">
          Por segurança, o sistema não possui senhas padrão nem administradores pré-criados no código-fonte.
          Qualquer nova conta nasce como <span className="font-mono">CONSULTA</span> / <span className="font-mono">PENDENTE</span> até autorização explícita.
        </p>
        <pre className="p-4 rounded-lg bg-[#0F172A] text-[#E2E8F0] text-xs font-mono overflow-x-auto leading-relaxed">
          {FIRST_ADMIN_SQL}
        </pre>
      </div>

      {/* Password Recovery & SMTP Notice */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <div className="flex items-center gap-2 mb-3">
          <Mail className="w-4 h-4 text-[#1D4ED8]" />
          <h3 className="font-display text-base font-semibold text-[#0F172A]">
            Configuração de Recuperação de Senha e Envio de E-mails
          </h3>
        </div>
        <ul className="space-y-2 text-xs text-[#475569] list-disc pl-5 leading-relaxed">
          <li>
            <strong>Desabilitar cadastro público:</strong> em <em>Authentication -&gt; Sign In / Providers</em>, desative <em>Allow new users to sign up</em> e desative o provedor <em>Google</em>.
          </li>
          <li>
            <strong>URLs autorizadas:</strong> adicione a URL da Vercel em <em>Site URL</em> e <em>Redirect URLs</em> (<span className="font-mono">https://seu-app.vercel.app/**</span>) para que os links de convite e redefinição abram diretamente a tela de nova senha do CIOSP Pulse.
          </li>
          <li>
            <strong>SMTP institucional:</strong> configure um servidor SMTP customizado no Supabase para evitar o limite de envio do plano gratuito e melhorar a entregabilidade de links seguros.
          </li>
          <li>
            <strong>Migração de UIDs legados:</strong> caso existam registros antigos vinculados a UIDs do Firebase, utilize a função transacional <span className="font-mono text-[#0F172A]">public.migrate_legacy_user_to_supabase(...)</span> somente após verificação manual da identidade do usuário.
          </li>
        </ul>
      </div>

      {/* Environment Variables Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <div className="flex items-center gap-2 mb-3">
          <KeyRound className="w-4 h-4 text-[#1D4ED8]" />
          <h3 className="font-display text-base font-semibold text-[#0F172A]">
            Variáveis de Ambiente Preservadas (Sem Firebase / Google OAuth / Google Maps)
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-[#64748B] uppercase tracking-wider text-[11px]">
                <th className="py-2 pr-4 font-semibold">Variável</th>
                <th className="py-2 pr-4 font-semibold">Escopo</th>
                <th className="py-2 font-semibold">Finalidade</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9] text-[#334155]">
              {ENV_VARS.map((item) => (
                <tr key={item.name}>
                  <td className="py-2.5 pr-4 font-mono text-[#0F172A] whitespace-nowrap">
                    {item.name}
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap font-medium text-[#475569]">
                    {item.scope}
                  </td>
                  <td className="py-2.5 leading-relaxed">{item.purpose}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Table Architecture Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {TABLE_SPECS.map((tbl) => (
          <div
            key={tbl.name}
            className="bg-white border border-[#E2E8F0] rounded-xl p-5 flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                <h3 className="font-mono text-sm font-semibold text-[#0F172A]">{tbl.name}</h3>
              </div>
              <p className="text-xs text-[#64748B] mt-1.5 leading-relaxed">{tbl.purpose}</p>
              <ul className="mt-4 space-y-1.5 border-t border-[#F1F5F9] pt-3">
                {tbl.columns.map((col) => (
                  <li key={col} className="text-xs font-mono text-[#334155]">
                    {col}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ))}
      </div>

      {/* Exportable SQL Viewer (Migration 002 & Full Schema) */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#1D4ED8]" />
            <div>
              <h3 className="font-display text-base font-semibold text-[#0F172A]">
                Scripts SQL Idempotentes para o Supabase SQL Editor
              </h3>
              <p className="text-xs text-[#64748B]">
                Escolha entre a migração 003 (CPF + 1º acesso), 002 (RBAC) ou o schema completo (PostGIS + RBAC + RLS)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
              <button
                type="button"
                onClick={() => setActiveScript('migration003')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  activeScript === 'migration003'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B]'
                }`}
              >
                Migração 003 (CPF)
              </button>
              <button
                type="button"
                onClick={() => setActiveScript('migration002')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  activeScript === 'migration002'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B]'
                }`}
              >
                Migração 002 (RBAC)
              </button>
              <button
                type="button"
                onClick={() => setActiveScript('full')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  activeScript === 'full'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B]'
                }`}
              >
                Schema Completo
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleCopy(currentSql, 'sql')}
              disabled={loading || !currentSql}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#0F172A] transition-colors cursor-pointer"
            >
              {copied === 'sql' ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copied === 'sql' ? 'Copiado' : 'Copiar SQL'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              disabled={loading || !currentSql}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] px-3 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Baixar .sql
            </button>
          </div>
        </div>

        <pre className="p-5 bg-[#0F172A] text-[#E2E8F0] text-xs font-mono overflow-x-auto max-h-[460px] leading-relaxed">
          {loading ? 'Carregando script SQL...' : currentSql}
        </pre>
      </div>
    </div>
  );
}
