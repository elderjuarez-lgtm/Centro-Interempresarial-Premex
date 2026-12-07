import React, { useEffect, useRef, useState } from 'react';
import {
  Menu,
  FileSpreadsheet,
  Download,
  LogOut,
  CheckCircle2,
  Calendar,
  Save,
  Lock,
  ChevronRight,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  ActiveModuleId,
  ActiveTab,
  ClosedMonthRecord,
  EffectivePermissions,
  EntityMapping,
  ReconciliationScope,
} from '../types';
import { getIntercompanyScopeLabel } from '../utils/demoData';
import { downloadExcelTemplate } from '../utils/excel';
import { ROLE_METADATA } from '../utils/permissions';

interface HeaderProps {
  activeTab: ActiveTab;
  activeScope?: ReconciliationScope;
  onToggleMobileMenu: () => void;
  isSidebarCollapsed?: boolean;
  onToggleDesktopSidebar?: () => void;
  currentUser: User | null;
  onSignInWithGoogle: () => void;
  onSignOut: () => void;
  onOpenGoogleSheetsModal: () => void;
  onOpenSaveModal: () => void;
  hasUnsavedChanges?: boolean;
  hasToken: boolean;
  selectedMonth: string;
  setSelectedMonth: (m: string) => void;
  availableMonths: string[];
  closedMonths?: Record<string, ClosedMonthRecord>;
  entities?: EntityMapping[];
  onSwitchModule?: (moduleId: ActiveModuleId) => void;
  permissions?: EffectivePermissions;
}

