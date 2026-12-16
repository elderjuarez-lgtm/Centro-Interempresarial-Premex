import React, { useMemo, useRef, useState } from 'react';
import {
  X,
  Upload,
  FileSpreadsheet,
  ClipboardPaste,
  Link2,
  Download,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Users,
  Building2,
  ClipboardList,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  ActivitiesWorkspaceData,
  UserPermissionRecord,
} from '../../types';
import {
  ActivitiesBulkImportResult,
  BulkImportMode,
  BulkSheetInput,
  detectLikelyMatrixSheetIndex,
  downloadActivitiesBulkTemplate,
  parseActivitiesBulkSource,
  parseDelimitedTextToGrid,
  readWorkbookFileToSheets,
} from '../../utils/activitiesBulkImport';
import { formatBusinessDayLabel } from '../../utils/activities';
import { COUNTRY_HOLIDAY_OPTIONS } from '../../utils/countryHolidays';
import { normalizeEmail } from '../../utils/permissions';
import { fetchGoogleSpreadsheetForImport } from '../../services/googleSheets';
import { GoogleWorkspaceAuthError } from '../../services/googleWorkspaceActivities';

type ImportSourceTab = 'sheets' | 'excel' | 'paste';
type PreviewSubTab = 'responsibles' | 'societies' | 'activities';

interface ActivitiesBulkImportModalProps {
  isOpen: boolean;
  data: ActivitiesWorkspaceData;
  suitePermissionRecords: UserPermissionRecord[];
  hasWorkspaceToken: boolean;
  onAuthorizeGoogle: () => Promise<string | null>;
  onApplyImport: (params: {
    nextWorkspace: ActivitiesWorkspaceData;
    newSuiteUsersToGrant: { email: string; nombre: string }[];
  }) => Promise<void>;
  canGrantSuiteAccess: boolean;
  onClose: () => void;
}

