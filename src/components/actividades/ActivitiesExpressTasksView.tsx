import React from 'react';
import { User } from 'firebase/auth';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  ListTodo,
  Loader2,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import {
  MaterializedActivityAssignment,
  formatPeriodLabel,
  formatShortDateEs,
  getGoogleTaskLinkForEmail,
} from '../../utils/activities';
import { getNextMonthPeriodKey } from '../../utils/countryHolidays';
import { PREMEX_GOOGLE_TASKS_LIST_TITLE } from '../../services/googleWorkspaceActivities';
import { PremexBrandLogo } from '../ModuleIcons';

interface ActivitiesExpressTasksViewProps {
  periodKey: string;
  currentUser: User | null;
  effectiveUserEmail: string;
  hasWorkspaceToken: boolean;
  canOperate: boolean;
  isConnectingWorkspace: boolean;
  isSyncingGoogleTasks: boolean;
  assignments: MaterializedActivityAssignment[];
  unlinkedPendingAssignments: MaterializedActivityAssignment[];
  isClosureLinked: boolean;
  justCompletedSync: boolean;
  feedbackMessage?: { type: 'success' | 'info' | 'error' | 'auth'; message: string } | null;
  onConnectWorkspace: () => Promise<string | null>;
  onRequestPushPending: () => void;
  onPullFromGoogleTasks: () => void;
  onExitExpressMode: () => void;
  onSignOut: () => void;
}

