import { useMemo, useState } from 'react';
import {
  Clock,
  MapPin,
  Search,
  ShieldAlert,
  Truck,
  X,
} from 'lucide-react';
import { ReportIncident, ReportVehicle } from '../types.ts';
import { resolveIncidentLocation } from '../lib/crimeReportUtils.ts';

interface IncidentsViewProps {
  incidents: ReportIncident[];
  vehicles: ReportVehicle[];
  selectedIncidentId: number | null;
  onSelectIncident: (incident: ReportIncident | null) => void;
}

const SEVERITY_META: Record<
  ReportIncident['severity'],
  { label: string; colorClass: string }
> = {
  critica: { label: 'Crítica', colorClass: 'text-red-700 font-semibold' },
  alta: { label: 'Alta', colorClass: 'text-amber-700 font-medium' },
  media: { label: 'Média', colorClass: 'text-[#1D4ED8] font-medium' },
  baixa: { label: 'Baixa', colorClass: 'text-[#64748B]' },
};

export function IncidentsView({
  incidents,
  vehicles,
  selectedIncidentId,
  onSelectIncident,
}: IncidentsViewProps) {
  const [search, setSearch] = useState('');
  const [severityFilter, setSeverityFilter] = useState<string>('todas');
  const [battalionFilter, setBattalionFilter] = useState<string>('todos');
  const [dispatchFilter, setDispatchFilter] = useState<'todos' | 'com' | 'sem' | 'flagrante'>('todos');

  const activeIncident = useMemo(
    () => incidents.find((i) => i.id === selectedIncidentId) ?? null,
    [incidents, selectedIncidentId]
  );

  const battalions = useMemo(() => {
    const set = new Set<string>();
    incidents.forEach((i) => {
      if (i.battalion) set.add(i.battalion);
    });
    return Array.from(set).sort();
  }, [incidents]);

  const resolvedById = useMemo(() => {
    const map = new Map<number, ReturnType<typeof resolveIncidentLocation>>();
    for (const inc of incidents) {
      map.set(inc.id, resolveIncidentLocation(inc));
    }
    return map;
  }, [incidents]);

  const activeLocation = useMemo(
    () => (activeIncident ? resolvedById.get(activeIncident.id) ?? null : null),
    [activeIncident, resolvedById]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return incidents.filter((inc) => {
      if (severityFilter !== 'todas' && inc.severity !== severityFilter) return false;
      if (battalionFilter !== 'todos' && (inc.battalion ?? '') !== battalionFilter) return false;
      if (dispatchFilter === 'com' && !inc.wasDispatched) return false;
      if (dispatchFilter === 'sem' && inc.wasDispatched) return false;
      if (dispatchFilter === 'flagrante' && !inc.isFlagrante) return false;
      if (!q) return true;
      const loc = resolvedById.get(inc.id);
      return (
        inc.protocol.toLowerCase().includes(q) ||
        (inc.finalNature ?? '').toLowerCase().includes(q) ||
        (inc.finalGroup ?? '').toLowerCase().includes(q) ||
        (inc.address ?? '').toLowerCase().includes(q) ||
        (loc?.address ?? '').toLowerCase().includes(q) ||
        (loc?.neighborhood ?? '').toLowerCase().includes(q) ||
        (inc.battalion ?? '').toLowerCase().includes(q) ||
        (inc.narrative ?? '').toLowerCase().includes(q)
      );
    });
  }, [incidents, search, severityFilter, battalionFilter, dispatchFilter, resolvedById]);

  const linkedVehicles = useMemo(() => {
    if (!activeIncident) return [];
    return vehicles.filter((v) => v.incidentProtocol === activeIncident.protocol);
  }, [vehicles, activeIncident]);

  return (
    <div className="space-y-5">
      {/* Header & Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-semibold text-[#0F172A]">
            Explorador de Ocorrências
          </h2>
          <p className="text-sm text-[#64748B] mt-0.5 tabular-nums">
            Exibindo {filtered.length} de {incidents.length} registros extraídos do relatório PDF
          </p>
        </div>

        {/* Segmented Dispatch Filter */}
        <div className="inline-flex rounded-lg border border-[#E2E8F0] bg-white p-1 self-start">
          {(
            [
              { id: 'todos', label: 'Todos' },
              { id: 'com', label: 'Com Empenho' },
              { id: 'sem', label: 'Sem Empenho' },
              { id: 'flagrante', label: 'Flagrantes' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setDispatchFilter(opt.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                dispatchFilter === opt.id
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Search & Select Filters */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 grid grid-cols-1 md:grid-cols-12 gap-3">
        <div className="md:col-span-6 relative">
          <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por protocolo, natureza, bairro, endereço ou relato..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-[#CBD5E1] rounded-lg bg-white text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>

        <div className="md:col-span-3">
          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            aria-label="Filtrar por gravidade"
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-lg bg-white text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
          >
            <option value="todas">Todas as gravidades</option>
            <option value="critica">Gravidade Crítica</option>
            <option value="alta">Gravidade Alta</option>
            <option value="media">Gravidade Média</option>
            <option value="baixa">Gravidade Baixa</option>
          </select>
        </div>

        <div className="md:col-span-3">
          <select
            value={battalionFilter}
            onChange={(e) => setBattalionFilter(e.target.value)}
            aria-label="Filtrar por batalhão"
            className="w-full px-3 py-2 text-sm border border-[#CBD5E1] rounded-lg bg-white text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
          >
            <option value="todos">Todos os batalhões</option>
            {battalions.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Incidents Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[11px] uppercase tracking-wider text-[#64748B]">
                <th className="py-3 pl-5 pr-3 font-semibold">#</th>
                <th className="py-3 px-3 font-semibold">Protocolo / Horário</th>
                <th className="py-3 px-3 font-semibold">Natureza</th>
                <th className="py-3 px-3 font-semibold">Batalhão / Local</th>
                <th className="py-3 px-3 font-semibold">Empenho</th>
                <th className="py-3 pl-3 pr-5 font-semibold text-right">Gravidade</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9] text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-sm text-[#64748B]">
                    Nenhuma ocorrência encontrada para os filtros aplicados.
                  </td>
                </tr>
              ) : (
                filtered.map((inc) => {
                  const sev = SEVERITY_META[inc.severity];
                  const isSelected = activeIncident?.id === inc.id;
                  const loc = resolvedById.get(inc.id);
                  const displayAddress = loc?.address ?? inc.address ?? 'Endereço não especificado';
                  return (
                    <tr
                      key={inc.id}
                      onClick={() => onSelectIncident(inc)}
                      className={`transition-colors cursor-pointer ${
                        isSelected ? 'bg-blue-50/60' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <td className="py-3.5 pl-5 pr-3 font-mono text-xs text-[#64748B] tabular-nums">
                        {inc.sequenceNumber}
                      </td>
                      <td className="py-3.5 px-3">
                        <p className="font-mono text-xs font-medium text-[#0F172A]">
                          {inc.protocol}
                        </p>
                        <p className="text-xs text-[#64748B] mt-0.5 tabular-nums">
                          {inc.triggeredAt ?? 'Horário não informado'}
                        </p>
                      </td>
                      <td className="py-3.5 px-3 max-w-xs">
                        <p className="text-sm font-medium text-[#0F172A] truncate">
                          {inc.finalNature ?? 'Não classificada'}
                        </p>
                        <p className="text-xs text-[#64748B] truncate mt-0.5">
                          {inc.finalGroup ?? inc.finalizationReason ?? inc.status ?? '—'}
                        </p>
                      </td>
                      <td className="py-3.5 px-3 max-w-[260px]">
                        <p className="text-xs font-medium text-[#0F172A] truncate">
                          {loc?.neighborhood ?? inc.battalion ?? 'Sem batalhão'}
                          {inc.battalion ? ` · ${inc.battalion}` : ''}
                          {inc.isFlagrante ? ' · Flagrante' : ''}
                        </p>
                        <p className="text-xs text-[#64748B] truncate mt-0.5">
                          {displayAddress}
                        </p>
                      </td>
                      <td className="py-3.5 px-3">
                        <p
                          className={`text-xs font-medium ${
                            inc.wasDispatched ? 'text-emerald-700' : 'text-[#64748B]'
                          }`}
                        >
                          {inc.wasDispatched
                            ? `${inc.dispatchedUnits?.length || 1} VTR empenhada`
                            : 'Sem empenho'}
                        </p>
                        {inc.dispatchDelayMinutes !== null && (
                          <p className="text-[11px] font-mono text-[#64748B] tabular-nums mt-0.5">
                            {inc.dispatchDelayMinutes} min despacho
                          </p>
                        )}
                      </td>
                      <td className={`py-3.5 pl-3 pr-5 text-right text-xs ${sev.colorClass}`}>
                        {sev.label}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Slide-over Detail Drawer */}
      {activeIncident && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/35"
          onClick={() => onSelectIncident(null)}
        >
          <div
            className="w-full max-w-2xl bg-white h-full border-l border-[#E2E8F0] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-4">
              <div>
                <p className="font-mono text-xs text-[#1D4ED8] font-medium">
                  Chamado #{activeIncident.sequenceNumber} · {activeIncident.protocol}
                </p>
                <h3 className="font-display text-lg font-semibold text-[#0F172A] mt-1">
                  {activeIncident.finalNature ?? 'Não classificada'}
                </h3>
                <p className="text-xs text-[#64748B] mt-1">
                  {activeIncident.battalion ?? 'Sem batalhão'} ·{' '}
                  <span className={SEVERITY_META[activeIncident.severity].colorClass}>
                    Gravidade {SEVERITY_META[activeIncident.severity].label}
                  </span>
                  {activeIncident.isFlagrante ? ' · Condução em Flagrante' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectIncident(null)}
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer"
                aria-label="Fechar detalhes"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Metadata Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-5 border-b border-[#E2E8F0] text-xs">
                <div className="space-y-1">
                  <p className="text-[#64748B] flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" /> Acionamento / Encerramento
                  </p>
                  <p className="font-mono text-[#0F172A] tabular-nums">
                    {activeIncident.triggeredAt ?? '—'} → {activeIncident.finishedAt ?? '—'}
                  </p>
                  {activeIncident.durationMinutes !== null && (
                    <p className="text-[#64748B] tabular-nums">
                      Duração total: {activeIncident.durationMinutes} min
                      {activeIncident.dispatchDelayMinutes !== null
                        ? ` · Despacho em ${activeIncident.dispatchDelayMinutes} min`
                        : ''}
                    </p>
                  )}
                </div>

                <div className="space-y-1">
                  <p className="text-[#64748B] flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5" /> Localização
                  </p>
                  <p className="text-[#0F172A] leading-snug">
                    {activeLocation?.address ?? activeIncident.address ?? 'Não informado'}
                  </p>
                  {activeLocation && (
                    <p className="text-[11px] text-[#475569]">
                      Bairro: <span className="font-medium text-[#0F172A]">{activeLocation.neighborhood}</span>
                      {' · '}
                      {activeLocation.source === 'narrativa'
                        ? 'Prioridade: Narrativa principal'
                        : activeLocation.source === 'coordenadas'
                          ? 'Georreferenciamento por Lat/Lng'
                          : 'Endereço registrado'}
                    </p>
                  )}
                  {(activeLocation?.latitude ?? activeIncident.latitude) !== null &&
                    (activeLocation?.longitude ?? activeIncident.longitude) !== null && (
                      <p className="font-mono text-[#64748B] tabular-nums">
                        GPS: {(activeLocation?.latitude ?? activeIncident.latitude)!.toFixed(5)},{' '}
                        {(activeLocation?.longitude ?? activeIncident.longitude)!.toFixed(5)}
                      </p>
                    )}
                </div>

                <div className="space-y-1">
                  <p className="text-[#64748B] flex items-center gap-1.5">
                    <Truck className="w-3.5 h-3.5" /> Unidades Empenhadas
                  </p>
                  <p className="text-[#0F172A]">
                    {activeIncident.dispatchedUnits && activeIncident.dispatchedUnits.length > 0
                      ? activeIncident.dispatchedUnits.join(', ')
                      : 'Sem empenho de viatura'}
                  </p>
                </div>

                <div className="space-y-1">
                  <p className="text-[#64748B] flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5" /> Desfecho / Natureza Final
                  </p>
                  <p className="text-[#0F172A]">
                    {activeIncident.finalNature ?? activeIncident.finalizationReason ?? 'Não registrado'}
                  </p>
                  {activeIncident.finalizationCategory && (
                    <p className="text-[#64748B]">{activeIncident.finalizationCategory}</p>
                  )}
                </div>
              </div>

              {/* Linked Vehicles */}
              {linkedVehicles.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-2">
                    Veículos Registrados ({linkedVehicles.length})
                  </h4>
                  <div className="border border-[#E2E8F0] rounded-lg divide-y divide-[#F1F5F9]">
                    {linkedVehicles.map((v) => (
                      <div key={v.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                        <div>
                          <span className="font-mono font-semibold text-[#0F172A]">{v.plate}</span>
                          <span className="text-[#475569] ml-2">{v.brandModel ?? 'Modelo não informado'}</span>
                          {v.color && <span className="text-[#64748B] ml-1.5">· {v.color}</span>}
                        </div>
                        <span className="text-[#1D4ED8] font-medium">{v.involvement ?? 'Envolvido'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Narrative */}
              {activeIncident.narrative && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-2">
                    Descrição Inicial do Chamado
                  </h4>
                  <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-4 text-sm text-[#334155] leading-relaxed whitespace-pre-wrap">
                    {activeIncident.narrative}
                  </div>
                </div>
              )}

              {/* Field Report */}
              {activeIncident.fieldReport && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-2">
                    Relato de Campo (CAD / Sinesp+)
                  </h4>
                  <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-4 text-sm text-[#334155] leading-relaxed whitespace-pre-wrap">
                    {activeIncident.fieldReport}
                  </div>
                </div>
              )}

              {/* Finalization description */}
              {activeIncident.finalizationDescription && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-2">
                    Observação de Finalização
                  </h4>
                  <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-4 text-sm text-[#334155] leading-relaxed">
                    {activeIncident.finalizationDescription}
                  </div>
                </div>
              )}
            </div>

            {/* Drawer Footer */}
            <div className="px-6 py-4 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-3">
              <p className="text-xs text-[#64748B]">
                Solicitante: {activeIncident.callerName ?? 'Anônimo / Não identificado'}
              </p>
              <button
                type="button"
                onClick={() => onSelectIncident(null)}
                className="rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[#0F172A] text-xs font-medium px-4 py-2 transition-colors cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
