import React, { useMemo, useState } from 'react';
import {
  Mail,
  ListTodo,
  RefreshCw,
  Send,
  CheckCircle2,
  UploadCloud,
  DownloadCloud,
  Loader2,
  Settings2,
  CalendarClock,
} from 'lucide-react';
import {
  ActivitiesWorkspaceData,
  ActivityExecutionRecord,
  ActivityResponsible,
} from '../../types';
import {
  AUTO_ACTIVATION_DAY,
  MaterializedActivityAssignment,
  RecentPeriodOption,
  TasksAdoptionReportRow,
  assignmentIncludesEmail,
  formatDateTimeEs,
  formatPeriodLabel,
  formatShortDateEs,
  getGoogleTaskLinkForEmail,
  hasAnyGoogleTaskLink,
} from '../../utils/activities';
import { getNextMonthPeriodKey } from '../../utils/countryHolidays';
import { PREMEX_GOOGLE_TASKS_LIST_TITLE } from '../../services/googleWorkspaceActivities';
import { ActivitiesTasksReportSection } from './ActivitiesTasksReportSection';

export interface ResponsibleDigestGroup {
  responsibleId: string;
  responsibleName: string;
  responsibleEmail: string;
  items: MaterializedActivityAssignment[];
  overdueCount: number;
  upcomingCount: number;
  lastReminderIso?: string;
}

export interface PeriodActivationDbTarget {
  responsible: ActivityResponsible;
  items: MaterializedActivityAssignment[];
  monthlyCount: number;
  quarterlyCount: number;
  otherCount: number;
}

interface ActivitiesWorkspaceSyncViewProps {
  data: ActivitiesWorkspaceData;
  assignments: MaterializedActivityAssignment[];
  tasksAdoptionRows: TasksAdoptionReportRow[];
  remoteCompletedPendingCount: number;
  currentUserEmail?: string | null;
  hasWorkspaceToken: boolean;
  isAdmin: boolean;
  canManageTeam: boolean;
  canOperate: boolean;
  isSyncingGoogleTasks: boolean;
  isConnectingWorkspace: boolean;
  isAutoGoogleTasksEnabled: boolean;
  latestAutoActivatedPeriod: RecentPeriodOption | null;
  periodDispatchRecord?: ActivityExecutionRecord | null;
  activationDbTargets: PeriodActivationDbTarget[];
  resolvedCompletionRecipients: { email: string; nombre: string; origen: string }[];
  onConnectWorkspace: () => Promise<void>;
  onToggleAutoGoogleTasks: (enabled: boolean) => void;
  onRequestPushTasks: (
    items: MaterializedActivityAssignment[],
    scopeLabel: string,
    includeClosureTask?: boolean
  ) => void;
  onPullFromGoogleTasks: () => Promise<void>;
  onRequestSyncRemoteCompletedToMyTasks: () => void;
  onRequestSendSubtleDigest: (group: ResponsibleDigestGroup, customMessage?: string) => void;
  onRequestSendBatchDigests: (groups: ResponsibleDigestGroup[], customMessage?: string) => void;
  onRequestActivateAndNotifyDatabase: (periodKey: string, customMessage?: string) => void;
  onRequestSendAdoptionReminders: (
    targetRows: TasksAdoptionReportRow[],
    customMessage?: string
  ) => void;
  onSwitchToPeriod: (periodKey: string) => void;
  onNavigateConfigRecipients: () => void;
}

