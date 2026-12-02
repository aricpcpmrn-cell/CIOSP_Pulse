import { useEffect, useState } from 'react';
import { Check, Cloud, Copy, Database, Download, KeyRound, Layers } from 'lucide-react';
import { api } from '../lib/api.ts';

interface DatabaseSchemaViewProps {
  getToken: () => Promise<string>;
}

const TABLE_SPECS = [
  {
    name: 'users',
    purpose: 'Contas autenticadas (sincronizadas com Supabase Auth) e isolamento multiusuário.',
    columns: [
      'id (serial PK)',
      'uid (text unique — auth.users.id)',
      'email (text)',
      'display_name',
      'photo_url',
      'role',
      'created_at / updated_at',
    ],
  },
  {
    name: 'police_reports',
    purpose: 'Cabeçalho de cada relatório PDF/CSV/Excel importado + resumo e insights da IA.',
    columns: [
      'id (serial PK)',
      'user_id (FK -> users)',
      'file_name, title, search_scope',
      'period_start, period_end, issued_by, cco_name, rcap_name',
      'total_pages, total_calls, total_occurrences',
      'total_with_dispatch, total_without_dispatch, total_flagrantes',
      'avg_response_minutes',
      'ai_summary, ai_key_insights, ai_critical_highlights, ai_recommendations, ai_model_used',
    ],
  },
  {
    name: 'report_incidents',
    purpose: 'Ocorrências georreferenciadas com geometria PostGIS SRID 4326 e índice espacial GIST.',
    columns: [
      'id (serial PK)',
      'report_id (FK -> police_reports)',
      'sequence_number, protocol, linked_main_protocol',
      'initial_nature, final_group, final_nature, severity, is_flagrante',
      'triggered_at, occurrence_at, finished_at, trigger_hour, duration_minutes, dispatch_delay_minutes',
      'address, location_type, latitude, longitude, geom (PostGIS Point 4326 + GIST)',
      'agency, battalion, dispatched_units (jsonb), was_dispatched',
      'finalization_category, finalization_reason, narrative, field_report',
    ],
  },
  {
    name: 'report_statistics',
    purpose: 'Dimensões agregadas (bairros, batalhões, VTRs, operadores, naturezas, motivos).',
    columns: [
      'id (serial PK)',
      'report_id (FK -> police_reports)',
      'dimension (bairro, natureza_inicial, natureza_final, empenhos_batalhao, viatura, motivo_finalizacao, ...)',
      'group_name, label',
      'count, secondary_count',
    ],
  },
  {
    name: 'report_vehicles',
    purpose: 'Veículos vinculados às ocorrências (roubados, recuperados, apreendidos ou envolvidos).',
    columns: [
      'id (serial PK)',
      'report_id (FK -> police_reports)',
      'incident_protocol',
      'plate, brand_model, color, involvement',
    ],
  },
  {
    name: 'productivity_tasks',
    purpose: 'Tabela relacional opcional vinculável a relatórios e protocolos (compatível com RLS).',
    columns: [
      'id (serial PK)',
      'user_id (FK -> users)',
      'report_id (FK -> police_reports, nullable)',
      'incident_protocol (nullable)',
      'title, description, status, priority, category',
      'battalion, assignee, due_date, completed_at',
    ],
  },
];

const ENV_VARS = [
  {
    name: 'DATABASE_URL',
    example: 'postgresql://postgres.<ref>:<senha>@aws-0-<regiao>.pooler.supabase.com:6543/postgres',
    scope: 'Servidor',
    purpose: 'String de conexão do Connection Pooler do Supabase (Transaction Mode, porta 6543) usada pelas Serverless Functions da Vercel.',
  },
  {
    name: 'DIRECT_URL',
    example: 'postgresql://postgres:<senha>@db.<ref>.supabase.co:5432/postgres',
    scope: 'Migração',
    purpose: 'Conexão direta PostgreSQL (porta 5432) para executar npx drizzle-kit push caso prefira migrar via CLI.',
  },
  {
    name: 'VITE_SUPABASE_URL',
    example: 'https://<ref>.supabase.co',
    scope: 'Frontend',
    purpose: 'URL pública do projeto Supabase para autenticação no navegador (E-mail/Senha e Google OAuth).',
  },
  {
    name: 'VITE_SUPABASE_ANON_KEY',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6...',
    scope: 'Frontend',
    purpose: 'Chave pública anon do Supabase Auth usada pelo cliente React.',
  },
  {
    name: 'SUPABASE_URL',
    example: 'https://<ref>.supabase.co',
    scope: 'Servidor',
    purpose: 'URL do Supabase usada no backend Serverless (/api/index.ts) para validar tokens JWT.',
  },
  {
    name: 'SUPABASE_SERVICE_ROLE_KEY',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6...',
    scope: 'Servidor',
    purpose: 'Chave privada do servidor para validação segura de sessões no Supabase Auth (nunca exposta ao navegador).',
  },
  {
    name: 'OPENROUTER_API_KEY',
    example: 'sk-or-v1-...',
    scope: 'Servidor',
    purpose: 'Chave da API OpenRouter para análise executiva dos relatórios com NVIDIA Nemotron 3 Ultra.',
  },
  {
    name: 'OPENROUTER_MODEL',
    example: 'nvidia/nemotron-3-ultra-550b-a55b',
    scope: 'Servidor',
    purpose: 'Identificador do modelo NVIDIA Nemotron 3 Ultra no OpenRouter.',
  },
  {
    name: 'APP_URL',
    example: 'https://seu-app.vercel.app',
    scope: 'Servidor',
    purpose: 'URL pública da aplicação na Vercel usada como HTTP-Referer para o OpenRouter.',
  },
  {
    name: 'VITE_OSM_TILE_URL',
    example: 'https://tiles.sua-instituicao.gov.br/{z}/{x}/{y}.png (opcional)',
    scope: 'Opcional',
    purpose: 'Servidor próprio de tiles OpenStreetMap. Se omitido, utiliza CARTO/OSM gratuitamente sem chave de API.',
  },
];

