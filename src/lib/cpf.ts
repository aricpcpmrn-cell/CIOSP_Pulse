export function normalizeCpf(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/\D/g, '').slice(0, 11);
}

export function formatCpf(value: string | null | undefined): string {
  const digits = normalizeCpf(value);
  if (!digits) return '';
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
  if (digits.length <= 9) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
  }
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
}

export const MASTER_ADMIN_CPF = '00000000000';

export function isMasterCpf(value: string | null | undefined): boolean {
  return normalizeCpf(value) === MASTER_ADMIN_CPF;
}

export function isValidCpf(value: string | null | undefined): boolean {
  const digits = normalizeCpf(value);
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(digits[i]) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  if (remainder !== Number(digits[9])) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  return remainder === Number(digits[10]);
}

export function isValidLoginCpf(value: string | null | undefined): boolean {
  return isMasterCpf(value) || isValidCpf(value);
}

export function buildInternalCpfAuthEmail(cpfDigits: string): string {
  const clean = normalizeCpf(cpfDigits);
  return `${clean}@cpf.ciosp.local`;
}

export function isInternalCpfEmail(email: string | null | undefined): boolean {
  if (!email) return true;
  return email.trim().toLowerCase().endsWith('@cpf.ciosp.local');
}