const TAB_TITLES: Record<ActiveTab, { title: string; subtitle: string }> = {
  inicio: {
    title: 'Panel General de Conciliación',
    subtitle: 'Visión consolidada de saldos, partidas abiertas y estado de cuadre intercompany',
  },
  empresas: {
    title: 'Empresas a Conciliar',
    subtitle: 'Listado oficial y orden de las empresas que conforman las matrices',
  },
  carga: {
    title: 'Carga de Archivos',
    subtitle: 'Importación de libro Excel con hojas de Cuentas por cobrar y Cuentas por pagar',
  },
  movimientos: {
    title: 'Movimientos Detallados',
    subtitle: 'Auditoría de facturas registradas clasificadas en CXC y CXP',
  },
  conciliacion: {
    title: 'Matrices de Conciliación',
    subtitle: 'Matriz de Cuentas por Cobrar y Matriz de Cuentas por Pagar bilaterales',
  },
  diferencias: {
    title: 'Diferencias de Conciliación',
    subtitle: 'Cálculo de disparidades (CxC - CxP de contraparte) con comentarios editables',
  },
};

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  activeScope = 'internacionales',
  onToggleMobileMenu,
  isSidebarCollapsed = false,
  onToggleDesktopSidebar,
  currentUser,
  onSignInWithGoogle,
  onSignOut,
  onOpenGoogleSheetsModal,
  onOpenSaveModal,
  hasUnsavedChanges = false,
  selectedMonth,
  setSelectedMonth,
  availableMonths,
  closedMonths = {},
  entities = [],
  onSwitchModule,
  permissions,
}) => {
  const [exportOpen, setExportOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!exportOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [exportOpen]);

  const isReadOnly = Boolean(permissions?.isReadOnly);
  const isSelectedMonthClosed = selectedMonth !== 'ALL' && Boolean(closedMonths[selectedMonth]);
  const currentInfo = TAB_TITLES[activeTab] || {
    title: 'Centro Interempresarial',
    subtitle: 'Gestión corporativa',
  };

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-stone-200 pt-safe">
      <div className="px-3 sm:px-6 lg:px-8 min-h-[56px] py-2 flex items-center justify-between gap-2 sm:gap-3">
        {/* Left: Mobile Toggle & Contextual Breadcrumb */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleMobileMenu}
            className="lg:hidden min-w-[40px] min-h-[40px] -ml-1 inline-flex items-center justify-center text-zinc-600 hover:text-zinc-900 hover:bg-stone-100 rounded-xl focus:outline-hidden cursor-pointer shrink-0"
            aria-label="Abrir menú de navegación"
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
              {onSwitchModule ? (
                <button
                  type="button"
                  onClick={() => onSwitchModule('launcher')}
                  className="hover:text-indigo-700 transition-colors cursor-pointer"
                >
                  Premex
                </button>
              ) : (
                <span>Premex</span>
              )}
              <ChevronRight className="w-3 h-3 text-zinc-400" />
              <span className="text-indigo-700 font-semibold truncate">
                Intercompany · {getIntercompanyScopeLabel(activeScope)}
              </span>
              {permissions && !permissions.isAdmin && (
                <>
                  <span className="text-zinc-300">·</span>
                  <span className={isReadOnly ? 'text-amber-700' : 'text-teal-700'}>
                    {ROLE_METADATA[permissions.role].shortLabel}
                  </span>
                </>
              )}
            </div>
            <h2 className="text-sm sm:text-base font-bold text-zinc-900 tracking-tight truncate leading-tight">
              {currentInfo.title}
            </h2>
          </div>
        </div>

        {/* Right: Period, Consolidated Export Menu, Primary Save, Account */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Quick Month / Period Selector */}
          <div
            className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs border ${
              isSelectedMonthClosed
                ? 'bg-stone-100 border-stone-300'
                : 'bg-stone-50 border-stone-200'
            }`}
            title={isSelectedMonthClosed ? 'Mes cerrado permanentemente (Solo lectura)' : 'Seleccionar mes a conciliar'}
          >
            {isSelectedMonthClosed ? (
              <Lock className="w-3.5 h-3.5 text-zinc-700 shrink-0" />
            ) : (
              <Calendar className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
            )}
            <select
              aria-label="Filtrar por mes a conciliar"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className={`bg-transparent font-semibold focus:outline-hidden cursor-pointer text-xs pr-1 ${
                isSelectedMonthClosed ? 'text-zinc-800' : 'text-zinc-900'
              }`}
            >
              <option value="ALL">Todos los Meses</option>
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {closedMonths[m] ? `${m} (Cerrado)` : m}
                </option>
              ))}
            </select>
          </div>

          {/* Consolidated Export Dropdown (Template + Google Sheets) */}
          {!isReadOnly && (
            <div ref={exportMenuRef} className="relative hidden sm:block">
              <button
                type="button"
                onClick={() => setExportOpen((v) => !v)}
                aria-expanded={exportOpen}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-indigo-600" />
                <span>Exportar</span>
                <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
              </button>

              {exportOpen && (
                <div className="absolute right-0 mt-1.5 w-56 bg-white border border-stone-200 rounded-xl shadow-lg py-1.5 z-50">
                  <button
                    type="button"
                    onClick={() => {
                      setExportOpen(false);
                      downloadExcelTemplate(entities);
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-stone-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span>Descargar Plantilla Excel</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportOpen(false);
                      onOpenGoogleSheetsModal();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-stone-50 flex items-center gap-2.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                    <span>Exportar a Google Sheets</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Primary Action: Guardar Conciliación */}
          {!isReadOnly && (
            <button
              type="button"
              onClick={onOpenSaveModal}
              title="Guardar conciliación en la nube y obtener enlace para compartir"
              className="relative inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 sm:px-3.5 py-1.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-indigo-700 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5 text-indigo-200 shrink-0" />
              <span className="hidden sm:inline">Guardar Conciliación</span>
              <span className="sm:hidden">Guardar</span>
              {hasUnsavedChanges && (
                <span
                  className="w-1.5 h-1.5 rounded-full bg-amber-300"
                  title="Hay cambios sin guardar"
                />
              )}
            </button>
          )}

          {/* Google Sign In / Account section */}
          {currentUser ? (
            <div className="flex items-center gap-1.5 pl-2 border-l border-stone-200">
              <div className="flex items-center gap-2" title={currentUser.email || 'Usuario Google'}>
                {currentUser.photoURL ? (
                  <img
                    src={currentUser.photoURL}
                    alt={currentUser.displayName || 'Usuario'}
                    className="w-7 h-7 rounded-full border border-stone-200"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-indigo-50 text-indigo-700 flex items-center justify-center font-bold text-xs">
                    {currentUser.displayName ? currentUser.displayName[0] : 'U'}
                  </div>
                )}
                <div className="hidden xl:block text-left text-xs leading-tight">
                  <div className="font-semibold text-zinc-800 truncate max-w-[120px]">
                    {currentUser.displayName || 'Conectado'}
                  </div>
                  <div className="text-[10px] text-emerald-700 flex items-center gap-1">
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    <span>Conectado</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onSignOut}
                title="Cerrar sesión de Google"
                className="p-1.5 text-zinc-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignInWithGoogle}
              title="Conectar con tu cuenta de Google"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl transition-colors cursor-pointer"
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                />
              </svg>
              <span className="hidden sm:inline">Google</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
