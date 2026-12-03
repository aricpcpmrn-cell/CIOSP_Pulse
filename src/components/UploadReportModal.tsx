import React, { useRef, useState } from 'react';
import { FileSpreadsheet, FileText, FileUp, Loader2, Sparkles, X } from 'lucide-react';

interface UploadReportModalProps {
  isOpen: boolean;
  aiAuthorized?: boolean;
  onClose: () => void;
  onUploadFile: (file: File, allowExternalAi: boolean) => Promise<void>;
  onImportSample: () => Promise<void>;
}

const ACCEPTED_EXTS = ['.pdf', '.csv', '.xlsx', '.xls'];

export function UploadReportModal({
  isOpen,
  aiAuthorized = false,
  onClose,
  onUploadFile,
  onImportSample,
}: UploadReportModalProps) {
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [allowExternalAi, setAllowExternalAi] = useState(false);
  const [busyMode, setBusyMode] = useState<'upload' | 'sample' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const isBusy = busyMode !== null;

  const handleFilePick = (file: File | undefined) => {
    setError(null);
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    const isSupported =
      ACCEPTED_EXTS.some((ext) => lowerName.endsWith(ext)) ||
      file.type === 'application/pdf' ||
      file.type === 'text/csv' ||
      file.type === 'application/vnd.ms-excel' ||
      file.type ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    if (!isSupported) {
      setError('Selecione um arquivo PDF (.pdf), CSV (.csv) ou Excel (.xlsx, .xls) válido.');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setError('O arquivo excede o limite de 25 MB.');
      return;
    }
    setSelectedFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (isBusy) return;
    handleFilePick(e.dataTransfer.files?.[0]);
  };

  const handleUploadSubmit = async () => {
    if (!selectedFile || isBusy) return;
    setError(null);
    setBusyMode('upload');
    try {
      await onUploadFile(selectedFile, aiAuthorized && allowExternalAi);
      setSelectedFile(null);
      setAllowExternalAi(false);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Não foi possível processar o arquivo.');
    } finally {
      setBusyMode(null);
    }
  };

  const handleSampleClick = async () => {
    if (isBusy) return;
    setError(null);
    setBusyMode('sample');
    try {
      await onImportSample();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Não foi possível importar o relatório modelo.');
    } finally {
      setBusyMode(null);
    }
  };

  const isSpreadsheet =
    selectedFile !== null &&
    /\.(csv|xlsx|xls)$/i.test(selectedFile.name);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div className="w-full max-w-xl bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E2E8F0]">
          <div>
            <h2 id="upload-modal-title" className="font-display text-lg font-semibold text-[#0F172A]">
              Importar Relatório de Ocorrências (PDF, CSV ou Excel)
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Prioriza coordenadas latitude/longitude originais do arquivo sem geocodificação externa
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors disabled:opacity-40 cursor-pointer"
            aria-label="Fechar janela"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isBusy) setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            onClick={() => !isBusy && inputRef.current?.click()}
            className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors cursor-pointer ${
              dragActive
                ? 'border-[#1D4ED8] bg-blue-50/40'
                : 'border-[#CBD5E1] hover:border-[#94A3B8] bg-[#F8FAFC]'
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept="application/pdf,.pdf,.csv,.xlsx,.xls,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={(e) => handleFilePick(e.target.files?.[0])}
              disabled={isBusy}
            />
            <div className="mx-auto w-11 h-11 rounded-lg bg-white border border-[#E2E8F0] flex items-center justify-center text-[#1D4ED8] mb-3">
              {selectedFile ? (
                isSpreadsheet ? (
                  <FileSpreadsheet className="w-5 h-5" />
                ) : (
                  <FileText className="w-5 h-5" />
                )
              ) : (
                <FileUp className="w-5 h-5" />
              )}
            </div>

            {selectedFile ? (
              <div>
                <p className="text-sm font-medium text-[#0F172A] truncate max-w-md mx-auto">
                  {selectedFile.name}
                </p>
                <p className="text-xs text-[#64748B] mt-1 font-mono tabular-nums">
                  {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB · Clique para trocar o arquivo
                </p>
              </div>
            ) : (
              <div>
                <p className="text-sm font-medium text-[#0F172A]">
                  Arraste o arquivo PDF, CSV ou Excel aqui ou clique para selecionar
                </p>
                <p className="text-xs text-[#64748B] mt-1">
                  Suporta relatórios CIOSP (.pdf) e planilhas (.csv, .xlsx, .xls) com colunas latitude/longitude (até 25 MB)
                </p>
              </div>
            )}
          </div>

          {isBusy && (
            <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] px-4 py-3.5 flex items-center gap-3">
              <Loader2 className="w-4 h-4 text-[#1D4ED8] animate-spin shrink-0" />
              <div className="text-xs">
                <p className="font-medium text-[#0F172A]">
                  {busyMode === 'sample'
                    ? 'Processando relatório modelo CIOSP Natal (83 páginas)...'
                    : 'Lendo arquivo, extraindo coordenadas originais e gerando análise de IA...'}
                </p>
                <p className="text-[#64748B] mt-0.5">
                  Os registros georreferenciados são gravados diretamente no banco PostgreSQL / PostGIS.
                </p>
              </div>
            </div>
          )}

          {/* Institutional AI Confidentiality Notice */}
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3 text-xs text-[#475569]">
            {aiAuthorized ? (
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowExternalAi}
                  onChange={(e) => setAllowExternalAi(e.target.checked)}
                  className="mt-0.5 rounded border-[#CBD5E1]"
                />
                <span>
                  <strong className="text-[#0F172A]">
                    Autorizar síntese via IA externa (OpenRouter) para este arquivo
                  </strong>
                  <span className="block text-[11px] text-[#64748B] mt-0.5">
                    Desmarque para manter o processamento 100% local sem envio de dados policiais a serviços externos.
                  </span>
                </span>
              </label>
            ) : (
              <p className="text-[11px] leading-relaxed">
                <strong className="text-[#0F172A]">Sigilo operacional ativo:</strong> a síntese
                estatística será executada localmente. Nenhum dado policial é enviado à IA externa sem
                habilitação institucional (<span className="font-mono">OPENROUTER_AI_AUTHORIZED=true</span>).
              </p>
            )}
          </div>

          {/* Sample Document Callout */}
          <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#1D4ED8]" />
                Testar com o documento anexado
              </p>
              <p className="text-xs text-[#64748B] mt-0.5">
                RelatorioServico_2026-12-01 (CIOSP Natal · 136 ocorrências finalizadas · 83 páginas)
              </p>
            </div>
            <button
              type="button"
              onClick={handleSampleClick}
              disabled={isBusy}
              className="shrink-0 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[#0F172A] text-xs font-medium px-3.5 py-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              Analisar Relatório Modelo
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 px-6 py-4 border-t border-[#E2E8F0] bg-[#F8FAFC]">
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[#334155] text-sm font-medium px-4 py-2 transition-colors disabled:opacity-50 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleUploadSubmit}
            disabled={!selectedFile || isBusy}
            className="rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-sm font-medium px-4 py-2 transition-colors disabled:opacity-50 cursor-pointer flex items-center gap-2"
          >
            {busyMode === 'upload' && <Loader2 className="w-4 h-4 animate-spin" />}
            Processar e Analisar
          </button>
        </div>
      </div>
    </div>
  );
}
