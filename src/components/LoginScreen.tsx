import React, { useState } from 'react';
import { BarChart3, FileText, MapPin, ShieldCheck, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

export function LoginScreen() {
  const {
    authProvider,
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    authError,
    authNotice,
  } = useAuth();

  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await signInWithEmail(email.trim(), password);
      } else {
        await signUpWithEmail(email.trim(), password, fullName);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col lg:flex-row">
      {/* Left Narrative Panel */}
      <div className="lg:w-[54%] bg-white border-b lg:border-b-0 lg:border-r border-[#E2E8F0] px-8 py-12 lg:px-16 lg:py-16 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-3 mb-14">
            <div className="w-9 h-9 rounded-lg bg-[#1D4ED8] text-white flex items-center justify-center font-display font-bold text-base">
              CP
            </div>
            <div>
              <p className="font-display font-semibold text-[#0F172A] text-base leading-tight">
                CIOSP Pulse
              </p>
              <p className="text-xs text-[#64748B]">
                Inteligência Operacional e Manchas Criminais
              </p>
            </div>
          </div>

          <h1 className="font-display text-3xl lg:text-4xl font-semibold tracking-tight text-[#0F172A] leading-tight max-w-xl">
            Transforme relatórios policiais em PDF em mapas criminais, dashboards e relatórios executivos.
          </h1>
          <p className="mt-5 text-[15px] leading-relaxed text-[#475569] max-w-lg">
            Importe boletins de serviço completos, extraia automaticamente métricas de chamados, empenhos,
            bairros e coordenadas GPS, gere resumos com NVIDIA Nemotron 3 Ultra e exporte relatórios A4 vetoriais.
          </p>

          <div className="mt-12 grid grid-cols-1 sm:grid-cols-2 gap-6 max-w-xl">
            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center gap-2 text-[#0F172A] font-medium text-sm">
                <FileText className="w-4 h-4 text-[#1D4ED8]" />
                Leitura Estruturada de PDF
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64748B]">
                Extração de tabelas consolidadas, protocolos, relatos de campo, veículos e coordenadas GPS.
              </p>
            </div>

            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center gap-2 text-[#0F172A] font-medium text-sm">
                <Sparkles className="w-4 h-4 text-[#1D4ED8]" />
                Síntese com Nemotron 3 Ultra
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64748B]">
                Resumo automático de plantão, destaques críticos e recomendações táticas via OpenRouter.
              </p>
            </div>

            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center gap-2 text-[#0F172A] font-medium text-sm">
                <BarChart3 className="w-4 h-4 text-[#1D4ED8]" />
                Dashboards Interativos
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64748B]">
                Gráficos com filtro cruzado por natureza, hora, dia da semana, batalhão e bairro salvos no Supabase.
              </p>
            </div>

            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center gap-2 text-[#0F172A] font-medium text-sm">
                <MapPin className="w-4 h-4 text-[#1D4ED8]" />
                Manchas Criminais e PDF A4
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64748B]">
                Mapas de calor interativos e relatório vetorial georreferenciado pronto para impressão.
              </p>
            </div>
          </div>
        </div>

        <p className="mt-12 text-xs text-[#94A3B8]">
          Compatível com relatórios CIOSP / SINESP CAD · Banco PostgreSQL / Supabase isolado por conta
        </p>
      </div>

      {/* Right Sign-in Panel */}
      <div className="lg:w-[46%] flex items-center justify-center p-8 lg:p-16">
        <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-xl p-8">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-[#64748B] mb-2">
            <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
            {authProvider === 'supabase' ? 'Supabase Auth' : 'Acesso Autenticado'}
          </div>
          <h2 className="font-display text-2xl font-semibold text-[#0F172A]">
            {authProvider === 'supabase' && mode === 'signup'
              ? 'Criar conta'
              : 'Entrar no painel'}
          </h2>
          <p className="mt-2 text-sm text-[#64748B] leading-relaxed">
            {authProvider === 'supabase'
              ? 'Acesse com e-mail e senha ou sua conta Google para salvar seus relatórios no Supabase.'
              : 'Faça login com sua conta Google para importar relatórios, gerar análises com IA e salvar seu histórico.'}
          </p>

          {authError && (
            <div className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
              {authError}
            </div>
          )}

          {authNotice && (
            <div className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
              {authNotice}
            </div>
          )}

          {authProvider === 'supabase' && (
            <form onSubmit={handleEmailSubmit} className="mt-6 space-y-3.5">
              {mode === 'signup' && (
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Nome completo
                  </label>
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Ex.: Sgt. Silva"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  E-mail
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="analista@instituicao.gov.br"
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  Senha
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mínimo 6 caracteres"
                  className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-[#0F172A] hover:bg-[#1E293B] text-white font-medium text-sm py-2.5 px-4 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {submitting
                  ? 'Processando...'
                  : mode === 'login'
                    ? 'Entrar com E-mail'
                    : 'Criar Conta'}
              </button>

              <div className="text-center">
                <button
                  type="button"
                  onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}
                  className="text-xs text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  {mode === 'login'
                    ? 'Não tem conta? Cadastre-se agora'
                    : 'Já possui conta? Voltar ao login'}
                </button>
              </div>

              <div className="relative py-2">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-[#E2E8F0]" />
                </div>
                <div className="relative flex justify-center text-[11px] uppercase">
                  <span className="bg-white px-2 text-[#94A3B8]">ou</span>
                </div>
              </div>
            </form>
          )}

          <button
            type="button"
            onClick={signInWithGoogle}
            className={`${
              authProvider === 'supabase' ? 'mt-2' : 'mt-7'
            } w-full flex items-center justify-center gap-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-medium text-sm py-3 px-4 transition-colors cursor-pointer`}
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.47-1.71 4.31-5.27 4.31-3.17 0-5.76-2.63-5.76-5.88s2.59-5.88 5.76-5.88c1.81 0 3.01.77 3.7 1.43l2.52-2.44C16.77 4.1 14.68 3.2 12.17 3.2 7.21 3.2 3.2 7.22 3.2 12.2s4.01 9 8.97 9c5.18 0 8.61-3.64 8.61-8.77 0-.59-.07-1.03-.15-1.33z"
              />
            </svg>
            Continuar com Google
          </button>

          <div className="mt-6 pt-6 border-t border-[#E2E8F0] space-y-2 text-xs text-[#64748B]">
            <p>Seus relatórios, estatísticas e manchas criminais são isolados por conta de usuário.</p>
            <p>Pronto para importar o relatório de exemplo CIOSP Natal imediatamente após o login.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