export const ActivitiesBulkImportModal: React.FC<ActivitiesBulkImportModalProps> = ({
  isOpen,
  data,
  suitePermissionRecords,
  hasWorkspaceToken,
  onAuthorizeGoogle,
  onApplyImport,
  canGrantSuiteAccess,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceTab, setSourceTab] = useState<ImportSourceTab>('sheets');
  const [previewTab, setPreviewTab] = useState<PreviewSubTab>('responsibles');
  const [importMode, setImportMode] = useState<BulkImportMode>('replace');

  // Google Sheets state
  const [sheetUrlInput, setSheetUrlInput] = useState('');
  const [isLoadingSource, setIsLoadingSource] = useState(false);
  const [loadedTitle, setLoadedTitle] = useState<string>('');
  const [needsGoogleAuth, setNeedsGoogleAuth] = useState(false);

  // Paste state
  const [pasteMatrixText, setPasteMatrixText] = useState('');
  const [pasteDirectoryText, setPasteDirectoryText] = useState('');

  // Shared parsed workbook/sheets state
  const [sheets, setSheets] = useState<BulkSheetInput[]>([]);
  const [selectedSheetIndex, setSelectedSheetIndex] = useState<number>(0);
  const [emailOverrides, setEmailOverrides] = useState<Record<string, string>>({});
  const [countryOverrides, setCountryOverrides] = useState<Record<string, string>>({});
  const [grantSuiteAccess, setGrantSuiteAccess] = useState<boolean>(true);

  const [sourceError, setSourceError] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);

  const suiteRecordByEmail = useMemo(() => {
    const map = new Map<string, UserPermissionRecord>();
    suitePermissionRecords.forEach((rec) => {
      const em = normalizeEmail(rec.email);
      if (em) map.set(em, rec);
    });
    return map;
  }, [suitePermissionRecords]);

  const extraDirectoryRows = useMemo(() => {
    if (sourceTab !== 'paste' || !pasteDirectoryText.trim()) return undefined;
    return parseDelimitedTextToGrid(pasteDirectoryText);
  }, [sourceTab, pasteDirectoryText]);

  const parsedPreview = useMemo<{
    result: ActivitiesBulkImportResult | null;
    error: string | null;
  }>(() => {
    if (sheets.length === 0) return { result: null, error: null };
    try {
      const res = parseActivitiesBulkSource({
        sheets,
        preferredMatrixSheetIndex: selectedSheetIndex,
        extraDirectoryRows,
        existingWorkspace: data,
        mode: importMode,
        responsibleEmailOverrides: emailOverrides,
        societyCountryOverrides: countryOverrides,
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : 'No se pudo interpretar la matriz.',
      };
    }
  }, [
    sheets,
    selectedSheetIndex,
    extraDirectoryRows,
    data,
    importMode,
    emailOverrides,
    countryOverrides,
  ]);

  const newSuiteUsersToGrant = useMemo(() => {
    if (!parsedPreview.result || !canGrantSuiteAccess) return [];
    const seen = new Set<string>();
    const out: { email: string; nombre: string }[] = [];
    parsedPreview.result.responsibles.forEach((resp) => {
      const em = normalizeEmail(resp.email);
      if (!em || !em.includes('@')) return;
      if (suiteRecordByEmail.has(em) || seen.has(em)) return;
      seen.add(em);
      out.push({ email: em, nombre: resp.nombre });
    });
    return out;
  }, [parsedPreview.result, canGrantSuiteAccess, suiteRecordByEmail]);

  if (!isOpen) return null;

  const resetParsedOverrides = () => {
    setEmailOverrides({});
    setCountryOverrides({});
    setSourceError(null);
    setNeedsGoogleAuth(false);
  };

  const handleLoadGoogleSheet = async (tokenOverride?: string | null) => {
    if (!sheetUrlInput.trim()) {
      setSourceError('Pega el enlace o ID de tu hoja de cálculo de Google Sheets.');
      return;
    }
    setIsLoadingSource(true);
    setSourceError(null);
    setNeedsGoogleAuth(false);
    try {
      const payload = await fetchGoogleSpreadsheetForImport(sheetUrlInput, tokenOverride);
      const loadedSheets: BulkSheetInput[] = payload.sheets.map((s) => ({
        title: s.title,
        rows: s.rows,
      }));
      setSheets(loadedSheets);
      setLoadedTitle(payload.title);
      setSelectedSheetIndex(detectLikelyMatrixSheetIndex(loadedSheets));
      resetParsedOverrides();
    } catch (err) {
      if (err instanceof GoogleWorkspaceAuthError) {
        setNeedsGoogleAuth(true);
      }
      setSourceError(
        err instanceof Error ? err.message : 'No se pudo leer el archivo de Google Sheets.'
      );
    } finally {
      setIsLoadingSource(false);
    }
  };

  const handleAuthorizeAndLoadSheet = async () => {
    setIsLoadingSource(true);
    setSourceError(null);
    try {
      const token = await onAuthorizeGoogle();
      if (!token) {
        setNeedsGoogleAuth(true);
        setSourceError('No se completó la autorización de Google.');
        return;
      }
      setNeedsGoogleAuth(false);
      if (sheetUrlInput.trim()) {
        await handleLoadGoogleSheet(token);
      }
    } catch (err) {
      setSourceError(
        err instanceof Error ? err.message : 'Error al autorizar acceso a Google Sheets.'
      );
    } finally {
      setIsLoadingSource(false);
    }
  };

  const handleSelectExcelFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsLoadingSource(true);
    setSourceError(null);
    setNeedsGoogleAuth(false);
    try {
      const parsedSheets = await readWorkbookFileToSheets(file);
      if (parsedSheets.length === 0) {
        throw new Error('El archivo no contiene hojas con datos.');
      }
      setSheets(parsedSheets);
      setLoadedTitle(file.name);
      setSelectedSheetIndex(detectLikelyMatrixSheetIndex(parsedSheets));
      resetParsedOverrides();
    } catch (err) {
      setSourceError(
        err instanceof Error ? err.message : 'No se pudo leer el archivo Excel o CSV.'
      );
    } finally {
      setIsLoadingSource(false);
    }
  };

  const handleParsePastedMatrix = (matrixRaw: string, dirRaw: string) => {
    setPasteMatrixText(matrixRaw);
    setPasteDirectoryText(dirRaw);
    setSourceError(null);
    setNeedsGoogleAuth(false);
    if (!matrixRaw.trim()) {
      setSheets([]);
      setLoadedTitle('');
      return;
    }
    const grid = parseDelimitedTextToGrid(matrixRaw);
    setSheets([{ title: 'Matriz pegada', rows: grid }]);
    setLoadedTitle('Datos pegados');
    setSelectedSheetIndex(0);
  };

  const handleConfirmApply = async () => {
    if (!parsedPreview.result) return;
    setIsApplying(true);
    setSourceError(null);
    try {
      await onApplyImport({
        nextWorkspace: parsedPreview.result.nextWorkspace,
        newSuiteUsersToGrant: grantSuiteAccess ? newSuiteUsersToGrant : [],
      });
      onClose();
    } catch (err) {
      setSourceError(
        err instanceof Error ? err.message : 'No se pudo guardar la carga masiva en la nube.'
      );
    } finally {
      setIsApplying(false);
    }
  };

  const result = parsedPreview.result;
  const activeError = sourceError || parsedPreview.error;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-import-modal-title"
    >
      <div className="bg-white rounded-2xl border border-stone-200 shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden my-auto">
        {/* Header */}
        <div className="px-5 py-4 bg-zinc-950 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
              Carga Masiva de Catálogo
            </div>
            <h3
              id="bulk-import-modal-title"
              className="text-base font-extrabold tracking-tight truncate"
            >
              Sociedades, Responsables, Correos y Actividades
            </h3>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={downloadActivitiesBulkTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-900 bg-white hover:bg-stone-100 rounded-xl transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-emerald-700" />
              <span className="hidden sm:inline">Descargar plantilla (.xlsx)</span>
              <span className="sm:hidden">Plantilla</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar carga masiva"
              className="p-1.5 rounded-xl text-white/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Source Selector Strip */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-stone-200 pb-4">
            <div className="inline-flex items-center p-1 rounded-xl bg-stone-100 border border-stone-200 self-start">
              {(
                [
                  { id: 'sheets' as ImportSourceTab, label: 'Google Sheets', icon: Link2 },
                  { id: 'excel' as ImportSourceTab, label: 'Subir Excel / CSV', icon: FileSpreadsheet },
                  { id: 'paste' as ImportSourceTab, label: 'Pegar Matriz (Ctrl+V)', icon: ClipboardPaste },
                ]
              ).map((tab) => {
                const Icon = tab.icon;
                const active = sourceTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setSourceTab(tab.id);
                      setSourceError(null);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-white text-zinc-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 ${active ? 'text-emerald-700' : 'text-slate-400'}`} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {sheets.length > 1 && (
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-slate-600 whitespace-nowrap">
                  Pestaña de matriz:
                </span>
                <select
                  aria-label="Seleccionar pestaña con matriz"
                  value={selectedSheetIndex}
                  onChange={(e) => setSelectedSheetIndex(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded-xl border border-stone-300 bg-white text-xs font-semibold text-slate-800 cursor-pointer"
                >
                  {sheets.map((s, idx) => (
                    <option key={`${s.title}-${idx}`} value={idx}>
                      {s.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Source 1: Google Sheets */}
          {sourceTab === 'sheets' && (
            <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-3">
              <div className="text-xs text-slate-700">
                Pega el enlace de tu hoja de cálculo de Google Sheets con la matriz (<strong className="text-slate-900">ACTIVIDADES, PERIODICIDAD, DIAS HABILES, SOCIEDADES</strong>) y la tabla de <strong className="text-slate-900">NOMBRE / CORREO</strong> (en la misma hoja o en otra pestaña).
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={sheetUrlInput}
                  onChange={(e) => setSheetUrlInput(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/..."
                  className="flex-1 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs text-slate-900 font-mono focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                />
                {!hasWorkspaceToken || needsGoogleAuth ? (
                  <button
                    type="button"
                    disabled={isLoadingSource}
                    onClick={() => {
                      handleAuthorizeAndLoadSheet().catch(() => {});
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    {isLoadingSource ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>Autorizar y leer Google Sheet</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isLoadingSource}
                    onClick={() => {
                      handleLoadGoogleSheet().catch(() => {});
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    {isLoadingSource ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Link2 className="w-3.5 h-3.5" />
                    )}
                    <span>Leer Google Sheet</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Source 2: Upload Excel / CSV */}
          {sourceTab === 'excel' && (
            <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50/70 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="text-xs font-bold text-slate-900">
                  Sube tu archivo exportado desde Google Sheets o Excel (.xlsx, .xls, .csv)
                </div>
                <div className="text-xs text-slate-500">
                  {loadedTitle
                    ? `Archivo cargado: ${loadedTitle} (${sheets.length} pestaña/s)`
                    : 'Detecta automáticamente encabezados combinados, días hábiles ("Ultimo dia habil del mes"), múltiples responsables ("/") y tabla NOMBRE / CORREO.'}
                </div>
              </div>
              <div className="shrink-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,.tsv"
                  onChange={handleSelectExcelFile}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={isLoadingSource}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  {isLoadingSource ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>Seleccionar archivo</span>
                </button>
              </div>
            </div>
          )}

          {/* Source 3: Copy-Paste Matrix */}
          {sourceTab === 'paste' && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              <div className="lg:col-span-2 space-y-1.5">
                <label className="block text-xs font-bold text-slate-800">
                  1. Pega aquí el rango completo copiado de Google Sheets o Excel (incluyendo encabezados y sociedades)
                </label>
                <textarea
                  rows={5}
                  value={pasteMatrixText}
                  onChange={(e) => handleParsePastedMatrix(e.target.value, pasteDirectoryText)}
                  placeholder="Copia las celdas desde Google Sheets (Ctrl+C) y pégalas aquí (Ctrl+V)..."
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-[11px] font-mono text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-800">
                  2. Tabla NOMBRE / CORREO (solo si está aparte)
                </label>
                <textarea
                  rows={5}
                  value={pasteDirectoryText}
                  onChange={(e) => handleParsePastedMatrix(pasteMatrixText, e.target.value)}
                  placeholder={'NOMBRE\tCORREO\nAlejandra Valencia\tapoyocontable@premexcorp.com'}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-[11px] font-mono text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                />
              </div>
            </div>
          )}

          {/* Error Banner */}
          {activeError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-900">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span className="font-medium leading-relaxed">{activeError}</span>
              </div>
              {needsGoogleAuth && (
                <button
                  type="button"
                  onClick={() => {
                    handleAuthorizeAndLoadSheet().catch(() => {});
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Autorizar Google</span>
                </button>
              )}
            </div>
          )}

          {/* Parsed Preview */}
          {result && (
            <div className="space-y-4">
              {/* KPI Strip */}
              <div className="rounded-xl border border-stone-200 bg-white grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-stone-200">
                <div className="px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Sociedades
                  </div>
                  <div className="text-xl font-extrabold text-slate-900 tabular-nums mt-0.5">
                    {result.societies.length}
                  </div>
                </div>
                <div className="px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Responsables
                  </div>
                  <div className="text-xl font-extrabold text-emerald-700 tabular-nums mt-0.5">
                    {result.responsibles.length}
                  </div>
                </div>
                <div className="px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Actividades
                  </div>
                  <div className="text-xl font-extrabold text-slate-900 tabular-nums mt-0.5">
                    {result.activities.length}
                  </div>
                </div>
                <div className="px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Celdas asignadas
                  </div>
                  <div className="text-xl font-extrabold text-teal-700 tabular-nums mt-0.5">
                    {result.totalAssignedCells}
                  </div>
                </div>
              </div>

              {/* Warnings */}
              {result.warnings.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 space-y-1 text-xs text-amber-950">
                  {result.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Import Mode & Access Control Options */}
              <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-4 space-y-3">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="text-xs">
                    <div className="font-bold text-slate-900">Modo de aplicación</div>
                    <div className="text-slate-500">
                      Conserva las confirmaciones ya cumplidas en el periodo cuando coinciden actividad y sociedad.
                    </div>
                  </div>
                  <div className="inline-flex items-center p-1 rounded-xl bg-white border border-stone-200 self-start">
                    <button
                      type="button"
                      onClick={() => setImportMode('replace')}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                        importMode === 'replace'
                          ? 'bg-zinc-900 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Reemplazar catálogo con este archivo
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportMode('merge')}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                        importMode === 'merge'
                          ? 'bg-zinc-900 text-white'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Combinar / actualizar existentes
                    </button>
                  </div>
                </div>

                {canGrantSuiteAccess && newSuiteUsersToGrant.length > 0 && (
                  <label className="flex items-start gap-2.5 pt-3 border-t border-stone-200 cursor-pointer text-xs">
                    <input
                      type="checkbox"
                      checked={grantSuiteAccess}
                      onChange={(e) => setGrantSuiteAccess(e.target.checked)}
                      className="mt-0.5 rounded border-emerald-400 text-emerald-700 focus:ring-emerald-600"
                    />
                    <div>
                      <div className="font-bold text-emerald-950 flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                        <span>
                          Habilitar acceso en Premex 360 para {newSuiteUsersToGrant.length} usuario(s) nuevo(s)
                        </span>
                      </div>
                      <div className="text-slate-600 mt-0.5">
                        Se crearán con rol <strong>Operador</strong> únicamente en el módulo <strong>Panel de Actividades</strong>; cada usuario observará estrictamente solo las actividades asignadas a su correo.
                      </div>
                    </div>
                  </label>
                )}
              </div>

              {/* Preview Tabs */}
              <div className="border border-stone-200 rounded-xl overflow-hidden">
                <div className="bg-stone-50 border-b border-stone-200 px-3 py-2 flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      {
                        id: 'responsibles' as PreviewSubTab,
                        label: 'Responsables y Correos',
                        count: result.responsibles.length,
                        icon: Users,
                      },
                      {
                        id: 'societies' as PreviewSubTab,
                        label: 'Sociedades',
                        count: result.societies.length,
                        icon: Building2,
                      },
                      {
                        id: 'activities' as PreviewSubTab,
                        label: 'Actividades',
                        count: result.activities.length,
                        icon: ClipboardList,
                      },
                    ]
                  ).map((t) => {
                    const Icon = t.icon;
                    const active = previewTab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setPreviewTab(t.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                          active
                            ? 'bg-white text-zinc-900 border border-stone-200 shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Icon className={`w-3.5 h-3.5 ${active ? 'text-emerald-700' : 'text-slate-400'}`} />
                        <span>{t.label}</span>
                        <span className="font-mono text-[11px] tabular-nums text-slate-400">
                          {t.count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Preview Table 1: Responsibles & Emails */}
                {previewTab === 'responsibles' && (
                  <div className="max-h-72 overflow-y-auto overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs min-w-[680px]">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <tr>
                          <th className="px-3.5 py-2.5">Nombre</th>
                          <th className="px-3 py-2.5">Correo (editable)</th>
                          <th className="px-3 py-2.5 text-right">Celdas</th>
                          <th className="px-3 py-2.5">Acceso Premex 360</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {result.responsibles.map((resp) => {
                          const existingRec = resp.email
                            ? suiteRecordByEmail.get(normalizeEmail(resp.email))
                            : undefined;
                          const hasActivitiesAccess = Boolean(
                            existingRec &&
                              existingRec.active &&
                              (existingRec.role === 'admin' ||
                                existingRec.allowedModules.includes('actividades'))
                          );
                          return (
                            <tr key={resp.key} className="hover:bg-slate-50/70">
                              <td className="px-3.5 py-2 font-bold text-slate-900">
                                {resp.nombre}
                              </td>
                              <td className="px-3 py-2">
                                <input
                                  type="email"
                                  value={emailOverrides[resp.key] ?? resp.email}
                                  onChange={(e) =>
                                    setEmailOverrides((prev) => ({
                                      ...prev,
                                      [resp.key]: e.target.value,
                                    }))
                                  }
                                  placeholder="correo@premexcorp.com"
                                  className={`w-full rounded-lg border px-2.5 py-1 text-xs font-mono ${
                                    resp.hasMissingEmail
                                      ? 'border-amber-400 bg-amber-50/70 text-amber-950'
                                      : 'border-stone-200 bg-white text-slate-800'
                                  }`}
                                />
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                                {resp.assignedCellsCount}
                              </td>
                              <td className="px-3 py-2 text-[11px] font-semibold">
                                {resp.hasMissingEmail ? (
                                  <span className="text-amber-700">Falta correo</span>
                                ) : existingRec?.role === 'admin' ? (
                                  <span className="text-emerald-700">Admin (acceso total)</span>
                                ) : hasActivitiesAccess ? (
                                  <span className="text-emerald-700">Habilitado en Actividades</span>
                                ) : existingRec && !existingRec.active ? (
                                  <span className="text-rose-600">Inactivo en Ajustes</span>
                                ) : existingRec ? (
                                  <span className="text-amber-700">Sin permiso Actividades en Ajustes</span>
                                ) : canGrantSuiteAccess && grantSuiteAccess ? (
                                  <span className="text-teal-700">Se habilitará solo en Actividades</span>
                                ) : (
                                  <span className="text-slate-500">Pendiente en Ajustes</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Preview Table 2: Societies */}
                {previewTab === 'societies' && (
                  <div className="max-h-72 overflow-y-auto overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs min-w-[600px]">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <tr>
                          <th className="px-3.5 py-2.5">Sociedad</th>
                          <th className="px-3 py-2.5">País (feriados)</th>
                          <th className="px-3 py-2.5 text-right">Actividades</th>
                          <th className="px-3 py-2.5 text-right">Responsables</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {result.societies.map((soc) => (
                          <tr key={soc.codigo} className="hover:bg-slate-50/70">
                            <td className="px-3.5 py-2 font-bold text-slate-900">{soc.codigo}</td>
                            <td className="px-3 py-2">
                              <select
                                aria-label={`País para ${soc.codigo}`}
                                value={countryOverrides[soc.codigo] ?? soc.pais}
                                onChange={(e) =>
                                  setCountryOverrides((prev) => ({
                                    ...prev,
                                    [soc.codigo]: e.target.value,
                                  }))
                                }
                                className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 cursor-pointer"
                              >
                                {COUNTRY_HOLIDAY_OPTIONS.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                              {soc.assignedActivitiesCount}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                              {soc.assignedResponsiblesCount}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Preview Table 3: Activities */}
                {previewTab === 'activities' && (
                  <div className="max-h-72 overflow-y-auto overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs min-w-[680px]">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <tr>
                          <th className="px-3.5 py-2.5">Actividad</th>
                          <th className="px-3 py-2.5">Periodicidad</th>
                          <th className="px-3 py-2.5">Día hábil</th>
                          <th className="px-3 py-2.5 text-right">Sociedades</th>
                          <th className="px-3 py-2.5">Responsables</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {result.activities.map((act) => (
                          <tr key={act.id} className="hover:bg-slate-50/70">
                            <td className="px-3.5 py-2 font-bold text-slate-900">{act.nombre}</td>
                            <td className="px-3 py-2 font-semibold text-emerald-700">
                              {act.periodicidad}
                            </td>
                            <td className="px-3 py-2 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {formatBusinessDayLabel(act.diaSugerido, true)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                              {act.assignedSocietiesCount}
                            </td>
                            <td className="px-3 py-2 text-slate-600 truncate max-w-[220px]">
                              {act.sampleResponsibles.length > 0
                                ? act.sampleResponsibles.join(', ')
                                : 'Sin asignar'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-stone-50 border-t border-stone-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-slate-500">
            Cada usuario verá <strong className="text-slate-700">únicamente</strong> las actividades asignadas a su correo.
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isApplying}
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-stone-200/70 rounded-xl cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!result || isApplying}
              onClick={() => {
                handleConfirmApply().catch(() => {});
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {isApplying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>
                {isApplying ? 'Aplicando y guardando...' : 'Aplicar carga masiva y guardar'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
