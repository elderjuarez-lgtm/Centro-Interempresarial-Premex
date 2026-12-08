import React, { useEffect, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Menu,
  ChevronRight,
  ChevronDown,
  Cloud,
  Loader2,
  Plus,
  Send,
  LogOut,
  FileSpreadsheet,
  FileText,
  Printer,
  Lock,
  Download,
  PanelLeftClose,
  PanelLeftOpen,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';
import {
  ActiveModuleId,
  EffectivePermissions,
  ViaticoLiquidation,
  ViaticosTab,
} from '../../types';

interface ViaticosHeaderProps {
  activeTab: ViaticosTab;
  activeLiquidation: ViaticoLiquidation | null;
  onToggleMobileMenu: () => void;
  isSidebarCollapsed?: boolean;
  onToggleDesktopSidebar?: () => void;
  onSwitchModule: (moduleId: ActiveModuleId) => void;
  onCreateNewLiquidation: () => void;
  onSaveToCloud: () => void;
  onOpenCloseConfirmModal: () => void;
  onOpenCloseEmailModal: () => void;
  onOpenPlanillaPdfPreview: () => void;
  onQuickDownloadExcel: () => void;
  onQuickDownloadPdf: () => void;
  isDownloadingExcel: boolean;
  isDownloadingPdf: boolean;
  isSavingCloud: boolean;
  hasUnsavedChanges: boolean;
  currentUser: User | null;
  onSignInWithGoogle: () => void;
  onSignOut: () => void;
  permissions: EffectivePermissions;
  zoomPercent?: number;
  canZoomOut?: boolean;
  canZoomIn?: boolean;
  onZoomStep?: (direction: -1 | 1) => void;
  onResetZoom?: () => void;
}

export const ViaticosHeader: React.FC<ViaticosHeaderProps> = ({
  activeTab,
  activeLiquidation,
  onToggleMobileMenu,
  isSidebarCollapsed = false,
  onToggleDesktopSidebar,
  onSwitchModule,
  onCreateNewLiquidation,
  onSaveToCloud,
  onOpenCloseConfirmModal,
  onOpenCloseEmailModal,
  onOpenPlanillaPdfPreview,
  onQuickDownloadExcel,
  onQuickDownloadPdf,
  isDownloadingExcel,
  isDownloadingPdf,
  isSavingCloud,
  hasUnsavedChanges,
  currentUser,
  onSignInWithGoogle,
  onSignOut,
  permissions,
  zoomPercent = 100,
  canZoomOut = true,
  canZoomIn = true,
  onZoomStep,
  onResetZoom,
}) => {
  const [exportOpen, setExportOpen] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const zoomMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!exportOpen && !zoomMenuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (exportOpen && exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
      if (zoomMenuOpen && zoomMenuRef.current && !zoomMenuRef.current.contains(e.target as Node)) {
        setZoomMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExportOpen(false);
        setZoomMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [exportOpen, zoomMenuOpen]);

  const statusInfo = (() => {
    if (!activeLiquidation) return null;
    if (activeLiquidation.estado === 'enviada') {
      return {
        text: 'Cerrada y enviada',
        shortText: 'Enviada',
        color: 'text-emerald-700',
      };
    }
    if (activeLiquidation.estado === 'cerrada') {
      return {
        text: 'Cerrada',
        shortText: 'Cerrada',
        color: 'text-sky-700',
      };
    }
    return {
      text: 'Abierta · Editable',
      shortText: 'Abierta',
      color: 'text-amber-700',
    };
  })();

  const canCloseActive = Boolean(
    activeLiquidation &&
      activeLiquidation.estado === 'borrador' &&
      permissions.canOperate
  );

  const hasItems = Boolean(activeLiquidation && activeLiquidation.items.length > 0);

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-stone-200 pt-safe">
      <div className="px-2.5 lg:px-6 min-h-[56px] py-2 flex items-center justify-between gap-2 lg:gap-3">
        {/* Left: Mobile toggle + Breadcrumb + Active Title */}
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
                className="hover:text-teal-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Premex
              </button>
              <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
              <span className="text-teal-700 font-semibold truncate lg:hidden">Viáticos</span>
              <span className="hidden lg:inline text-teal-700 font-semibold truncate">
                Liquidación de Viáticos
              </span>
              {activeTab === 'liquidador' && statusInfo && (
                <>
                  <span className="text-zinc-300 shrink-0">·</span>
                  <span className={`font-semibold truncate ${statusInfo.color}`}>
                    <span className="lg:hidden">{statusInfo.shortText}</span>
                    <span className="hidden lg:inline whitespace-nowrap">{statusInfo.text}</span>
                  </span>
                </>
              )}
            </div>

            <h2 className="text-sm lg:text-base font-bold text-zinc-900 tracking-tight truncate leading-tight">
              {activeTab === 'liquidador'
                ? activeLiquidation
                  ? `${activeLiquidation.lineaLiquidacion || 'Sin título'} · Sem #${activeLiquidation.semana || '-'}`
                  : 'Panel de Liquidadores'
                : activeTab === 'sociedades'
                ? 'Sociedades y Base de Datos Odoo'
                : activeTab === 'cerradas'
                ? 'Liquidaciones Cerradas'
                : activeTab === 'contabilidad'
                ? 'Contabilidad y Odoo'
                : activeTab === 'correos'
                ? 'Listas de Correos y Autorizadores'
                : 'Historial y Consultores'}
            </h2>
          </div>
        </div>

        {/* Right: Compact Zoom, Nueva, Cloud Sync, Consolidated Export Menu, Primary Workflow CTA, Account */}
        <div className="flex items-center gap-1.5 lg:gap-2 shrink-0">
          {onZoomStep && onResetZoom && (
            <div ref={zoomMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setZoomMenuOpen((v) => !v)}
                aria-label={`Zoom de visualización (${zoomPercent}%)`}
                aria-expanded={zoomMenuOpen}
                title={`Zoom: ${zoomPercent}%`}
                className={`inline-flex items-center justify-center gap-1 min-w-[34px] h-9 px-2 rounded-xl border transition-colors cursor-pointer shrink-0 ${
                  zoomMenuOpen || zoomPercent !== 100
                    ? 'bg-teal-50 border-teal-200 text-teal-900'
                    : 'bg-white border-stone-200 text-zinc-600 hover:bg-stone-50 hover:text-zinc-900'
                }`}
              >
                <ZoomIn className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                {zoomPercent !== 100 && (
                  <span className="text-[11px] font-mono font-bold tabular-nums">
                    {zoomPercent}%
                  </span>
                )}
              </button>

              {zoomMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-48 bg-white border border-stone-200 rounded-xl shadow-lg p-2.5 z-50 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-600">
                    <span>Zoom</span>
                    {zoomPercent !== 100 && (
                      <button
                        type="button"
                        onClick={onResetZoom}
                        className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-900 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>100%</span>
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => onZoomStep(-1)}
                      disabled={!canZoomOut}
                      aria-label="Reducir zoom"
                      className="w-9 h-8 inline-flex items-center justify-center rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 text-zinc-700 disabled:opacity-40 cursor-pointer"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={onResetZoom}
                      title="Restablecer al 100%"
                      className="flex-1 h-8 px-2 inline-flex items-center justify-center rounded-lg border border-stone-200 bg-white text-xs font-extrabold font-mono text-zinc-900 tabular-nums cursor-pointer"
                    >
                      {zoomPercent}%
                    </button>
                    <button
                      type="button"
                      onClick={() => onZoomStep(1)}
                      disabled={!canZoomIn}
                      aria-label="Aumentar zoom"
                      className="w-9 h-8 inline-flex items-center justify-center rounded-lg border border-teal-600/30 bg-teal-50 hover:bg-teal-100 text-teal-900 disabled:opacity-40 cursor-pointer"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {permissions.canOperate && permissions.canAccessViaticosPanel('liquidador') && (
            <button
              type="button"
              onClick={onCreateNewLiquidation}
              className="hidden lg:inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Iniciar otra liquidación (semana / moneda) sin cerrar las actuales"
            >
              <Plus className="w-3.5 h-3.5 text-teal-700" />
              <span>Nueva</span>
            </button>
          )}

          {activeLiquidation && activeTab === 'liquidador' && (
            <div ref={exportMenuRef} className="relative hidden lg:block">
              <button
                type="button"
                onClick={() => setExportOpen((v) => !v)}
                disabled={!hasItems}
                aria-expanded={exportOpen}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 disabled:opacity-45 border border-stone-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Descargar Excel, PDF o enviar liquidación por correo"
              >
                {isDownloadingExcel || isDownloadingPdf ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-teal-700" />
                )}
                <span>Exportar</span>
                <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
              </button>

              {exportOpen && (
                <div className="absolute right-0 mt-1.5 w-56 bg-white border border-stone-200 rounded-xl shadow-lg py-1.5 z-50">
                  <button
                    type="button"
                    disabled={!hasItems}
                    onClick={() => {
                      setExportOpen(false);
                      onOpenPlanillaPdfPreview();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-stone-50 disabled:opacity-40 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                    <span>Vista PDF (Planilla)</span>
                  </button>
                  <button
                    type="button"
                    disabled={!hasItems || isDownloadingExcel}
                    onClick={() => {
                      setExportOpen(false);
                      onQuickDownloadExcel();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-stone-50 disabled:opacity-40 flex items-center gap-2.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    <span>Descargar Excel Premex</span>
                  </button>
                  <button
                    type="button"
                    disabled={!hasItems || isDownloadingPdf}
                    onClick={() => {
                      setExportOpen(false);
                      onQuickDownloadPdf();
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-700 hover:bg-stone-50 disabled:opacity-40 flex items-center gap-2.5 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-rose-700 shrink-0" />
                    <span>Descargar PDF Compilado</span>
                  </button>
                  {canCloseActive && (
                    <>
                      <div className="my-1 border-t border-stone-100" />
                      <button
                        type="button"
                        disabled={!hasItems}
                        onClick={() => {
                          setExportOpen(false);
                          onOpenCloseEmailModal();
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-semibold text-teal-800 hover:bg-stone-50 disabled:opacity-40 flex items-center gap-2.5 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                        <span>Enviar Correo con Soportes</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {permissions.canOperate && (
            <button
              type="button"
              onClick={onSaveToCloud}
              disabled={isSavingCloud}
              aria-label={isSavingCloud ? 'Sincronizando en la nube' : 'Respaldar en la nube'}
              className={`inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] lg:min-w-0 lg:min-h-[36px] px-2.5 lg:px-3 py-1.5 text-xs font-semibold rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                isSavingCloud
                  ? 'bg-teal-50 border-teal-200 text-teal-800'
                  : hasUnsavedChanges
                  ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                  : 'bg-white border-stone-200 text-emerald-700 hover:bg-stone-50'
              }`}
              title={
                isSavingCloud
                  ? 'Sincronizando cambios en la nube...'
                  : hasUnsavedChanges
                  ? 'Cambios pendientes de respaldo. Haz clic para reintentar.'
                  : 'Sincronización automática activa en la nube (Firestore)'
              }
            >
              {isSavingCloud ? (
                <Loader2 className="w-4 h-4 lg:w-3.5 lg:h-3.5 animate-spin text-teal-700" />
              ) : (
                <Cloud
                  className={`w-4 h-4 lg:w-3.5 lg:h-3.5 ${
                    hasUnsavedChanges ? 'text-amber-600' : 'text-emerald-600'
                  }`}
                />
              )}
              <span className="hidden xl:inline">
                {isSavingCloud
                  ? 'Sincronizando...'
                  : hasUnsavedChanges
                  ? 'Guardar*'
                  : 'En la nube'}
              </span>
            </button>
          )}

          {canCloseActive ? (
            <button
              type="button"
              onClick={onOpenCloseConfirmModal}
              disabled={!hasItems}
              className="inline-flex items-center gap-1.5 min-h-[40px] lg:min-h-[36px] px-3.5 lg:px-3 py-1.5 text-xs font-bold text-white bg-zinc-900 hover:bg-teal-700 disabled:opacity-45 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Cerrar esta liquidación"
            >
              <Lock className="w-3.5 h-3.5 shrink-0" />
              <span className="lg:hidden">Cerrar</span>
              <span className="hidden lg:inline">Cerrar Liquidación</span>
            </button>
          ) : (
            activeLiquidation && (
              <button
                type="button"
                onClick={onOpenCloseEmailModal}
                disabled={!hasItems}
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] lg:min-h-[36px] px-3.5 lg:px-3 py-1.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-teal-700 disabled:opacity-45 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Preparar envío por correo electrónico con Excel y PDF"
              >
                <Send className="w-3.5 h-3.5 shrink-0" />
                <span className="lg:hidden">Enviar</span>
                <span className="hidden lg:inline">Enviar Correo</span>
              </button>
            )
          )}

          {/* Account */}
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
                  className="w-7 h-7 rounded-full bg-teal-50 text-teal-800 flex items-center justify-center font-bold text-xs"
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