export const ActivitiesWorkspaceSyncView: React.FC<ActivitiesWorkspaceSyncViewProps> = ({
  data,
  assignments,
  tasksAdoptionRows,
  remoteCompletedPendingCount,
  currentUserEmail,
  hasWorkspaceToken,
  isAdmin,
  canManageTeam,
  canOperate,
  isSyncingGoogleTasks,
  isConnectingWorkspace,
  isAutoGoogleTasksEnabled,
  latestAutoActivatedPeriod,
  periodDispatchRecord,
  activationDbTargets,
  resolvedCompletionRecipients,
  onConnectWorkspace,
  onToggleAutoGoogleTasks,
  onRequestPushTasks,
  onPullFromGoogleTasks,
  onRequestSyncRemoteCompletedToMyTasks,
  onRequestSendSubtleDigest,
  onRequestSendBatchDigests,
  onRequestActivateAndNotifyDatabase,
  onRequestSendAdoptionReminders,
  onSwitchToPeriod,
  onNavigateConfigRecipients,
}) => {
  const [tasksPushScope, setTasksPushScope] = useState<'mine' | 'all'>(() => {
    if (!canManageTeam) return 'mine';
    const hasMine = assignments.some(
      (a) => a.execution.estado !== 'realizada' && assignmentIncludesEmail(a, currentUserEmail)
    );
    return hasMine ? 'mine' : 'all';
  });

  const [reminderFilter, setReminderFilter] = useState<'upcoming' | 'all_pending'>('all_pending');
  const [customMessage, setCustomMessage] = useState('');
  const [selectedResponsibleIds, setSelectedResponsibleIds] = useState<string[]>([]);

  const pendingAssignments = useMemo(
    () => assignments.filter((a) => a.execution.estado !== 'realizada'),
    [assignments]
  );

  const myPendingAssignments = useMemo(
    () => pendingAssignments.filter((a) => assignmentIncludesEmail(a, currentUserEmail)),
    [pendingAssignments, currentUserEmail]
  );

  const effectiveTasksScope: 'mine' | 'all' = canManageTeam ? tasksPushScope : 'mine';
  const tasksToPush =
    effectiveTasksScope === 'mine' ? myPendingAssignments : pendingAssignments;

  const linkedTasksCount = useMemo(
    () =>
      assignments.filter((a) =>
        currentUserEmail
          ? Boolean(getGoogleTaskLinkForEmail(a.execution, currentUserEmail))
          : hasAnyGoogleTaskLink(a.execution)
      ).length,
    [assignments, currentUserEmail]
  );

  const digestGroups = useMemo<ResponsibleDigestGroup[]>(() => {
    if (!canManageTeam) return [];
    const candidates =
      reminderFilter === 'upcoming'
        ? pendingAssignments.filter(
            (a) => a.trafficLight === 'vencida' || a.trafficLight === 'proxima'
          )
        : pendingAssignments;

    const map = new Map<string, ResponsibleDigestGroup>();
    candidates.forEach((item) => {
      item.responsibles.forEach((resp) => {
        const existing = map.get(resp.id);
        if (existing) {
          existing.items.push(item);
          if (item.trafficLight === 'vencida') existing.overdueCount++;
          if (item.trafficLight === 'proxima') existing.upcomingCount++;
          if (
            item.execution.ultimoRecordatorioIso &&
            (!existing.lastReminderIso ||
              item.execution.ultimoRecordatorioIso > existing.lastReminderIso)
          ) {
            existing.lastReminderIso = item.execution.ultimoRecordatorioIso;
          }
        } else {
          map.set(resp.id, {
            responsibleId: resp.id,
            responsibleName: resp.nombre,
            responsibleEmail: resp.email,
            items: [item],
            overdueCount: item.trafficLight === 'vencida' ? 1 : 0,
            upcomingCount: item.trafficLight === 'proxima' ? 1 : 0,
            lastReminderIso: item.execution.ultimoRecordatorioIso,
          });
        }
      });
    });

    return Array.from(map.values()).sort((a, b) => b.items.length - a.items.length);
  }, [pendingAssignments, reminderFilter, canManageTeam]);

  const toggleResponsibleSelection = (respId: string) => {
    setSelectedResponsibleIds((prev) =>
      prev.includes(respId) ? prev.filter((id) => id !== respId) : [...prev, respId]
    );
  };

  const selectedGroups = useMemo(
    () =>
      digestGroups.filter(
        (g) => selectedResponsibleIds.includes(g.responsibleId) && Boolean(g.responsibleEmail)
      ),
    [digestGroups, selectedResponsibleIds]
  );

  const periodLabel = formatPeriodLabel(data.selectedPeriod);
  const duePeriodLabel = formatPeriodLabel(getNextMonthPeriodKey(data.selectedPeriod));

  return (
    <div className="space-y-6">
      {/* 1. Google Tasks (Mi Cuenta) */}
      <section className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-slate-500 flex flex-wrap items-center gap-2">
              <span className="font-semibold text-emerald-700">{periodLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{linkedTasksCount} en Tasks</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Sync: {formatDateTimeEs(data.lastGoogleTasksSyncIso)}
              </span>
            </div>
            <h3 className="text-base font-extrabold text-slate-900 mt-0.5">
              Google Tasks · {PREMEX_GOOGLE_TASKS_LIST_TITLE}
            </h3>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hasWorkspaceToken ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Google conectado</span>
              </span>
            ) : (
              <button
                type="button"
                disabled={isConnectingWorkspace}
                onClick={onConnectWorkspace}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {isConnectingWorkspace ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>Conectar Google</span>
              </button>
            )}
          </div>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              {canManageTeam && (
                <div className="inline-flex items-center p-1 rounded-xl bg-stone-100 border border-stone-200">
                  <button
                    type="button"
                    onClick={() => setTasksPushScope('mine')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer tabular-nums ${
                      tasksPushScope === 'mine'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Mías ({myPendingAssignments.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTasksPushScope('all')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer tabular-nums ${
                      tasksPushScope === 'all'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Todo ({pendingAssignments.length})
                  </button>
                </div>
              )}

              <button
                type="button"
                disabled={!canOperate || tasksToPush.length === 0 || isSyncingGoogleTasks}
                onClick={() =>
                  onRequestPushTasks(
                    tasksToPush,
                    effectiveTasksScope === 'mine'
                      ? 'tus actividades pendientes'
                      : `todas las pendientes de ${periodLabel}`,
                    true
                  )
                }
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <UploadCloud className="w-4 h-4" />
                <span>Publicar {tasksToPush.length} en Tasks</span>
              </button>

              <button
                type="button"
                disabled={!canOperate || isSyncingGoogleTasks}
                onClick={onPullFromGoogleTasks}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-zinc-900 bg-white hover:bg-stone-50 border border-stone-300 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {isSyncingGoogleTasks ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <DownloadCloud className="w-4 h-4 text-emerald-700" />
                )}
                <span>Sincronizar desde Tasks</span>
              </button>

              {canOperate && remoteCompletedPendingCount > 0 && (
                <button
                  type="button"
                  disabled={isSyncingGoogleTasks}
                  onClick={onRequestSyncRemoteCompletedToMyTasks}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  <ListTodo className="w-3.5 h-3.5" />
                  <span>Completar {remoteCompletedPendingCount} compartida(s)</span>
                </button>
              )}
            </div>

            {canOperate && (
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={isAutoGoogleTasksEnabled}
                  onChange={(e) => onToggleAutoGoogleTasks(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                />
                <span>Carga automática al abrir periodo</span>
              </label>
            )}
          </div>
        </div>
      </section>

      {/* 2. Admin / Encargado: Reporte de Asignación en Google Tasks */}
      {canManageTeam && (
        <ActivitiesTasksReportSection
          periodKey={data.selectedPeriod}
          rows={tasksAdoptionRows}
          canSendEmails={canOperate}
          customMessage={customMessage}
          onRequestSendAdoptionReminders={onRequestSendAdoptionReminders}
        />
      )}

      {/* 3. Admin / Encargado: Activación de Periodo a Correos de su Alcance */}
      {canManageTeam && (
        <section className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500 flex flex-wrap items-center gap-2">
                <span className="font-semibold text-emerald-700">
                  Aviso automático al ingresar desde el día {AUTO_ACTIVATION_DAY}
                </span>
                <span aria-hidden="true">·</span>
                <span>Vencimientos en {duePeriodLabel}</span>
                {periodDispatchRecord?.notificacionCierreEnviadaIso && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-700 font-semibold">
                      Enviado {formatDateTimeEs(periodDispatchRecord.notificacionCierreEnviadaIso)} (
                      {(periodDispatchRecord.notificacionCierreDestinatarios || []).length})
                    </span>
                  </>
                )}
              </div>
              <h3 className="text-base font-extrabold text-slate-900 mt-0.5">
                {isAdmin
                  ? 'Activación del Periodo a la Base de Datos'
                  : 'Activación del Periodo a tu Área / Empresa'}
              </h3>
            </div>

            {canOperate && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {latestAutoActivatedPeriod &&
                  latestAutoActivatedPeriod.key !== data.selectedPeriod && (
                    <button
                      type="button"
                      onClick={() => onSwitchToPeriod(latestAutoActivatedPeriod.key)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl whitespace-nowrap cursor-pointer"
                    >
                      <CalendarClock className="w-3.5 h-3.5" />
                      <span>Abrir {latestAutoActivatedPeriod.label}</span>
                    </button>
                  )}

                <button
                  type="button"
                  disabled={activationDbTargets.length === 0 || isSyncingGoogleTasks}
                  onClick={() =>
                    onRequestActivateAndNotifyDatabase(data.selectedPeriod, customMessage)
                  }
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {periodDispatchRecord?.notificacionCierreEnviadaIso
                      ? `Reenviar activación (${activationDbTargets.length})`
                      : `Activar y enviar a BD (${activationDbTargets.length})`}
                  </span>
                </button>
              </div>
            )}
          </div>

          {activationDbTargets.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No hay responsables activos con correo en la base de datos.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-5 py-2.5">Responsable</th>
                    <th className="px-3 py-2.5">Correo</th>
                    <th className="px-3 py-2.5 text-right tabular-nums">Mensuales</th>
                    <th className="px-3 py-2.5 text-right tabular-nums">Trim. / Otras</th>
                    <th className="px-5 py-2.5 text-right tabular-nums">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {activationDbTargets.map((target) => (
                    <tr key={target.responsible.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-2.5 font-semibold text-slate-900">
                        {target.responsible.nombre}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-slate-600">
                        {target.responsible.email}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                        {target.monthlyCount}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">
                        {target.quarterlyCount + target.otherCount}
                      </td>
                      <td className="px-5 py-2.5 text-right tabular-nums font-bold text-emerald-700">
                        {target.items.length}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* 4. Admin / Encargado: Recordatorios de Cumplimiento por Correo */}
      {canManageTeam && (
        <section className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h3 className="text-base font-extrabold text-slate-900">
                Recordatorios por Gmail
              </h3>
              {isAdmin && (
                <button
                  type="button"
                  onClick={onNavigateConfigRecipients}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline cursor-pointer whitespace-nowrap"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  <span>Destinatarios ({resolvedCompletionRecipients.length})</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="inline-flex items-center p-1 rounded-xl bg-stone-100 border border-stone-200">
                <button
                  type="button"
                  onClick={() => setReminderFilter('upcoming')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    reminderFilter === 'upcoming'
                      ? 'bg-white text-emerald-800 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Urgentes (≤ {data.subtleReminderDaysBefore}d)
                </button>
                <button
                  type="button"
                  onClick={() => setReminderFilter('all_pending')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    reminderFilter === 'all_pending'
                      ? 'bg-white text-emerald-800 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Todas ({pendingAssignments.length})
                </button>
              </div>

              {canOperate && selectedGroups.length > 0 && (
                <button
                  type="button"
                  onClick={() => onRequestSendBatchDigests(selectedGroups, customMessage)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Enviar ({selectedGroups.length})</span>
                </button>
              )}
            </div>
          </div>

          <div className="px-5 py-3 bg-stone-50/70 border-b border-stone-200/80">
            <input
              type="text"
              aria-label="Nota opcional en el correo"
              value={customMessage}
              onChange={(e) => setCustomMessage(e.target.value)}
              placeholder="Nota opcional para incluir en el correo..."
              className="w-full rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25"
            />
          </div>

          {digestGroups.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No hay actividades pendientes en este filtro.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-5 py-2.5 w-10">
                      <span className="sr-only">Seleccionar</span>
                    </th>
                    <th className="px-3 py-2.5">Responsable</th>
                    <th className="px-3 py-2.5">Correo</th>
                    <th className="px-3 py-2.5 text-right tabular-nums">Pendientes</th>
                    <th className="px-3 py-2.5">Último aviso</th>
                    {canOperate && <th className="px-5 py-2.5 text-right">Acción</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {digestGroups.map((group) => {
                    const isSelected = selectedResponsibleIds.includes(group.responsibleId);
                    const hasEmail = Boolean(
                      group.responsibleEmail && group.responsibleEmail.includes('@')
                    );

                    return (
                      <tr
                        key={group.responsibleId}
                        className={isSelected ? 'bg-emerald-50/40' : 'hover:bg-slate-50/70'}
                      >
                        <td className="px-5 py-3">
                          <input
                            type="checkbox"
                            disabled={!hasEmail}
                            checked={isSelected}
                            onChange={() => toggleResponsibleSelection(group.responsibleId)}
                            className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                          />
                        </td>
                        <td className="px-3 py-3 font-semibold text-slate-900">
                          {group.responsibleName}
                        </td>
                        <td className="px-3 py-3 font-mono text-slate-600">
                          {hasEmail ? group.responsibleEmail : 'Sin correo'}
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums">
                          <span className="font-bold text-slate-900">{group.items.length}</span>
                          {(group.overdueCount > 0 || group.upcomingCount > 0) && (
                            <span className="text-[11px] text-amber-700 ml-1.5">
                              ({group.overdueCount > 0 ? `${group.overdueCount} venc.` : ''}
                              {group.overdueCount > 0 && group.upcomingCount > 0 ? ' · ' : ''}
                              {group.upcomingCount > 0 ? `${group.upcomingCount} próx.` : ''})
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-slate-500 tabular-nums">
                          {group.lastReminderIso ? formatDateTimeEs(group.lastReminderIso) : '—'}
                        </td>
                        {canOperate && (
                          <td className="px-5 py-3 text-right">
                            <button
                              type="button"
                              disabled={!hasEmail}
                              onClick={() => onRequestSendSubtleDigest(group, customMessage)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45"
                            >
                              <Mail className="w-3.5 h-3.5 text-emerald-700" />
                              <span>Enviar</span>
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
      )}
    </div>
  );
};