export function DatabaseSchemaView({ getToken }: DatabaseSchemaViewProps) {
  const [sql, setSql] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getSchemaSql(getToken)
      .then((res) => {
        if (active) setSql(res.sql);
      })
      .catch(() => {
        if (active) setSql('-- Consulte o arquivo /supabase/schema.sql no repositório.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [getToken]);

  const handleCopy = async () => {
    if (!sql) return;
    await navigator.clipboard.writeText(sql);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    if (!sql) return;
    const blob = new Blob([sql], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ciosp_pulse_supabase_postgis_schema.sql';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-xl font-semibold text-[#0F172A]">
          Arquitetura Vercel + Supabase (PostGIS) e Mapas Open-Source
        </h2>
        <p className="text-sm text-[#64748B] mt-1">
          Deploy pronto na Vercel (<span className="font-mono text-[#0F172A]">/api/index.ts</span>) com PostgreSQL + PostGIS no Supabase e cartografia Leaflet / OpenStreetMap sem APIs pagas.
        </p>
      </div>

      {/* Deploy Steps Summary */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <div className="flex items-center gap-2 mb-4">
          <Cloud className="w-4 h-4 text-[#1D4ED8]" />
          <h3 className="font-display text-base font-semibold text-[#0F172A]">
            Roteiro de Deploy (Vercel + Supabase + PostGIS)
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-[#475569]">
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-1.5">
            <p className="font-semibold text-[#0F172A]">1. Banco PostGIS e Auth no Supabase</p>
            <p className="leading-relaxed">
              Execute o script <span className="font-mono text-[#0F172A]">supabase/schema.sql</span> no <strong>SQL Editor</strong> para habilitar PostGIS, criar tabelas, coluna espacial <span className="font-mono">geom</span>, funções espaciais e RLS.
            </p>
          </div>
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-1.5">
            <p className="font-semibold text-[#0F172A]">2. Variáveis na Vercel (sem Maps API Key)</p>
            <p className="leading-relaxed">
              Importe o repositório na Vercel (<span className="font-mono text-[#0F172A]">vercel.json</span>) e configure apenas Supabase e OpenRouter. Mapas Leaflet/OSM operam gratuitamente sem cartão de crédito.
            </p>
          </div>
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-1.5">
            <p className="font-semibold text-[#0F172A]">3. URL de Redirecionamento</p>
            <p className="leading-relaxed">
              No Supabase em <strong>Authentication -&gt; URL Configuration</strong>, adicione o domínio final da Vercel em <em>Site URL</em> e <em>Redirect URLs</em>.
            </p>
          </div>
        </div>
      </div>

      {/* Vercel & Supabase Environment Variables Reference */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <div className="flex items-center gap-2 mb-3">
          <KeyRound className="w-4 h-4 text-[#1D4ED8]" />
          <h3 className="font-display text-base font-semibold text-[#0F172A]">
            Variáveis de Ambiente para Vercel e Supabase
          </h3>
        </div>
        <p className="text-xs text-[#64748B] mb-4">
          Configure em <strong>Vercel Project Settings -&gt; Environment Variables</strong>. Nenhuma chave paga de mapas é necessária.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] text-[#64748B] uppercase tracking-wider text-[11px]">
                <th className="py-2 pr-4 font-semibold">Variável</th>
                <th className="py-2 pr-4 font-semibold">Escopo</th>
                <th className="py-2 pr-4 font-semibold">Formato / Exemplo</th>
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
                  <td className="py-2.5 pr-4 font-mono text-[11px] text-[#64748B] max-w-[260px] truncate">
                    {item.example}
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

      {/* Exportable Supabase SQL DDL */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#1D4ED8]" />
            <div>
              <h3 className="font-display text-base font-semibold text-[#0F172A]">
                Script SQL para Supabase + PostGIS (Tabelas + GIST + Funções Espaciais + RLS)
              </h3>
              <p className="text-xs text-[#64748B]">
                Arquivo <span className="font-mono">/supabase/schema.sql</span> pronto para colar no SQL Editor do Supabase
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              disabled={loading || !sql}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#0F172A] transition-colors cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copiado' : 'Copiar SQL'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              disabled={loading || !sql}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] hover:bg-[#1E293B] px-3 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Baixar .sql
            </button>
          </div>
        </div>

        <pre className="p-5 bg-[#0F172A] text-[#E2E8F0] text-xs font-mono overflow-x-auto max-h-[460px] leading-relaxed">
          {loading ? 'Carregando script SQL...' : sql}
        </pre>
      </div>
    </div>
  );
}
