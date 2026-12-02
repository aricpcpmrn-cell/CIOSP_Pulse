import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Eye,
  EyeOff,
  FileText,
  IdCard,
  Info,
  KeyRound,
  Lock,
  MapPin,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { formatCpf, isValidLoginCpf } from '../lib/cpf.ts';

export function LoginScreen() {
  const {
    isConfigured,
    isPasswordRecovery,
    signInWithCpf,
    requestPasswordRecovery,
    updatePassword,
    authError,
    authNotice,
    clearMessages,
  } = useAuth();

  const [view, setView] = useState<'login' | 'recovery'>('login');
  const [cpf, setCpf] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleCpfChange = (raw: string) => {
    setCpf(formatCpf(raw));
    if (localError) setLocalError(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!isValidLoginCpf(cpf)) {
      setLocalError('Informe um CPF válido (11 dígitos).');
      return;
    }
    if (!password) {
      setLocalError('Informe sua senha ou matrícula (primeiro acesso).');
      return;
    }
    setSubmitting(true);
    try {
      await signInWithCpf(cpf, password);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!isValidLoginCpf(cpf)) {
      setLocalError('Informe um CPF válido (11 dígitos).');
      return;
    }
    setSubmitting(true);
    try {
      await requestPasswordRecovery(cpf);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetNewPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (newPassword.length < 8) {
      setLocalError('A nova senha deve conter pelo menos 8 caracteres.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setLocalError('A confirmação de senha não confere.');
      return;
    }
    setSubmitting(true);
    try {
      const ok = await updatePassword(newPassword);
      if (ok) {
        setNewPassword('');
        setConfirmPassword('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = localError || authError;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col lg:flex-row">
      {/* Left Institutional Panel */}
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
            Transforme relatórios policiais em mapas criminais, dashboards e relatórios executivos.
          </h1>
          <p className="mt-5 text-[15px] leading-relaxed text-[#475569] max-w-lg">
            Plataforma de acesso restrito para análise operacional do CIOSP com importação de PDF,
            CSV e Excel, cartografia OpenStreetMap / PostGIS, controle de acesso por perfil e auditoria.
          </p>

          <div className="mt-12 grid grid-cols-1 sm:grid-cols-2 gap-6 max-w-xl">
            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center gap-2 text-[#0F172A] font-medium text-sm">
                <FileText className="w-4 h-4 text-[#1D4ED8]" />
                Importação PDF, CSV e Excel
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64748B]">
                Leitura de protocolos, relatos, veículos e coordenadas GPS originais sem geocodificação externa.
              </p>
            </div>

            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center gap-2 text-[#0F172A] font-medium text-sm">
                <MapPin className="w-4 h-4 text-[#1D4ED8]" />
                Manchas Criminais + PostGIS
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64748B]">
                Mapas de calor Leaflet, clusters e consultas espaciais por raio em PostgreSQL / PostGIS.
              </p>
            </div>

            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center gap-2 text-[#0F172A] font-medium text-sm">
                <BarChart3 className="w-4 h-4 text-[#1D4ED8]" />
                Dashboards e PDF A4 Vetorial
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64748B]">
                Gráficos com filtro cruzado por natureza, horário, batalhão e bairro com relatórios prontos para impressão.
              </p>
            </div>

            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center gap-2 text-[#0F172A] font-medium text-sm">
                <Sparkles className="w-4 h-4 text-[#1D4ED8]" />
                Governança, RBAC e Auditoria
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#64748B]">
                Autenticação por CPF com troca obrigatória de senha no primeiro acesso e políticas RLS no Supabase.
              </p>
            </div>
          </div>
        </div>

        <p className="mt-12 text-xs text-[#94A3B8]">
          CIOSP Pulse · Acesso restrito por CPF · Autenticação exclusiva Supabase Auth
        </p>
      </div>

      {/* Right Sign-in / Recovery Panel */}
      <div className="lg:w-[46%] flex items-center justify-center p-8 lg:p-16">
        <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-xl p-8">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-[#64748B] mb-2">
            <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
            Acesso Institucional Restrito
          </div>

          {!isConfigured && (
            <div className="mt-4 mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <div>
                <p className="font-semibold">Configuração do Supabase Auth pendente</p>
                <p className="mt-0.5 leading-relaxed">
                  Defina <span className="font-mono">VITE_SUPABASE_URL</span> e{' '}
                  <span className="font-mono">VITE_SUPABASE_ANON_KEY</span> no ambiente para
                  habilitar a autenticação por CPF.
                </p>
              </div>
            </div>
          )}

          {isPasswordRecovery ? (
            <>
              <h2 className="font-display text-2xl font-semibold text-[#0F172A]">
                Definir nova senha
              </h2>
              <p className="mt-2 text-sm text-[#64748B] leading-relaxed">
                Escolha uma senha pessoal forte (mínimo 8 caracteres) para concluir a recuperação do seu acesso ao CIOSP Pulse.
              </p>

              {displayError && (
                <div className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                  {displayError}
                </div>
              )}

              {authNotice && (
                <div className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
                  {authNotice}
                </div>
              )}

              <form onSubmit={handleSetNewPasswordSubmit} className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Nova senha pessoal
                  </label>
                  <div className="relative">
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Mínimo 8 caracteres"
                      className="w-full rounded-lg border border-[#CBD5E1] pl-3 pr-10 py-2.5 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                      aria-label={showNewPassword ? 'Ocultar senha' : 'Visualizar senha'}
                    >
                      {showNewPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Confirmar nova senha
                  </label>
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repita a nova senha"
                    className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2.5 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-medium text-sm py-2.5 px-4 transition-colors disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
                >
                  <KeyRound className="w-4 h-4" />
                  {submitting ? 'Salvando senha...' : 'Salvar nova senha'}
                </button>
              </form>
            </>
          ) : view === 'recovery' ? (
            <>
              <h2 className="font-display text-2xl font-semibold text-[#0F172A]">
                Recuperar acesso
              </h2>
              <p className="mt-2 text-sm text-[#64748B] leading-relaxed">
                Informe seu CPF cadastrado. Se houver e-mail institucional vinculado, enviaremos um link seguro; caso contrário, procure o Administrador para redefinir sua senha para o número da matrícula.
              </p>

              {displayError && (
                <div className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                  {displayError}
                </div>
              )}

              {authNotice && (
                <div className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
                  {authNotice}
                </div>
              )}

              <form onSubmit={handleRecoverySubmit} className="mt-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    CPF
                  </label>
                  <div className="relative">
                    <IdCard className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      inputMode="numeric"
                      required
                      maxLength={14}
                      autoComplete="username"
                      value={cpf}
                      onChange={(e) => handleCpfChange(e.target.value)}
                      placeholder="000.000.000-00"
                      className="w-full rounded-lg border border-[#CBD5E1] pl-9 pr-3 py-2.5 text-sm font-mono text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting || !isConfigured}
                  className="w-full rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-medium text-sm py-2.5 px-4 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? 'Processando solicitação...' : 'Solicitar recuperação de senha'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    clearMessages();
                    setLocalError(null);
                    setView('login');
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A] py-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Voltar para o login
                </button>
              </form>
            </>
          ) : (
            <>
              <h2 className="font-display text-2xl font-semibold text-[#0F172A]">
                Entrar com CPF
              </h2>
              <p className="mt-2 text-sm text-[#64748B] leading-relaxed">
                Autentique-se utilizando o CPF e a senha cadastrados pelo administrador do CIOSP Pulse.
              </p>

              <div className="mt-4 rounded-lg border border-blue-200 bg-[#EFF6FF] px-3.5 py-2.5 text-xs text-[#1E3A8A] flex items-start gap-2">
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#1D4ED8]" />
                <p className="leading-relaxed">
                  <strong>Primeiro acesso?</strong> Entre com seu <strong>CPF</strong> e use o{' '}
                  <strong>número da sua matrícula</strong> como senha inicial. Em seguida, você cadastrará sua senha pessoal.
                </p>
              </div>

              {displayError && (
                <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                  {displayError}
                </div>
              )}

              {authNotice && (
                <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
                  {authNotice}
                </div>
              )}

              <form onSubmit={handleLoginSubmit} className="mt-5 space-y-4">
                <div>
                  <label
                    htmlFor="login-cpf"
                    className="block text-xs font-medium text-[#334155] mb-1"
                  >
                    CPF
                  </label>
                  <div className="relative">
                    <IdCard className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-cpf"
                      type="text"
                      inputMode="numeric"
                      required
                      maxLength={14}
                      autoComplete="username"
                      value={cpf}
                      onChange={(e) => handleCpfChange(e.target.value)}
                      placeholder="000.000.000-00"
                      className="w-full rounded-lg border border-[#CBD5E1] pl-9 pr-3 py-2.5 text-sm font-mono text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="login-password"
                      className="block text-xs font-medium text-[#334155]"
                    >
                      Senha (ou matrícula no 1º acesso)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        clearMessages();
                        setLocalError(null);
                        setView('recovery');
                      }}
                      className="text-xs text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      Esqueci minha senha
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Digite sua senha ou matrícula"
                      className="w-full rounded-lg border border-[#CBD5E1] pl-9 pr-10 py-2.5 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                      aria-label={showPassword ? 'Ocultar senha' : 'Visualizar senha'}
                      title={showPassword ? 'Ocultar senha' : 'Visualizar senha'}
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting || !isConfigured}
                  className="w-full rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-medium text-sm py-2.5 px-4 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? 'Autenticando...' : 'Entrar no CIOSP Pulse'}
                </button>
              </form>
            </>
          )}

          <div className="mt-6 pt-6 border-t border-[#E2E8F0] space-y-2 text-xs text-[#64748B]">
            <p>
              <strong>Cadastro público desabilitado:</strong> novas contas são criadas
              exclusivamente por um Administrador com nome completo, CPF e matrícula.
            </p>
            <p>
              Os dados e relatórios permanecem isolados por conta autenticada com proteção RLS no Supabase.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
