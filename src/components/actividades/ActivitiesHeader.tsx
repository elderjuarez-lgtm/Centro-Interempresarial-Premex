import React from 'react';
import { User } from 'firebase/auth';
import {
  Menu,
  Calendar,
  Cloud,
  RefreshCw,
  Check,
  LogOut,
  CheckCircle2,
  Loader2,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { ActiveModuleId, ActivitiesTab, EffectivePermissions } from '../../types';
import {
  buildRecentPeriodOptions,
  formatPeriodLabel,
  formatShortDateEs,
} from '../../utils/activities';
import { ROLE_METADATA } from '../../utils/permissions';

interface ActivitiesHeaderProps {
  activeTab: ActivitiesTab;
  selectedPeriod: string;
  onChangePeriod: (periodKey: string) => void;
  onToggleMobileMenu: () => void;
  isSidebarCollapsed?: boolean;
  onToggleDesktopSidebar?: () => void;
  onSwitchModule: (moduleId: ActiveModuleId) => void;
  currentUser: User | null;
  onSignInWithGoogle: () => void;
  onSignOut: () => void;
  permissions: EffectivePermissions;
  hasUnsavedChanges: boolean;
  isSavingCloud: boolean;
  onSaveToCloud: () => void;
  isSyncingGoogleTasks: boolean;
  onPullFromGoogleTasks: () => void;
}

const TAB_TITLES: Record<ActivitiesTab, string> = {
  matriz: 'Matriz de Actividades',
  pendientes: 'Seguimiento y Tareas',
  sincronizacion: 'Gmail y Google Tasks',
  configuracion: 'Catálogo y Destinatarios',
};

export const ActivitiesHeader: React.FC<ActivitiesHeaderProps> = ({
  activeTab,
  selectedPeriod,
  onChangePeriod,
  onToggleMobileMenu,
  isSidebarCollapsed = false,
  onToggleDesktopSidebar,
  onSwitchModule,
  currentUser,
  onSignInWithGoogle,
  onSignOut,
  permissions,
  hasUnsavedChanges,
  isSavingCloud,
  onSaveToCloud,
  isSyncingGoogleTasks,
  onPullFromGoogleTasks,
}) => {
  const periodOptions = buildRecentPeriodOptions(selectedPeriod);
  const title =
    activeTab === 'pendientes' && !permissions.isAdmin ? 'Mis Actividades' : TAB_TITLES[activeTab];
  const roleLabel = ROLE_METADATA[permissions.role].shortLabel;

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-stone-200 pt-safe print:hidden">
      <div className="px-3 sm:px-6 lg:px-8 min-h-[56px] py-2 flex items-center justify-between gap-2 sm:gap-3">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleMobileMenu}
            className="lg:hidden min-w-[40px] min-h-[40px] -ml-1 inline-flex items-center justify-center text-zinc-600 hover:text-zinc-900 hover:bg-stone-100 rounded-xl cursor-pointer shrink-0"
            aria-label="Abrir menú"
          >
            <Menu className="w-5 h-5" />
          </button>

          {onToggleDesktopSidebar && (
            <button
              type="button"
              onClick={onToggleDesktopSidebar}
              title={isSidebarCollapsed ? 'Mostrar barra lateral' : 'Ocultar barra lateral'}
              aria-label={isSidebarCollapsed ? 'Mostrar barra lateral' : 'Ocultar barra lateral'}
              className={`hidden lg:inline-flex items-center justify-center w-9 h-9 -ml-1 rounded-xl border transition-colors cursor-pointer shrink-0 ${
                isSidebarCollapsed
                  ? 'bg-stone-100 border-stone-200 text-zinc-800 hover:bg-stone-200/80'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900 hover:bg-stone-100'
              }`}
            >
              {isSidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
              <button
                type="button"
                onClick={() => onSwitchModule('launcher')}
                className="hover:text-emerald-700 transition-colors cursor-pointer"
              >
                Premex
              </button>
              <ChevronRight className="w-3 h-3 text-zinc-400" />
              <span className="text-emerald-700 font-semibold">Panel de Actividades</span>
            </div>
            <h2 className="text-sm sm:text-base font-bold text-zinc-900 truncate leading-tight">
              {title}
            </h2>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-stone-50 border border-stone-200">
            <Calendar className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
            <select
              aria-label="Periodo de actividades"
              value={selectedPeriod}
              onChange={(e) => onChangePeriod(e.target.value)}
              className="bg-transparent text-xs font-semibold text-zinc-800 focus:outline-hidden cursor-pointer pr-1"
            >
              {periodOptions.map((opt) => (
                <option
                  key={opt.key}
                  value={opt.key}
                  disabled={!opt.isActive && opt.key !== selectedPeriod}
                >
                  {opt.isActive
                    ? opt.label
                    : `${opt.label} (habilita ${formatShortDateEs(opt.activationDateIso)})`}
                </option>
              ))}
              {!periodOptions.some((o) => o.key === selectedPeriod) && (
                <option value={selectedPeriod}>{formatPeriodLabel(selectedPeriod)}</option>
              )}
            </select>
          </div>

          {!permissions.isReadOnly && (
            <button
              type="button"
              onClick={onPullFromGoogleTasks}
              disabled={isSyncingGoogleTasks}
              title="Sincronizar tareas completadas desde Google Tasks"
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-xl border border-stone-200 bg-white text-emerald-700 hover:bg-emerald-50/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {isSyncingGoogleTasks ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="hidden md:inline">Sync Tasks</span>
            </button>
          )}

          {permissions.canOperate && (
            <button
              type="button"
              onClick={onSaveToCloud}
              disabled={isSavingCloud}
              className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                hasUnsavedChanges
                  ? 'bg-zinc-900 hover:bg-emerald-700 text-white'
                  : 'bg-white hover:bg-stone-50 text-zinc-700 border border-stone-200'
              }`}
            >
              {isSavingCloud ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : hasUnsavedChanges ? (
                <Cloud className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              )}
              <span className="hidden sm:inline">
                {isSavingCloud ? 'Guardando...' : hasUnsavedChanges ? 'Guardar' : 'Guardado'}
              </span>
            </button>
          )}

          {currentUser ? (
            <div className="flex items-center gap-1.5 pl-1 border-l border-stone-200">
              <div
                className="flex items-center gap-2"
                title={`${currentUser.displayName || ''} (${currentUser.email || ''}) · ${roleLabel}`}
              >
                {currentUser.photoURL ? (
                  <img
                    src={currentUser.photoURL}
                    alt={currentUser.displayName || 'Usuario'}
                    className="w-8 h-8 rounded-full border border-stone-200 shrink-0"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-emerald-50 text-emerald-800 flex items-center justify-center text-xs font-bold shrink-0">
                    {(currentUser.displayName || currentUser.email || 'U')[0].toUpperCase()}
                  </div>
                )}
                <div className="hidden xl:block text-left">
                  <div className="text-xs font-semibold text-zinc-800 max-w-[130px] truncate leading-tight">
                    {currentUser.displayName || 'Usuario'}
                  </div>
                  <div className="text-[10px] text-zinc-500 flex items-center gap-1 leading-tight">
                    <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                    <span>{roleLabel}</span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                title="Cerrar sesión"
                className="p-1.5 text-zinc-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignInWithGoogle}
              className="px-3 py-2 text-xs font-semibold bg-zinc-900 text-white rounded-xl hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Iniciar Sesión
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
