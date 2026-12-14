import React, { useEffect, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Menu,
  ChevronRight,
  ChevronDown,
  Cloud,
  Loader2,
  Download,
  FileSpreadsheet,
  FileJson,
  FileText,
  LogOut,
  RefreshCw,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { ActiveModuleId, ClaraTab, EffectivePermissions } from '../../types';

interface ClaraHeaderProps {
  activeTab: ClaraTab;
  selectedPeriod: string;
  availablePeriods: string[];
  onChangePeriod: (period: string) => void;
  onToggleMobileMenu: () => void;
  isSidebarCollapsed?: boolean;
  onToggleDesktopSidebar?: () => void;
  onSwitchModule: (moduleId: ActiveModuleId) => void;
  onReconcileAll: () => void;
  onDownloadClaraTemplate: () => void;
  onDownloadWmTemplate: () => void;
  onDownloadSapJson: () => void;
  onDownloadSapExcel: () => void;
  onSaveToCloud: () => void;
  isSavingCloud: boolean;
  hasUnsavedChanges: boolean;
  currentUser: User | null;
  onSignInWithGoogle: () => void;
  onSignOut: () => void;
  permissions: EffectivePermissions;
}

const TAB_TITLES: Record<ClaraTab, string> = {
  conciliacion: 'Gastos Conciliados por Consultor y Archivo Modelo',
  bandeja: 'Extracción de Datos Clara y Lectura IA',
  workmanager: 'Extracción Work Manager (:8037), PDFs y Validación',
  contabilizacion: 'Centro de Despacho y Contabilización SAP',
  terceros: 'Catálogo de Terceros y Reglas de Centros de Costo',
  conectores: 'Panel de Control RPA, n8n, Conectores y Bitácora',
};

export const ClaraHeader: React.FC<ClaraHeaderProps> = ({
  activeTab,
  selectedPeriod,
  availablePeriods,
  onChangePeriod,
  onToggleMobileMenu,
  isSidebarCollapsed = false,
  onToggleDesktopSidebar,
  onSwitchModule,
  onReconcileAll,
  onDownloadClaraTemplate,
  onDownloadWmTemplate,
  onDownloadSapJson,
  onDownloadSapExcel,
  onSaveToCloud,
  isSavingCloud,
  hasUnsavedChanges,
  currentUser,
  onSignInWithGoogle,
  onSignOut,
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

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-stone-200 pt-safe">
      <div className="px-3 lg:px-6 min-h-[56px] py-2 flex items-center justify-between gap-2 lg:gap-3">
        <div className="flex items-center gap-2 lg:gap-3 flex-1 min-w-0 overflow-hidden">
          <button
            type="button"
            onClick={onToggleMobileMenu}
            className="lg:hidden min-w-[40px] min-h-[40px] -ml-1 inline-flex items-center justify-center text-zinc-700 hover:bg-stone-100 rounded-xl cursor-pointer shrink-0"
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

          <div className="flex-1 min-w-0 overflow-hidden">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 min-w-0 overflow-hidden">
              <button
                type="button"
                onClick={() => onSwitchModule('launcher')}
                className="hover:text-violet-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Premex
              </button>
              <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
              <span className="text-violet-700 font-semibold truncate">
                Automatización Clara · WM · SAP
              </span>
            </div>
            <h2 className="text-sm lg:text-base font-bold text-zinc-900 tracking-tight truncate leading-tight">
              {TAB_TITLES[activeTab]}
            </h2>
          </div>
        </div>

        <div className="flex items-center gap-1.5 lg:gap-2 shrink-0">
          <select
            aria-label="Filtrar por periodo"
            value={selectedPeriod}
            onChange={(e) => onChangePeriod(e.target.value)}
            className="hidden sm:block min-h-[36px] px-2.5 py-1.5 text-xs font-semibold text-zinc-700 bg-white border border-stone-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-violet-600/30 cursor-pointer"
          >
            <option value="ALL">Todos los periodos</option>
            {availablePeriods.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onReconcileAll}
            className="hidden md:inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Recalcular cruces entre Clara, Facturas IA, Work Manager y Reglas SAP"
          >
            <RefreshCw className="w-3.5 h-3.5 text-violet-700" />
            <span>Recalcular Cruces</span>
          </button>

          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setExportOpen((v) => !v)}
              aria-expanded={exportOpen}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-violet-700" />
              <span className="hidden sm:inline">Exportar</span>
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
            </button>

            {exportOpen && (
              <div className="absolute right-0 mt-1.5 w-60 bg-white border border-stone-200 rounded-xl shadow-lg py-1.5 z-50">
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onDownloadSapJson();
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-semibold text-violet-800 hover:bg-stone-50 flex items-center gap-2.5 cursor-pointer"
                >
                  <FileJson className="w-3.5 h-3.5 text-violet-700 shrink-0" />
                  <span>Paquete JSON Bot SAP</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onDownloadSapExcel();
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-stone-50 flex items-center gap-2.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>Excel Lote Contable SAP</span>
                </button>
                <div className="my-1 border-t border-stone-100" />
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onDownloadClaraTemplate();
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-stone-50 flex items-center gap-2.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span>Plantilla Carga Clara</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportOpen(false);
                    onDownloadWmTemplate();
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-stone-50 flex items-center gap-2.5 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span>Plantilla Work Manager</span>
                </button>
              </div>
            )}
          </div>

          {permissions.canOperate && (
            <button
              type="button"
              onClick={onSaveToCloud}
              disabled={isSavingCloud}
              className={`inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-bold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                isSavingCloud
                  ? 'bg-violet-50 border-violet-200 text-violet-800'
                  : hasUnsavedChanges
                  ? 'bg-zinc-900 border-zinc-900 text-white hover:bg-violet-700 hover:border-violet-700'
                  : 'bg-white border-stone-200 text-emerald-700 hover:bg-stone-50'
              }`}
              title={
                hasUnsavedChanges
                  ? 'Guardar cambios en la nube (Firestore)'
                  : 'Sincronizado en la nube'
              }
            >
              {isSavingCloud ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Cloud className="w-3.5 h-3.5" />
              )}
              <span className="hidden xl:inline">
                {isSavingCloud ? 'Guardando...' : hasUnsavedChanges ? 'Guardar Nube*' : 'En la nube'}
              </span>
            </button>
          )}

          {currentUser ? (
            <div className="hidden lg:flex items-center gap-1.5 pl-2 border-l border-stone-200">
              {currentUser.photoURL ? (
                <img
                  src={currentUser.photoURL}
                  alt={currentUser.displayName || 'Usuario'}
                  title={currentUser.email || 'Usuario Premex'}
                  className="w-7 h-7 rounded-full border border-stone-200"
                />
              ) : (
                <div
                  title={currentUser.email || 'Usuario Premex'}
                  className="w-7 h-7 rounded-full bg-violet-50 text-violet-800 flex items-center justify-center font-bold text-xs"
                >
                  {currentUser.displayName ? currentUser.displayName[0] : 'U'}
                </div>
              )}
              <button
                type="button"
                onClick={onSignOut}
                title="Cerrar sesión"
                className="p-1.5 text-zinc-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onSignInWithGoogle}
              className="hidden lg:inline-flex items-center px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
            >
              Iniciar Sesión
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