export const ActivitiesExpressTasksView: React.FC<ActivitiesExpressTasksViewProps> = ({
  periodKey,
  currentUser,
  effectiveUserEmail,
  hasWorkspaceToken,
  canOperate,
  isConnectingWorkspace,
  isSyncingGoogleTasks,
  assignments,
  unlinkedPendingAssignments,
  isClosureLinked,
  justCompletedSync,
  feedbackMessage,
  onConnectWorkspace,
  onRequestPushPending,
  onPullFromGoogleTasks,
  onExitExpressMode,
  onSignOut,
}) => {
  const periodLabel = formatPeriodLabel(periodKey);
  const duePeriodLabel = formatPeriodLabel(getNextMonthPeriodKey(periodKey));
  const pendingAssignments = assignments.filter((a) => a.execution.estado !== 'realizada');
  const completedCount = assignments.length - pendingAssignments.length;
  const needsPushCount = unlinkedPendingAssignments.length;
  const allPendingAlreadyLinked =
    pendingAssignments.length > 0 && needsPushCount === 0 && isClosureLinked;

  return (
    <div className="min-h-screen bg-[#F6F7F5] text-zinc-900 flex flex-col">
      <header className="bg-white border-b border-stone-200 px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <PremexBrandLogo className="h-6 w-auto shrink-0" />
          <div className="hidden sm:block h-4 w-px bg-stone-200" />
          <span className="text-xs font-semibold text-zinc-600 truncate">
            Actividades · Carga rápida a Google Tasks
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onExitExpressMode}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-700 hover:text-zinc-900 bg-stone-100 hover:bg-stone-200/80 rounded-xl transition-colors cursor-pointer"
          >
            <span>Ir al panel completo</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>

          {currentUser && (
            <button
              type="button"
              onClick={onSignOut}
              title="Cerrar sesión"
              className="p-2 text-zinc-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          {/* Card Header */}
          <div className="px-6 py-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70">
            <div>
              <div className="text-xs font-semibold text-emerald-700 flex items-center gap-2">
                <span>{periodLabel}</span>
                <span aria-hidden="true">·</span>
                <span>Vencen en {duePeriodLabel}</span>
              </div>
              <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 tracking-tight mt-0.5">
                Cargar mis tareas en Gmail
              </h1>
              <p className="text-xs text-slate-500 mt-1">
                Lista destino: <strong className="text-slate-700">{PREMEX_GOOGLE_TASKS_LIST_TITLE}</strong>
                {effectiveUserEmail ? (
                  <>
                    {' '}
                    · <span className="font-mono">{effectiveUserEmail}</span>
                  </>
                ) : null}
              </p>
            </div>

            <div className="text-xs font-semibold text-slate-600 tabular-nums shrink-0 bg-white border border-slate-200 rounded-xl px-3 py-2">
              {pendingAssignments.length} pendiente(s) · {completedCount} cumplida(s)
            </div>
          </div>

          <div className="p-6 space-y-5">
            {feedbackMessage && (
              <div
                className={`rounded-xl border px-4 py-3 text-xs font-medium flex items-start gap-2.5 ${
                  feedbackMessage.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : feedbackMessage.type === 'error' || feedbackMessage.type === 'auth'
                    ? 'bg-amber-50 border-amber-200 text-amber-950'
                    : 'bg-teal-50 border-teal-200 text-teal-950'
                }`}
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
                <span>{feedbackMessage.message}</span>
              </div>
            )}

            {justCompletedSync || allPendingAlreadyLinked ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-5 space-y-2">
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-900">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  <span>¡Listo! Tus tareas ya están en tu barra lateral de Gmail.</span>
                </div>
                <p className="text-xs text-emerald-800 leading-relaxed">
                  Ya puedes cerrar esta pestaña y marcar cada actividad como completada directamente
                  desde <strong>{PREMEX_GOOGLE_TASKS_LIST_TITLE}</strong> en Gmail.
                </p>
              </div>
            ) : null}

            {/* Task Preview List */}
            {assignments.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-600">
                No tienes actividades asignadas en <strong>{periodLabel}</strong> para tu correo.
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 max-h-[320px] overflow-y-auto">
                {assignments.map((item) => {
                  const isDone = item.execution.estado === 'realizada';
                  const isLinked = Boolean(
                    getGoogleTaskLinkForEmail(item.execution, effectiveUserEmail)
                  );
                  return (
                    <div
                      key={item.executionId}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">
                          <span className="font-mono text-emerald-700 mr-1.5">
                            [{item.society.codigo}]
                          </span>
                          {item.activity.nombre}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2">
                          <span>{item.activity.periodicidad}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            Vence {formatShortDateEs(item.execution.fechaSugerida)}
                          </span>
                        </div>
                      </div>

                      <div className="shrink-0 text-[11px] font-semibold">
                        {isDone ? (
                          <span className="text-emerald-700">Cumplida</span>
                        ) : isLinked ? (
                          <span className="text-emerald-700">En Tasks</span>
                        ) : (
                          <span className="text-amber-700 inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            <span>Por cargar</span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Primary CTA */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              {!canOperate ? (
                <div className="text-xs text-slate-500">
                  Tu perfil es de Solo Consulta; no puede modificar Google Tasks.
                </div>
              ) : !hasWorkspaceToken && (needsPushCount > 0 || !isClosureLinked) ? (
                <button
                  type="button"
                  disabled={isConnectingWorkspace || assignments.length === 0}
                  onClick={() => {
                    onConnectWorkspace().catch(() => {});
                  }}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-bold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isConnectingWorkspace ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ListTodo className="w-4 h-4" />
                  )}
                  <span>
                    Autorizar Google y cargar {needsPushCount > 0 ? needsPushCount : pendingAssignments.length}{' '}
                    tarea(s)
                  </span>
                </button>
              ) : needsPushCount > 0 || (pendingAssignments.length > 0 && !isClosureLinked) ? (
                <button
                  type="button"
                  disabled={isSyncingGoogleTasks}
                  onClick={onRequestPushPending}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isSyncingGoogleTasks ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ListTodo className="w-4 h-4" />
                  )}
                  <span>
                    Cargar {needsPushCount > 0 ? `${needsPushCount} pendiente(s)` : 'tareas'} en Google Tasks
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isSyncingGoogleTasks || !hasWorkspaceToken}
                  onClick={onPullFromGoogleTasks}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-zinc-900 bg-white hover:bg-stone-50 border border-stone-300 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isSyncingGoogleTasks ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <RefreshCw className="w-4 h-4 text-emerald-700" />
                  )}
                  <span>Sincronizar avances desde Google Tasks</span>
                </button>
              )}

              <button
                type="button"
                onClick={onExitExpressMode}
                className="text-xs font-semibold text-slate-500 hover:text-slate-900 text-center cursor-pointer"
              >
                Ver matriz y detalles completos
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
