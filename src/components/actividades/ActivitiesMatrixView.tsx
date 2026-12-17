import React, { useMemo, useState } from 'react';
import {
  Search,
  Download,
  Plus,
  X,
  Calendar,
  FileSpreadsheet,
} from 'lucide-react';
import {
  ActivityPeriodicity,
  ActivitiesWorkspaceData,
} from '../../types';
import {
  GROUPED_SOCIETY_CODE,
  MaterializedActivityAssignment,
  assignmentIncludesResponsibleId,
  computeSuggestedDateForPeriod,
  doesActivityApplyToPeriod,
  exportActivitiesMatrixToExcel,
  formatApplicableMonthsSummary,
  formatBusinessDayLabel,
  formatPeriodLabel,
  formatShortDateEs,
  getEffectiveResponsibleIdsForCell,
  getGoogleTaskLinkForEmail,
  hasAnyGoogleTaskLink,
  makeExecutionId,
} from '../../utils/activities';
import { normalizeActivityCountry, getNextMonthPeriodKey } from '../../utils/countryHolidays';

interface ActivitiesMatrixViewProps {
  data: ActivitiesWorkspaceData;
  assignments: MaterializedActivityAssignment[];
  currentUserEmail?: string | null;
  isAdmin: boolean;
  canManageTeam?: boolean;
  canOperate: boolean;
  onSelectAssignment: (assignment: MaterializedActivityAssignment) => void;
  onOpenNewActivity: () => void;
  onOpenBulkImport?: () => void;
}

