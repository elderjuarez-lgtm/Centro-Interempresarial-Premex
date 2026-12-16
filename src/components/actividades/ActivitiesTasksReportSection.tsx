import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Mail,
  Search,
  Send,
  X,
} from 'lucide-react';
import {
  TasksAdoptionReportRow,
  exportTasksAdoptionReportToExcel,
  formatDateTimeEs,
  formatPeriodLabel,
} from '../../utils/activities';

interface ActivitiesTasksReportSectionProps {
  periodKey: string;
  rows: TasksAdoptionReportRow[];
  canSendEmails: boolean;
  customMessage?: string;
  onRequestSendAdoptionReminders: (
    targetRows: TasksAdoptionReportRow[],
    customMessage?: string
  ) => void;
}

type AdoptionFilter = 'ALL' | 'PENDING_LOAD' | 'ASSIGNED';

export const ActivitiesTasksReportSection: React.FC<ActivitiesTasksReportSectionProps> = ({
  periodKey,
  rows,
  canSendEmails,
  customMessage,
  onRequestSendAdoptionReminders,
}) => {
  const [statusFilter, setStatusFilter] = useState<AdoptionFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const stats = useMemo(() => {
    const assigned = rows.filter((r) => r.status === 'asignadas').length;
    const partial = rows.filter((r) => r.status === 'parcial').length;
    const unassigned = rows.filter((r) => r.status === 'sin_asignar').length;
    return {
      total: rows.length,
      assigned,
      partial,
      unassigned,
      pendingLoad: partial + unassigned,
    };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter === 'PENDING_LOAD' && row.status === 'asignadas') return false;
      if (statusFilter === 'ASSIGNED' && row.status !== 'asignadas') return false;
      if (q) {
        const hay = `${row.responsibleName} ${row.responsibleEmail} ${row.societies.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, statusFilter, searchQuery]);

  const pendingEmailRows = useMemo(
    () =>
      rows.filter(
        (r) =>
          r.status !== 'asignadas' &&
          Boolean(r.responsibleEmail && r.responsibleEmail.includes('@'))
      ),
    [rows]
  );

  const selectedEmailRows = useMemo(
    () =>
      rows.filter(
        (r) =>
          selectedIds.includes(r.responsibleId) &&
          Boolean(r.responsibleEmail && r.responsibleEmail.includes('@'))
      ),
    [rows, selectedIds]
  );

  const toggleRow = (responsibleId: string) => {
    setSelectedIds((prev) =>
      prev.includes(responsibleId)
        ? prev.filter((id) => id !== responsibleId)
        : [...prev, responsibleId]
    );
  };

  const batchTargets = selectedEmailRows.length > 0 ? selectedEmailRows : pendingEmailRows;
  const periodLabel = formatPeriodLabel(periodKey);

  return (
    <section className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-medium text-slate-500 flex flex-wrap items-center gap-2 tabular-nums">
            <span className="font-semibold text-emerald-700">{periodLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-700 font-semibold">{stats.assigned} asignadas</span>
            <span aria-hidden="true">·</span>
            <span className={stats.pendingLoad > 0 ? 'text-rose-700 font-semibold' : ''}>
              {stats.unassigned} sin asignarse
              {stats.partial > 0 ? ` (${stats.partial} parcial)` : ''}
            </span>
          </div>
          <h3 className="text-base font-extrabold text-slate-900 mt-0.5">
            Reporte de Asignación en Google Tasks
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() => exportTasksAdoptionReportToExcel(periodKey, rows)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-emerald-700" />
            <span>Exportar reporte</span>
          </button>

          {canSendEmails && batchTargets.length > 0 && (
            <button
              type="button"
              onClick={() => onRequestSendAdoptionReminders(batchTargets, customMessage)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {selectedEmailRows.length > 0
                  ? `Recordar carga (${selectedEmailRows.length})`
                  : `Recordar a pendientes (${pendingEmailRows.length})`}
              </span>
            </button>
          )}
        </div>
      </div>

      <div className="px-5 py-3 bg-stone-50/70 border-b border-stone-200/80 flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="inline-flex items-center p-1 rounded-xl bg-stone-100 border border-stone-200 self-start">
          <button
            type="button"
            onClick={() => setStatusFilter('ALL')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
              statusFilter === 'ALL'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Todos ({stats.total})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('PENDING_LOAD')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
              statusFilter === 'PENDING_LOAD'
                ? 'bg-white text-rose-800 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Sin asignarse ({stats.pendingLoad})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('ASSIGNED')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
              statusFilter === 'ASSIGNED'
                ? 'bg-white text-emerald-800 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Ya asignadas ({stats.assigned})
          </button>
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar responsable, correo o sociedad..."
            className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-stone-200 rounded-xl text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Limpiar búsqueda"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {filteredRows.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-500">
          {rows.length === 0
            ? 'No hay actividades asignadas a responsables en este periodo.'
            : 'No hay responsables que coincidan con el filtro seleccionado.'}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs min-w-[780px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                {canSendEmails && (
                  <th className="px-5 py-2.5 w-10">
                    <span className="sr-only">Seleccionar</span>
                  </th>
                )}
                <th className={canSendEmails ? 'px-3 py-2.5' : 'px-5 py-2.5'}>Responsable</th>
                <th className="px-3 py-2.5">Correo</th>
                <th className="px-3 py-2.5 text-right tabular-nums">En Google Tasks</th>
                <th className="px-3 py-2.5">Última carga</th>
                <th className="px-3 py-2.5">Último recordatorio</th>
                <th className="px-3 py-2.5">Estado</th>
                {canSendEmails && <th className="px-5 py-2.5 text-right">Acción</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80">
              {filteredRows.map((row) => {
                const hasEmail = Boolean(row.responsibleEmail && row.responsibleEmail.includes('@'));
                const isSelected = selectedIds.includes(row.responsibleId);
                const needsReminder = row.status !== 'asignadas';

                return (
                  <tr
                    key={row.responsibleId}
                    className={isSelected ? 'bg-emerald-50/40' : 'hover:bg-slate-50/70'}
                  >
                    {canSendEmails && (
                      <td className="px-5 py-3">
                        <input
                          type="checkbox"
                          disabled={!hasEmail}
                          checked={isSelected}
                          onChange={() => toggleRow(row.responsibleId)}
                          className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                        />
                      </td>
                    )}
                    <td className={canSendEmails ? 'px-3 py-3' : 'px-5 py-3'}>
                      <div className="font-semibold text-slate-900">{row.responsibleName}</div>
                      <div className="text-[11px] text-slate-500 truncate max-w-[230px]">
                        {row.societies.join(' · ')}
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono text-slate-600">
                      {hasEmail ? row.responsibleEmail : 'Sin correo'}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums">
                      <span
                        className={`font-bold ${
                          row.status === 'asignadas'
                            ? 'text-emerald-700'
                            : row.status === 'parcial'
                            ? 'text-amber-700'
                            : 'text-slate-900'
                        }`}
                      >
                        {row.syncedCount} / {row.totalCount}
                      </span>
                      {row.closureSynced && (
                        <div className="text-[10px] font-medium text-emerald-700">
                          [CIERRE] activo
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-slate-600 tabular-nums whitespace-nowrap">
                      {row.lastSyncedAtIso ? formatDateTimeEs(row.lastSyncedAtIso) : 'Sin cargar'}
                    </td>
                    <td className="px-3 py-3 text-slate-500 tabular-nums whitespace-nowrap">
                      {row.lastReminderIso ? formatDateTimeEs(row.lastReminderIso) : '—'}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      {row.status === 'asignadas' ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Ya asignadas</span>
                        </span>
                      ) : row.status === 'parcial' ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>Parcial ({row.missingCount} falt.)</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>Sin asignarse</span>
                        </span>
                      )}
                    </td>
                    {canSendEmails && (
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={!hasEmail}
                          onClick={() => onRequestSendAdoptionReminders([row], customMessage)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 ${
                            needsReminder
                              ? 'text-zinc-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200'
                              : 'text-slate-600 bg-white hover:bg-stone-50 border border-stone-200'
                          }`}
                        >
                          <Mail className="w-3.5 h-3.5 text-emerald-700" />
                          <span>{needsReminder ? 'Recordar carga' : 'Reenviar enlace'}</span>
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
