import React, { useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import { UserProfile } from '../types.ts';
import { formatCpf, normalizeCpf } from '../lib/cpf.ts';

interface FirstLoginPasswordScreenProps {
  profile: UserProfile;
  authError: string | null;
  onCompleteFirstPassword: (newPassword: string) => Promise<boolean>;
  onSignOut: () => Promise<void>;
}

export function FirstLoginPasswordScreen({
  profile,
  authError,
  onCompleteFirstPassword,
  onSignOut,
}: FirstLoginPasswordScreenProps) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const normalizedMatricula = (profile.matriculaFuncional || '').trim().toLowerCase();
  const normalizedCpf = normalizeCpf(profile.cpf);

  const hasMinLength = newPassword.length >= 8;
  const differsFromMatricula =
    !newPassword ||
    !normalizedMatricula ||
    newPassword.trim().toLowerCase() !== normalizedMatricula;
  const differsFromCpf =
    !newPassword ||
    !normalizedCpf ||
    !(normalizeCpf(newPassword) === normalizedCpf && newPassword.replace(/\D/g, '').length === 11);
  const passwordsMatch = Boolean(newPassword) && newPassword === confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    if (!hasMinLength) {
      setLocalError('A senha pessoal deve conter pelo menos 8 caracteres.');
      return;
    }
    if (!differsFromMatricula) {
      setLocalError(
        'Sua senha pessoal não pode ser igual ao número da matrícula. Escolha uma nova senha.'
      );
      return;
    }
    if (!differsFromCpf) {
      setLocalError('Sua senha pessoal não pode ser igual ao seu CPF.');
      return;
    }
    if (!passwordsMatch) {
      setLocalError('A confirmação de senha não confere.');
      return;
    }

    setSubmitting(true);
    try {
      await onCompleteFirstPassword(newPassword);
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = localError || authError;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex items-center justify-center p-6">
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="px-7 py-5 border-b border-[#E2E8F0] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#1D4ED8] text-white flex items-center justify-center font-display font-bold text-sm">
              CP
            </div>
            <div>
              <p className="font-display font-semibold text-sm text-[#0F172A]">
                CIOSP Pulse
              </p>
              <p className="text-xs text-[#64748B]">
                Primeiro Acesso — Cadastro de Senha Pessoal
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#475569] cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sair
          </button>
        </div>

        <div className="p-7">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-[#1D4ED8] mb-2">
            <ShieldCheck className="w-4 h-4" />
            Atualização Obrigatória de Credencial
          </div>

          <h1 className="font-display text-2xl font-semibold text-[#0F172A]">
            Cadastre sua senha pessoal
          </h1>
          <p className="mt-2 text-sm text-[#64748B] leading-relaxed">
            Você autenticou utilizando sua matrícula como senha inicial. Para liberar o acesso aos painéis e mapas do CIOSP Pulse, defina uma senha pessoal e intransferível.
          </p>

          {/* Identity summary */}
          <div className="mt-5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <p className="text-[11px] uppercase tracking-wider text-[#64748B]">Usuário</p>
              <p className="font-semibold text-[#0F172A] mt-0.5">{profile.nomeCompleto}</p>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-wider text-[#64748B]">CPF</p>
              <p className="font-mono font-medium text-[#0F172A] mt-0.5">
                {profile.cpf ? formatCpf(profile.cpf) : '-'}
              </p>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-wider text-[#64748B]">Matrícula</p>
              <p className="font-mono font-medium text-[#0F172A] mt-0.5">
                {profile.matriculaFuncional || '-'}
              </p>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-wider text-[#64748B]">Perfil de Acesso</p>
              <p className="font-mono font-medium text-[#1D4ED8] mt-0.5">
                {profile.perfilAcesso}
              </p>
            </div>
          </div>

          {displayError && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
              {displayError}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="first-new-password"
                className="block text-xs font-medium text-[#334155] mb-1"
              >
                Nova senha pessoal *
              </label>
              <div className="relative">
                <input
                  id="first-new-password"
                  type={showPassword ? 'text' : 'password'}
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
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  aria-label={showPassword ? 'Ocultar senha' : 'Visualizar senha'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="first-confirm-password"
                className="block text-xs font-medium text-[#334155] mb-1"
              >
                Confirmar senha pessoal *
              </label>
              <input
                id="first-confirm-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repita sua nova senha pessoal"
                className="w-full rounded-lg border border-[#CBD5E1] px-3 py-2.5 text-sm text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            {/* Password rules checklist */}
            <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 space-y-1.5 text-xs">
              <div
                className={`flex items-center gap-2 ${
                  hasMinLength ? 'text-emerald-700' : 'text-[#64748B]'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                Mínimo de 8 caracteres
              </div>
              <div
                className={`flex items-center gap-2 ${
                  newPassword && differsFromMatricula ? 'text-emerald-700' : 'text-[#64748B]'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                Diferente do número da matrícula funcional
              </div>
              <div
                className={`flex items-center gap-2 ${
                  newPassword && differsFromCpf ? 'text-emerald-700' : 'text-[#64748B]'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                Diferente do seu CPF
              </div>
              <div
                className={`flex items-center gap-2 ${
                  passwordsMatch ? 'text-emerald-700' : 'text-[#64748B]'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                Confirmação de senha idêntica
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-medium text-sm py-2.5 px-4 transition-colors disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
            >
              <KeyRound className="w-4 h-4" />
              {submitting ? 'Salvando senha pessoal...' : 'Salvar senha pessoal e acessar o sistema'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