export const ActivitiesMatrixView: React.FC<ActivitiesMatrixViewProps> = ({
  data,
  assignments,
  currentUserEmail,
  isAdmin,
  canManageTeam,
  canOperate,
  onSelectAssignment,
  onOpenNewActivity,
  onOpenBulkImport,
}) => {
  const showTeamView = canManageTeam ?? isAdmin;
  const [searchQuery, setSearchQuery] = useState('');
  const [periodicityFilter, setPeriodicityFilter] = useState<'ALL' | ActivityPeriodicity>('ALL');
  const [societyFilter, setSocietyFilter] = useState<string>('ALL');
  const [responsibleFilter, setResponsibleFilter] = useState<string>('ALL');
  const [onlyPeriodApplicable, setOnlyPeriodApplicable] = useState(true);

  const activeSocieties = useMemo(
    () => data.societies.filter((s) => s.activa),
    [data.societies]
  );

  const allActiveResponsibleIds = useMemo(
    () => data.responsibles.filter((r) => r.activo).map((r) => r.id),
    [data.responsibles]
  );

  const assignmentByExecId = useMemo(
    () => new Map(assignments.map((a) => [a.executionId, a])),
    [assignments]
  );

  const nonApplicablePeriodActivitiesCount = useMemo(
    () =>
      data.activities.filter(
        (act) => act.activa && !doesActivityApplyToPeriod(act, data.selectedPeriod)
      ).length,
    [data.activities, data.selectedPeriod]
  );

  const targetSocieties = useMemo(
    () =>
      societyFilter === 'ALL'
        ? activeSocieties
        : activeSocieties.filter((s) => s.codigo === societyFilter),
    [activeSocieties, societyFilter]
  );

  const filteredActivities = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return data.activities.filter((act) => {
      if (!act.activa) return false;
      if (onlyPeriodApplicable && !doesActivityApplyToPeriod(act, data.selectedPeriod)) {
        return false;
      }
      if (periodicityFilter !== 'ALL' && act.periodicidad !== periodicityFilter) return false;
      if (showTeamView && responsibleFilter !== 'ALL') {
        const hasResp = targetSocieties.some((soc) => {
          const { ids } = getEffectiveResponsibleIdsForCell(act, soc, allActiveResponsibleIds);
          return ids.includes(responsibleFilter);
        });
        if (!hasResp) return false;
      } else if (societyFilter !== 'ALL') {
        const hasSocAssignment = targetSocieties.some((soc) => {
          const { ids } = getEffectiveResponsibleIdsForCell(act, soc, allActiveResponsibleIds);
          return ids.length > 0;
        });
        if (!hasSocAssignment) return false;
      }
      if (q) {
        const matchesName = act.nombre.toLowerCase().includes(q);
        const matchesDesc = (act.descripcion || '').toLowerCase().includes(q);
        if (!matchesName && !matchesDesc) return false;
      }
      return true;
    });
  }, [
    data.activities,
    data.selectedPeriod,
    onlyPeriodApplicable,
    searchQuery,
    periodicityFilter,
    societyFilter,
    responsibleFilter,
    showTeamView,
    targetSocieties,
    allActiveResponsibleIds,
  ]);

  const displayedSocieties = useMemo(() => {
    if (societyFilter !== 'ALL') {
      return targetSocieties;
    }
    if (showTeamView && responsibleFilter !== 'ALL') {
      const relevant = targetSocieties.filter((soc) =>
        filteredActivities.some((act) => {
          const { ids } = getEffectiveResponsibleIdsForCell(act, soc, allActiveResponsibleIds);
          return ids.includes(responsibleFilter);
        })
      );
      return relevant;
    }
    return targetSocieties;
  }, [
    societyFilter,
    targetSocieties,
    showTeamView,
    responsibleFilter,
    filteredActivities,
    allActiveResponsibleIds,
  ]);

  const visibleAssignments = useMemo(() => {
    return assignments.filter((a) => {
      if (periodicityFilter !== 'ALL' && a.activity.periodicidad !== periodicityFilter) {
        return false;
      }
      if (societyFilter !== 'ALL') {
        const matchesSoc =
          a.society.codigo === societyFilter ||
          Boolean(a.groupedSocieties?.some((s) => s.codigo === societyFilter));
        if (!matchesSoc) return false;
      }
      if (
        showTeamView &&
        responsibleFilter !== 'ALL' &&
        !assignmentIncludesResponsibleId(a, responsibleFilter)
      ) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchesName = a.activity.nombre.toLowerCase().includes(q);
        const matchesDesc = (a.activity.descripcion || '').toLowerCase().includes(q);
        if (!matchesName && !matchesDesc) return false;
      }
      return true;
    });
  }, [
    assignments,
    periodicityFilter,
    societyFilter,
    showTeamView,
    responsibleFilter,
    searchQuery,
  ]);

  const kpis = useMemo(() => {
    const total = visibleAssignments.length;
    const completed = visibleAssignments.filter((a) => a.execution.estado === 'realizada').length;
    const overdue = visibleAssignments.filter((a) => a.trafficLight === 'vencida').length;
    const upcoming = visibleAssignments.filter((a) => a.trafficLight === 'proxima').length;
    const linkedTasks = visibleAssignments.filter((a) =>
      currentUserEmail
        ? Boolean(getGoogleTaskLinkForEmail(a.execution, currentUserEmail))
        : hasAnyGoogleTaskLink(a.execution)
    ).length;
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, completed, overdue, upcoming, linkedTasks, pct };
  }, [visibleAssignments, currentUserEmail]);

  const duePeriodLabel = formatPeriodLabel(getNextMonthPeriodKey(data.selectedPeriod));

  return (
    <div className="space-y-4">
      <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-medium">
              <span className="font-semibold text-emerald-700">
                Cierre {formatPeriodLabel(data.selectedPeriod)}
              </span>
              <span aria-hidden="true">·</span>
              <span>Vence en {duePeriodLabel}</span>
            </div>
            <h3 className="text-base font-extrabold text-slate-900 tracking-tight mt-0.5">
              {showTeamView ? 'Matriz por Sociedad' : 'Mis Actividades por Sociedad'}
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => exportActivitiesMatrixToExcel(data, assignments)}
              disabled={assignments.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 text-emerald-700" />
              <span>Exportar Excel</span>
            </button>
            {isAdmin && canOperate && onOpenBulkImport && (
              <button
                type="button"
                onClick={onOpenBulkImport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-emerald-50 border border-slate-200 hover:border-emerald-400 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                <span>Carga Masiva</span>
              </button>
            )}
            {isAdmin && canOperate && (
              <button
                type="button"
                onClick={onOpenNewActivity}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nueva Actividad</span>
              </button>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 grid grid-cols-2 lg:grid-cols-4 gap-4 lg:gap-0 lg:divide-x lg:divide-slate-100">
          <div className="lg:pr-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Cumplido
            </div>
            <div className="mt-1 flex items-baseline gap-2 tabular-nums">
              <span className="text-xl font-extrabold text-emerald-600">{kpis.pct}%</span>
              <span className="text-xs text-slate-500">
                {kpis.completed} de {kpis.total}
              </span>
            </div>
          </div>

          <div className="lg:px-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Pronto a Cumplir
            </div>
            <div className="mt-1 flex items-baseline gap-2 tabular-nums">
              <span className="text-xl font-extrabold text-amber-500">{kpis.upcoming}</span>
              <span className="text-xs text-slate-500">≤ {data.subtleReminderDaysBefore} días</span>
            </div>
          </div>

          <div className="lg:px-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Vencido
            </div>
            <div className="mt-1 flex items-baseline gap-2 tabular-nums">
              <span
                className={`text-xl font-extrabold ${
                  kpis.overdue > 0 ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {kpis.overdue}
              </span>
              <span className="text-xs text-slate-500">fuera de fecha</span>
            </div>
          </div>

          <div className="lg:pl-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              En Google Tasks
            </div>
            <div className="mt-1 flex items-baseline gap-2 tabular-nums">
              <span className="text-xl font-extrabold text-emerald-700">{kpis.linkedTasks}</span>
              <span className="text-xs text-slate-500">sincronizadas</span>
            </div>
          </div>
        </div>

        <div className="px-5 py-3 bg-stone-50/80 border-t border-stone-200/80 flex flex-col md:flex-row md:items-center justify-between gap-2.5">
          <div className="relative flex-1 max-w-md">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar actividad..."
              className="w-full pl-8 pr-8 py-1.5 text-xs bg-white border border-stone-200 rounded-xl text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filtrar periodicidad"
              value={periodicityFilter}
              onChange={(e) => setPeriodicityFilter(e.target.value as 'ALL' | ActivityPeriodicity)}
              className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-stone-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 cursor-pointer"
            >
              <option value="ALL">Todas las periodicidades</option>
              <option value="MENSUAL">Mensual</option>
              <option value="TRIMESTRAL">Trimestral</option>
              <option value="SEMESTRAL">Semestral</option>
              <option value="SEMANAL">Semanal</option>
              <option value="ANUAL">Anual</option>
            </select>

            <select
              aria-label="Filtrar sociedad"
              value={societyFilter}
              onChange={(e) => setSocietyFilter(e.target.value)}
              className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-stone-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 cursor-pointer"
            >
              <option value="ALL">Todas las sociedades</option>
              {activeSocieties.map((s) => (
                <option key={s.id} value={s.codigo}>
                  {s.codigo}
                </option>
              ))}
            </select>

            {showTeamView && (
              <select
                aria-label="Filtrar responsable"
                value={responsibleFilter}
                onChange={(e) => setResponsibleFilter(e.target.value)}
                className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-stone-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 cursor-pointer"
              >
                <option value="ALL">Todos los responsables</option>
                {data.responsibles
                  .filter((r) => r.activo)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.nombre}
                    </option>
                  ))}
              </select>
            )}

            {nonApplicablePeriodActivitiesCount > 0 && (
              <button
                type="button"
                onClick={() => setOnlyPeriodApplicable((v) => !v)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  onlyPeriodApplicable
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100/70'
                    : 'bg-zinc-900 text-white border-zinc-900'
                }`}
              >
                {onlyPeriodApplicable
                  ? `Solo este cierre (${nonApplicablePeriodActivitiesCount} ocultas)`
                  : 'Todo el catálogo'}
              </button>
            )}
          </div>
        </div>
      </section>

      {activeSocieties.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200/90 p-10 text-center text-xs text-slate-500">
          No tienes sociedades ni actividades asignadas a tu correo en el catálogo actual.
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left min-w-[780px]">
              <thead>
                <tr className="bg-[#141820] text-white">
                  <th
                    colSpan={3}
                    className="px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-emerald-300 border-r border-white/15"
                  >
                    Cierre {formatPeriodLabel(data.selectedPeriod)} · Vence {duePeriodLabel}
                  </th>
                  <th
                    colSpan={Math.max(1, displayedSocieties.length)}
                    className="px-4 py-2 text-center text-[11px] font-bold uppercase tracking-widest text-white"
                  >
                    SOCIEDAD / RESPONSABLE
                  </th>
                </tr>
                <tr className="bg-slate-100/95 border-b border-slate-200 text-[11px] font-extrabold uppercase tracking-wider text-slate-700">
                  <th className="sticky left-0 z-10 bg-slate-100/95 px-4 py-3 min-w-[260px] border-r border-slate-200">
                    ACTIVIDADES
                  </th>
                  <th className="px-3 py-3 w-28 border-r border-slate-200">PERIODICIDAD</th>
                  <th className="px-3 py-3 w-32 border-r border-slate-200">DÍA HÁBIL</th>
                  {displayedSocieties.length === 0 ? (
                    <th className="px-3 py-3 text-center min-w-[160px] text-slate-400">
                      SIN ASIGNACIONES
                    </th>
                  ) : (
                    displayedSocieties.map((soc) => (
                      <th
                        key={soc.id}
                        className="px-3 py-3 text-center min-w-[146px] border-r last:border-r-0 border-slate-200"
                      >
                        <div>{soc.codigo}</div>
                        <div className="text-[10px] font-semibold text-slate-500 normal-case tracking-normal mt-0.5">
                          {normalizeActivityCountry(soc.pais)}
                        </div>
                      </th>
                    ))
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 text-xs">
                {filteredActivities.length === 0 || displayedSocieties.length === 0 ? (
                  <tr>
                    <td
                      colSpan={3 + Math.max(1, displayedSocieties.length)}
                      className="px-6 py-12 text-center text-slate-500"
                    >
                      No hay actividades que coincidan con los filtros seleccionados.
                    </td>
                  </tr>
                ) : (
                  filteredActivities.map((act) => {
                    const resolvedDates = Array.from(
                      new Set(
                        displayedSocieties.map((s) =>
                          computeSuggestedDateForPeriod(
                            data.selectedPeriod,
                            act.diaSugerido,
                            s.pais
                          )
                        )
                      )
                    );
                    const uniformDate = resolvedDates.length === 1 ? resolvedDates[0] : null;
                    const countryBreakdownTitle = displayedSocieties
                      .map(
                        (s) =>
                          `${s.codigo} (${normalizeActivityCountry(s.pais)}): ${formatShortDateEs(
                            computeSuggestedDateForPeriod(
                              data.selectedPeriod,
                              act.diaSugerido,
                              s.pais
                            )
                          )}`
                      )
                      .join(' · ');

                    const appliesThisPeriod = doesActivityApplyToPeriod(act, data.selectedPeriod);
                    const groupedItem = act.esProcesoAgrupado
                      ? assignmentByExecId.get(
                          makeExecutionId(data.selectedPeriod, act.id, GROUPED_SOCIETY_CODE)
                        )
                      : undefined;

                    return (
                      <tr
                        key={act.id}
                        className={`transition-colors ${
                          appliesThisPeriod ? 'hover:bg-slate-50/70' : 'bg-slate-50/60 opacity-65'
                        }`}
                      >
                        <td className="sticky left-0 z-10 bg-white px-4 py-3 border-r border-slate-200 align-middle">
                          <div className="font-bold text-slate-900 leading-snug">{act.nombre}</div>
                          {act.esProcesoAgrupado && (
                            <div className="text-[10px] font-semibold text-teal-700 mt-0.5">
                              Proceso agrupado (1 tarea consolidada)
                            </div>
                          )}
                          {!appliesThisPeriod && (
                            <div className="text-[10px] font-semibold text-amber-700 mt-0.5">
                              Aplica: {formatApplicableMonthsSummary(act)}
                            </div>
                          )}
                          {act.descripcion && (
                            <div className="text-[11px] text-slate-500 truncate max-w-[280px] mt-0.5">
                              {act.descripcion}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-3 border-r border-slate-200 align-middle whitespace-nowrap">
                          <span
                            className={`text-[11px] font-bold tracking-wide ${
                              act.periodicidad === 'MENSUAL'
                                ? 'text-emerald-700'
                                : act.periodicidad === 'TRIMESTRAL'
                                ? 'text-teal-700'
                                : 'text-slate-600'
                            }`}
                          >
                            {act.periodicidad}
                          </span>
                          {act.periodicidad !== 'MENSUAL' && act.periodicidad !== 'SEMANAL' && (
                            <div className="text-[10px] font-medium text-slate-500 mt-0.5">
                              {formatApplicableMonthsSummary(act)}
                            </div>
                          )}
                        </td>

                        <td
                          title={countryBreakdownTitle}
                          className="px-3 py-3 border-r border-slate-200 align-middle whitespace-nowrap tabular-nums"
                        >
                          <div className="inline-flex items-center gap-1 font-bold text-slate-800">
                            <Calendar className="w-3 h-3 text-emerald-700" />
                            <span>{formatBusinessDayLabel(act.diaSugerido, true)}</span>
                          </div>
                          <div className="text-[10px] text-slate-500 font-medium mt-0.5">
                            {uniformDate ? formatShortDateEs(uniformDate) : 'Según país'}
                          </div>
                        </td>

                        {act.esProcesoAgrupado ? (
                          (() => {
                            const matchesResp =
                              !showTeamView ||
                              responsibleFilter === 'ALL' ||
                              Boolean(
                                groupedItem &&
                                  assignmentIncludesResponsibleId(groupedItem, responsibleFilter)
                              );
                            const matchesSoc =
                              societyFilter === 'ALL' ||
                              Boolean(
                                groupedItem?.groupedSocieties?.some(
                                  (s) => s.codigo === societyFilter
                                )
                              );

                            if (!groupedItem || !matchesResp || !matchesSoc) {
                              return (
                                <td
                                  colSpan={displayedSocieties.length}
                                  className="p-1.5 border-slate-200/80 align-middle text-center"
                                >
                                  <span className="text-slate-300 text-xs select-none">—</span>
                                </td>
                              );
                            }

                            const isDone = groupedItem.execution.estado === 'realizada';
                            const isOverdue = groupedItem.trafficLight === 'vencida';
                            const isUpcoming = groupedItem.trafficLight === 'proxima';

                            const cellStyle = isDone
                              ? 'bg-emerald-600 border-emerald-700 hover:bg-emerald-700 text-white shadow-2xs'
                              : isOverdue
                              ? 'bg-red-600 border-red-700 hover:bg-red-700 text-white shadow-2xs'
                              : isUpcoming
                              ? 'bg-amber-400 border-amber-500 hover:bg-amber-500 text-amber-950 shadow-2xs'
                              : 'bg-white border-stone-200 hover:border-emerald-600 hover:bg-emerald-50/40 text-slate-900';

                            const subTextClass = isDone
                              ? 'text-emerald-100'
                              : isOverdue
                              ? 'text-red-100'
                              : isUpcoming
                              ? 'text-amber-950/90'
                              : 'text-slate-500';

                            const displayDate = isDone
                              ? formatShortDateEs(
                                  groupedItem.execution.completadaAtIso ||
                                    groupedItem.execution.fechaSugerida
                                )
                              : formatShortDateEs(groupedItem.execution.fechaSugerida);

                            const coveredCodes = (groupedItem.groupedSocieties || []).map(
                              (s) => s.codigo
                            );

                            return (
                              <td
                                colSpan={displayedSocieties.length}
                                className="p-1.5 border-slate-200/80 align-middle"
                              >
                                <button
                                  type="button"
                                  onClick={() => onSelectAssignment(groupedItem)}
                                  title={`Proceso agrupado (${coveredCodes.join(', ')}) · ${groupedItem.responsibleNamesLabel} · ${displayDate}`}
                                  className={`w-full min-h-[54px] px-3.5 py-2 rounded-lg border text-left transition-all cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${cellStyle}`}
                                >
                                  <div className="min-w-0">
                                    <div className="font-bold text-[12px] leading-tight truncate">
                                      {groupedItem.responsibleNamesLabel}
                                    </div>
                                    <div
                                      className={`text-[11px] font-medium truncate mt-0.5 ${subTextClass}`}
                                    >
                                      Consolidado ({coveredCodes.length} soc.):{' '}
                                      {coveredCodes.join(', ')}
                                    </div>
                                  </div>
                                  <span
                                    className={`text-[11px] font-semibold tabular-nums shrink-0 ${subTextClass}`}
                                  >
                                    {displayDate}
                                  </span>
                                </button>
                              </td>
                            );
                          })()
                        ) : (
                          displayedSocieties.map((soc) => {
                            const execId = makeExecutionId(data.selectedPeriod, act.id, soc.codigo);
                            const item = assignmentByExecId.get(execId);
                            const matchesResp =
                              !showTeamView ||
                              responsibleFilter === 'ALL' ||
                              Boolean(
                                item && assignmentIncludesResponsibleId(item, responsibleFilter)
                              );

                            if (!item || !matchesResp) {
                              return (
                                <td
                                  key={soc.id}
                                  className="p-1.5 border-r last:border-r-0 border-slate-200/80 align-middle text-center"
                                >
                                  <span className="text-slate-300 text-xs select-none">—</span>
                                </td>
                              );
                            }

                            const isDone = item.execution.estado === 'realizada';
                            const isOverdue = item.trafficLight === 'vencida';
                            const isUpcoming = item.trafficLight === 'proxima';

                            const cellStyle = isDone
                              ? 'bg-emerald-600 border-emerald-700 hover:bg-emerald-700 text-white shadow-2xs'
                              : isOverdue
                              ? 'bg-red-600 border-red-700 hover:bg-red-700 text-white shadow-2xs'
                              : isUpcoming
                              ? 'bg-amber-400 border-amber-500 hover:bg-amber-500 text-amber-950 shadow-2xs'
                              : 'bg-white border-stone-200 hover:border-emerald-600 hover:bg-emerald-50/40 text-slate-900';

                            const dateTextClass = isDone
                              ? 'text-emerald-100'
                              : isOverdue
                              ? 'text-red-100'
                              : isUpcoming
                              ? 'text-amber-950/90'
                              : 'text-slate-500';

                            const displayDate = isDone
                              ? formatShortDateEs(
                                  item.execution.completadaAtIso || item.execution.fechaSugerida
                                )
                              : formatShortDateEs(item.execution.fechaSugerida);

                            const skippedText =
                              item.businessDayInfo.skippedHolidays.length > 0
                                ? ` · Omite feriados: ${item.businessDayInfo.skippedHolidays
                                    .map((h) => `${formatShortDateEs(h.dateYmd)} (${h.name})`)
                                    .join(', ')}`
                                : '';

                            return (
                              <td
                                key={soc.id}
                                className="p-1.5 border-r last:border-r-0 border-slate-200/80 align-middle"
                              >
                                <button
                                  type="button"
                                  onClick={() => onSelectAssignment(item)}
                                  title={
                                    isDone && item.execution.completadaPorNombre
                                      ? `${item.responsibleNamesLabel} · Cumplida por ${item.execution.completadaPorNombre} (${displayDate})`
                                      : `${item.responsibleNamesLabel} · ${formatBusinessDayLabel(
                                          item.activity.diaSugerido
                                        )} (${item.businessDayInfo.country}): ${displayDate}${skippedText}`
                                  }
                                  className={`w-full min-h-[54px] px-2.5 py-2 rounded-lg border text-left transition-all cursor-pointer flex flex-col justify-between gap-1 ${cellStyle}`}
                                >
                                  <span className="font-bold text-[12px] leading-tight line-clamp-2">
                                    {item.responsibleNamesLabel}
                                  </span>
                                  <span
                                    className={`text-[11px] font-semibold tabular-nums leading-none ${dateTextClass}`}
                                  >
                                    {displayDate}
                                  </span>
                                </button>
                              </td>
                            );
                          })
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-600">
            <div className="flex flex-wrap items-center gap-4 font-medium">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-emerald-600" />
                Cumplido
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-amber-400 border border-amber-500" />
                Pronto
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-red-600" />
                Vencido
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-white border border-slate-300" />
                Programada
              </span>
            </div>
            <span className="tabular-nums text-slate-500">
              {filteredActivities.length} actividad(es) · {displayedSocieties.length} sociedades
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
