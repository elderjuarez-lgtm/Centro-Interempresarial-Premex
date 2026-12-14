import React, { useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import JSZip from 'jszip';
import {
  AlertTriangle,
  Archive,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Code2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  FileJson,
  FileScan,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDrive,
  Link2,
  Loader2,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import {
  ActiveModuleId,
  ClaraBatchExportLog,
  ClaraCostCenterRule,
  ClaraTab,
  ClaraTransaction,
  ClaraVendor,
  ClaraWorkManagerInvoice,
  ClaraWorkManagerRadicacionStatus,
  ClaraWorkManagerStatus,
  ClaraWorkspaceData,
  EffectivePermissions,
  ModuleCompanyEntry,
} from '../../types';
import {
  applyExtractedInvoiceToTransaction,
  buildN8nPendingContextPayload,
  buildSapBotDispatchPackage,
  buildSapBotExcelArtifact,
  buildSapBotExcelRows,
  detectIsForeignExpense,
  detectPendingVendorCandidates,
  downloadClaraImportTemplate,
  downloadN8nPendingContextJson,
  downloadSapBotPackageJson,
  downloadSapBotPackageTxt,
  downloadWmPendingForPythonJson,
  downloadWorkManagerImportTemplate,
  evaluateClaraInvoiceCuadre,
  evaluateTransactionReadiness,
  exportAccountingBatchExcel,
  exportPendingVendorsExcel,
  findBestTxForExtractedInvoice,
  findMatchingVendor,
  formatClaraMoney,
  groupClaraExpensesByConsultant,
  isTransactionReconciled,
  mergeN8nReconciliationPayload,
  normalizeTextKey,
  parseClaraN8nPayload,
  parseClaraPythonPayload,
  parseClaraSpreadsheetFile,
  parseWorkManagerSpreadsheetFile,
  reconcileClaraState,
} from '../../utils/clara';
import {
  ackN8nQueuedBatch,
  dispatchClaraModelToRoute,
  dispatchSapPackageToLocalAgent,
  extractClaraInvoiceFile,
  fetchN8nQueuedBatches,
  LocalAgentHealthResponse,
  openLocalAgentSession,
  pingLocalAgent,
  probeCorporatePortalsFromServer,
  runLocalAgentClaraExtract,
  runLocalAgentWmCheck,
  ServerConnectivityProbeResult,
  StagedN8nIngestBatch,
} from '../../services/claraAi';
import {
  dataUrlToBlobUrl,
  getClaraMedia,
  getClaraMediaBatch,
  saveClaraMedia,
  syncLocalClaraMediaToCloud,
} from '../../services/claraMediaStore';
import { getAccessToken, reconnectGoogleWorkspace } from '../../services/auth';
import {
  createDriveFolder,
  dataUrlToUint8Array,
  DriveAuthError,
  DriveFolderItem,
  findExistingDriveFilesByName,
  findOrCreateChildFolder,
  getDriveFolderMetadata,
  listDriveFolders,
  uploadBinaryToDriveFolder,
} from '../../services/googleDriveClara';
import { readFileAsDataUrl } from '../../services/viaticosInvoiceAi';
import {
  AgentDownloadKey,
  downloadAgentTemplateFile,
  getAgentTemplateSpec,
} from '../../utils/claraAgentTemplates';
import {
  CLARA_N8N_AGENT_PROMPT,
  CLARA_N8N_JSON_SCHEMA_EXAMPLE,
  CLARA_N8N_WORKFLOW_GUIDE,
} from '../../utils/claraN8nPrompt';
import { ClaraSidebar } from './ClaraSidebar';
import { ClaraHeader } from './ClaraHeader';
import { useDesktopSidebar } from '../../hooks/useDesktopSidebar';

interface ClaraModuleWorkspaceProps {
  data: ClaraWorkspaceData;
  onUpdateData: (
    updater: (prev: ClaraWorkspaceData) => ClaraWorkspaceData,
    markUnsaved?: boolean
  ) => void;
  onSaveToCloud: (overrideData?: ClaraWorkspaceData) => Promise<void>;
  currentUser: User | null;
  onSignInWithGoogle: () => void;
  onSignOut: () => void;
  onSwitchModule: (moduleId: ActiveModuleId) => void;
  permissions: EffectivePermissions;
  moduleCompanies: ModuleCompanyEntry[];
}

function getEffectiveWmStatus(tx: ClaraTransaction): ClaraWorkManagerRadicacionStatus {
  if (tx.origenGasto === 'exterior' || tx.workManagerStatus === 'exenta_exterior') {
    return 'exenta_exterior';
  }
  if (tx.wmRadicacionStatus) return tx.wmRadicacionStatus;
  if (tx.workManagerStatus === 'validada') return 'radicada';
  if (tx.workManagerStatus === 'diferencia_valor') return 'inconsistencia';
  return tx.facturaNumero ? 'no_radicada' : 'pendiente';
}

export const ClaraModuleWorkspace: React.FC<ClaraModuleWorkspaceProps> = ({
  data,
  onUpdateData,
  onSaveToCloud,
  currentUser,
  onSignInWithGoogle,
  onSignOut,
  onSwitchModule,
  permissions,
  moduleCompanies,
}) => {
  const [activeTab, setActiveTab] = useState<ClaraTab>('conciliacion');
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { isSidebarCollapsed, toggleSidebarCollapsed } = useDesktopSidebar();
  const [isSavingCloud, setIsSavingCloud] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'CUADRA' | 'PENDIENTE' | 'ALERTA'>('ALL');
  const [wmFilter, setWmFilter] = useState<'ALL' | ClaraWorkManagerRadicacionStatus>('ALL');
  const [bannerFeedback, setBannerFeedback] = useState<{
    type: 'ok' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Principal View (Conciliados por Consultor + Modelo Export, ZIP Bundle & Google Drive Upload)
  const [modelScopeMode, setModelScopeMode] = useState<'reconciled' | 'all'>('reconciled');
  const [selectedConsultantFilter, setSelectedConsultantFilter] = useState<string>('ALL');
  const [expandedConsultants, setExpandedConsultants] = useState<Record<string, boolean>>({});
  const [showModelPreviewTable, setShowModelPreviewTable] = useState(false);
  const [showRouteDispatchPanel, setShowRouteDispatchPanel] = useState(false);
  const [routeTokenInput, setRouteTokenInput] = useState('');
  const [isDispatchingRoute, setIsDispatchingRoute] = useState(false);
  const [isSavingLocalFolder, setIsSavingLocalFolder] = useState(false);
  const [isDownloadingBundle, setIsDownloadingBundle] = useState(false);

  // Google Drive integration state (client-side OAuth only, in-memory token)
  const [showDrivePanel, setShowDrivePanel] = useState(false);
  const [driveConnected, setDriveConnected] = useState(false);
  const [driveFolders, setDriveFolders] = useState<DriveFolderItem[]>([]);
  const [isLoadingDriveFolders, setIsLoadingDriveFolders] = useState(false);
  const [driveFolderUrlInput, setDriveFolderUrlInput] = useState('');
  const [newDriveFolderName, setNewDriveFolderName] = useState('Clara WM - Modelo Contable');
  const [isCreatingDriveFolder, setIsCreatingDriveFolder] = useState(false);
  const [isUploadingToDrive, setIsUploadingToDrive] = useState(false);
  const [driveErrorNotice, setDriveErrorNotice] = useState<string | null>(null);
  const [lastDriveUploadResult, setLastDriveUploadResult] = useState<{
    fileName: string;
    webViewLink: string;
    folderName: string;
    folderUrl: string;
    pdfsCount: number;
    uploadedAtIso: string;
  } | null>(null);
  const [driveOverwriteConfirmState, setDriveOverwriteConfirmState] = useState<{
    folderId: string;
    folderName: string;
    fileName: string;
    existingFileId: string;
    existingFileLink: string;
    artifactBytes: Uint8Array;
    rowsCount: number;
    targetTxs: ClaraTransaction[];
    includePdfs: boolean;
    log: ClaraBatchExportLog;
  } | null>(null);
  const lastAutoDriveSignatureRef = useRef<string>('');
  const isAutoUploadingDriveRef = useRef<boolean>(false);

  // In-app PDF / Comprobante Preview Modal state
  const [previewPdfState, setPreviewPdfState] = useState<{
    title: string;
    fileName: string;
    mimeType: string;
    blobUrl: string;
    dataUrl: string;
  } | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [wmPdfAttachTargetId, setWmPdfAttachTargetId] = useState<string | null>(null);

  // Batch Gemini AI invoice reader state
  const [batchTargetTxId, setBatchTargetTxId] = useState<string>('AUTO');
  const [isScanningInvoices, setIsScanningInvoices] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ current: number; total: number; file: string } | null>(
    null
  );

  // Client-only preview ObjectURLs (never stored in Firestore)
  const [invoicePreviewUrls, setInvoicePreviewUrls] = useState<Record<string, string>>({});
  const previewUrlsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    previewUrlsRef.current = invoicePreviewUrls;
  }, [invoicePreviewUrls]);
  useEffect(() => {
    return () => {
      Object.values(previewUrlsRef.current).forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);
  useEffect(() => {
    return () => {
      if (previewPdfState?.blobUrl) {
        URL.revokeObjectURL(previewPdfState.blobUrl);
      }
    };
  }, [previewPdfState]);

  // Detail/Edit Drawer Modal for a transaction
  const [editingTxId, setEditingTxId] = useState<string | null>(null);

  // Manual new expense modal
  const [showAddTxModal, setShowAddTxModal] = useState(false);
  const [newTxForm, setNewTxForm] = useState({
    fecha: new Date().toISOString().slice(0, 10),
    sociedad: moduleCompanies[0]?.nombre || 'PREMEX',
    tarjetahabiente: permissions.displayName || '',
    comercio: '',
    nitComercio: '',
    moneda: 'COP',
    valor: '',
    centroCosto: data.costCenterRules[0]?.centroCostoClara || '',
    observacion: '',
  });

  // New cost center rule form
  const [newRuleForm, setNewRuleForm] = useState({
    sociedad: moduleCompanies[0]?.nombre || 'PREMEX',
    centroCostoClara: '',
    codigoCentroCostoErp: '',
    sociedadSap: data.connectorConfig.sapSociedadDefault || '1000',
    cuentaContableDefault: '5195250001',
  });

  // Local RPA Agent strictly in-memory credentials (NEVER saved to Firestore or localStorage)
  const [agentBearerToken, setAgentBearerToken] = useState('');
  const [agentHealth, setAgentHealth] = useState<LocalAgentHealthResponse | null>(null);
  const [agentBusyAction, setAgentBusyAction] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<ServerConnectivityProbeResult[]>([]);
  const [isProbingServer, setIsProbingServer] = useState(false);

  // Python RPA kit preview / copy modal
  const [showPythonKitModal, setShowPythonKitModal] = useState(false);
  const [selectedPythonKey, setSelectedPythonKey] = useState<AgentDownloadKey>('python_agent_py');
  const [copiedPythonCode, setCopiedPythonCode] = useState(false);

  // Agente n8n Hub, Webhook Queue & Official Prompt Modal
  const [showN8nModal, setShowN8nModal] = useState(false);
  const [n8nModalTab, setN8nModalTab] = useState<'ingesta' | 'prompt' | 'esquema'>('ingesta');
  const [n8nQueueBatches, setN8nQueueBatches] = useState<StagedN8nIngestBatch[]>([]);
  const [n8nSecretConfigured, setN8nSecretConfigured] = useState(false);
  const [n8nLoadingQueue, setN8nLoadingQueue] = useState(false);
  const [n8nRawJsonInput, setN8nRawJsonInput] = useState('');
  const [n8nCopiedKey, setN8nCopiedKey] = useState<'prompt' | 'url' | 'schema' | 'context' | 'guide' | null>(null);
  const processedN8nBatchIdsRef = useRef<Set<string>>(new Set());
  const isProcessingN8nQueueRef = useRef(false);

  const claraFileInputRef = useRef<HTMLInputElement>(null);
  const wmFileInputRef = useRef<HTMLInputElement>(null);
  const wmPdfInputRef = useRef<HTMLInputElement>(null);
  const batchInvoicesInputRef = useRef<HTMLInputElement>(null);
  const singleInvoiceInputRef = useRef<HTMLInputElement>(null);
  const sapResultsInputRef = useRef<HTMLInputElement>(null);
  const pythonJsonInputRef = useRef<HTMLInputElement>(null);
  const n8nJsonFileInputRef = useRef<HTMLInputElement>(null);

  const actorName = permissions.displayName || currentUser?.email || 'Usuario Premex';

  const availablePeriods = useMemo(() => {
    const set = new Set<string>();
    data.transactions.forEach((t) => {
      if (t.fecha && t.fecha.length >= 7) set.add(t.fecha.slice(0, 7));
    });
    return Array.from(set).sort().reverse();
  }, [data.transactions]);

  const scopedTransactions = useMemo(() => {
    return data.transactions.filter((tx) => {
      if (data.selectedPeriod !== 'ALL' && !tx.fecha.startsWith(data.selectedPeriod)) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const q = normalizeTextKey(searchQuery);
      return (
        normalizeTextKey(tx.comercio).includes(q) ||
        normalizeTextKey(tx.tarjetahabiente).includes(q) ||
        normalizeTextKey(tx.observacion).includes(q) ||
        normalizeTextKey(tx.facturaNumero).includes(q) ||
        normalizeTextKey(tx.claraTxId).includes(q) ||
        normalizeTextKey(tx.nitComercio || tx.facturaNit).includes(q)
      );
    });
  }, [data.transactions, data.selectedPeriod, searchQuery]);

  const filteredBandejaTxs = useMemo(() => {
    if (statusFilter === 'ALL') return scopedTransactions;
    return scopedTransactions.filter((tx) => {
      const cuadre = tx.facturaCuadreEstado || evaluateClaraInvoiceCuadre(tx, data.connectorConfig.toleranciaCruceMonto).status;
      if (statusFilter === 'CUADRA') return cuadre === 'cuadra_ok';
      if (statusFilter === 'PENDIENTE') return cuadre === 'sin_soporte';
      return cuadre === 'diferencia_monto' || cuadre === 'error_aritmetico';
    });
  }, [scopedTransactions, statusFilter, data.connectorConfig.toleranciaCruceMonto]);

  const filteredWmTxs = useMemo(() => {
    if (wmFilter === 'ALL') return scopedTransactions;
    return scopedTransactions.filter((tx) => getEffectiveWmStatus(tx) === wmFilter);
  }, [scopedTransactions, wmFilter]);

  const missingVendors = useMemo(
    () => detectPendingVendorCandidates(scopedTransactions, data.vendors),
    [scopedTransactions, data.vendors]
  );

  const scopedWmInvoices = useMemo(() => {
    return data.workManagerInvoices.filter((inv) => {
      if (data.selectedPeriod !== 'ALL' && inv.fechaEmision && !inv.fechaEmision.startsWith(data.selectedPeriod)) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const q = normalizeTextKey(searchQuery);
      return (
        normalizeTextKey(inv.numeroFactura).includes(q) ||
        normalizeTextKey(inv.razonSocialEmisor).includes(q) ||
        normalizeTextKey(inv.nitEmisor).includes(q) ||
        normalizeTextKey(inv.cufe).includes(q) ||
        normalizeTextKey(inv.sociedadReceptora).includes(q) ||
        normalizeTextKey(inv.pdfFileName).includes(q)
      );
    });
  }, [data.workManagerInvoices, data.selectedPeriod, searchQuery]);

  const consultantGroups = useMemo(
    () =>
      groupClaraExpensesByConsultant({
        transactions: scopedTransactions,
        vendors: data.vendors,
        rules: data.costCenterRules,
        connectorConfig: data.connectorConfig,
      }),
    [scopedTransactions, data.vendors, data.costCenterRules, data.connectorConfig]
  );

  const reconciledTransactions = useMemo(
    () => scopedTransactions.filter(isTransactionReconciled),
    [scopedTransactions]
  );

  const modelTargetTransactions = useMemo(() => {
    const byConsultant =
      selectedConsultantFilter === 'ALL'
        ? scopedTransactions
        : scopedTransactions.filter(
            (tx) =>
              (normalizeTextKey(tx.tarjetahabiente || '') || 'sin-consultor') ===
              selectedConsultantFilter
          );
    return modelScopeMode === 'reconciled'
      ? byConsultant.filter(isTransactionReconciled)
      : byConsultant;
  }, [scopedTransactions, selectedConsultantFilter, modelScopeMode]);

  const modelPreviewRows = useMemo(
    () =>
      buildSapBotExcelRows({
        transactions: modelTargetTransactions,
        vendors: data.vendors,
        rules: data.costCenterRules,
        connectorConfig: data.connectorConfig,
      }),
    [modelTargetTransactions, data.vendors, data.costCenterRules, data.connectorConfig]
  );

  const metrics = useMemo(() => {
    const total = scopedTransactions.length;
    const reconciled = reconciledTransactions.length;
    const withPdf = scopedTransactions.filter((t) => Boolean(t.pdfAttachmentId || t.facturaArchivoNombre)).length;
    const withInvoice = scopedTransactions.filter((t) => Boolean(t.facturaNumero || (t.facturaTotal && t.facturaTotal > 0))).length;
    const cuadreOk = scopedTransactions.filter((t) => {
      const st = t.facturaCuadreEstado || evaluateClaraInvoiceCuadre(t, data.connectorConfig.toleranciaCruceMonto).status;
      return st === 'cuadra_ok';
    }).length;
    const alerts = scopedTransactions.filter((t) => {
      const st = t.facturaCuadreEstado || evaluateClaraInvoiceCuadre(t, data.connectorConfig.toleranciaCruceMonto).status;
      return st === 'diferencia_monto' || st === 'error_aritmetico';
    }).length;

    const wmCounts = {
      radicada: 0,
      no_radicada: 0,
      inconsistencia: 0,
      pendiente: 0,
      exenta_exterior: 0,
    };
    scopedTransactions.forEach((t) => {
      wmCounts[getEffectiveWmStatus(t)] += 1;
    });

    const sapReady = scopedTransactions.filter((t) => {
      const wm = getEffectiveWmStatus(t);
      const ready = evaluateTransactionReadiness(t, data.vendors).ready;
      return (wm === 'radicada' || wm === 'exenta_exterior') && ready && t.sapDespachoEstado !== 'contabilizado';
    }).length;
    const sapPosted = scopedTransactions.filter((t) => t.sapDespachoEstado === 'contabilizado').length;

    return { total, reconciled, withPdf, withInvoice, cuadreOk, alerts, wmCounts, sapReady, sapPosted };
  }, [scopedTransactions, reconciledTransactions.length, data.vendors, data.connectorConfig.toleranciaCruceMonto]);

  const appendLogAndReconcile = (
    updater: (prev: ClaraWorkspaceData) => {
      next: ClaraWorkspaceData;
      log?: Omit<ClaraBatchExportLog, 'id' | 'createdAtIso' | 'createdBy'>;
    }
  ) => {
    onUpdateData((prev) => {
      const { next, log } = updater(prev);
      const reconciled = reconcileClaraState({
        transactions: next.transactions,
        workManagerInvoices: next.workManagerInvoices,
        vendors: next.vendors,
        costCenterRules: next.costCenterRules,
        connectorConfig: next.connectorConfig,
      });
      const logs = log
        ? [
            {
              id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              createdAtIso: new Date().toISOString(),
              createdBy: actorName,
              ...log,
            },
            ...next.batchLogs,
          ].slice(0, 180)
        : next.batchLogs;

      return {
        ...next,
        transactions: reconciled.transactions,
        workManagerInvoices: reconciled.workManagerInvoices,
        batchLogs: logs,
      };
    }, true);
  };

  const handleSaveCloudClick = async () => {
    setIsSavingCloud(true);
    try {
      await onSaveToCloud();
      setBannerFeedback({
        type: 'ok',
        text: 'Espacio de trabajo Clara · WM · SAP guardado correctamente en Firestore.',
      });
    } catch (err: any) {
      setBannerFeedback({
        type: 'error',
        text: err?.message || 'No se pudo guardar en la nube.',
      });
    } finally {
      setIsSavingCloud(false);
    }
  };

  const handleReconcileAll = () => {
    appendLogAndReconcile((prev) => ({
      next: prev,
      log: {
        erp: 'WorkManager',
        tipo: 'rpa_wm',
        cantidadRegistros: prev.transactions.length,
        totalMonto: prev.transactions.reduce((s, t) => s + (Number(t.valor) || 0), 0),
        moneda: prev.transactions[0]?.moneda || 'COP',
        archivoNombre: 'Cruce automático Clara ↔ Facturas IA ↔ WM',
        estado: 'ok',
        detalle: 'Reglas de centros de costo, terceros, cuadre y radicaciones WM recalculadas.',
      },
    }));
    setBannerFeedback({
      type: 'ok',
      text: 'Cruces recalculados entre Clara, facturas IA, Work Manager y reglas SAP.',
    });
  };

  // Import Clara Excel/CSV
  const handleImportClaraFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const imported = await parseClaraSpreadsheetFile(
        file,
        moduleCompanies[0]?.nombre || 'PREMEX',
        data.connectorConfig.detectarExteriorAutomatico
      );
      if (imported.length === 0) {
        setBannerFeedback({
          type: 'error',
          text: 'No se encontraron movimientos válidos en el archivo de Clara.',
        });
        return;
      }
      const sapImported = imported.map((t) => ({ ...t, erpDestino: 'SAP' as const }));
      appendLogAndReconcile((prev) => ({
        next: {
          ...prev,
          transactions: [...sapImported, ...prev.transactions],
        },
        log: {
          erp: 'Clara',
          tipo: 'rpa_clara',
          cantidadRegistros: sapImported.length,
          totalMonto: sapImported.reduce((s, t) => s + t.valor, 0),
          moneda: sapImported[0]?.moneda || 'COP',
          archivoNombre: file.name,
          estado: 'ok',
          detalle: `${sapImported.length} movimientos importados desde extracto Clara.`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: `Se importaron ${sapImported.length} movimientos de Clara (${file.name}).`,
      });
    } catch (err: any) {
      setBannerFeedback({
        type: 'error',
        text: err?.message || 'Error al leer el archivo de Clara.',
      });
    }
  };

  // Import Work Manager Excel/CSV
  const handleImportWmFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const imported = await parseWorkManagerSpreadsheetFile(
        file,
        moduleCompanies[0]?.nombre || 'PREMEX'
      );
      if (imported.length === 0) {
        setBannerFeedback({
          type: 'error',
          text: 'No se detectaron facturas válidas en el reporte de Work Manager.',
        });
        return;
      }
      appendLogAndReconcile((prev) => ({
        next: {
          ...prev,
          workManagerInvoices: [...imported, ...prev.workManagerInvoices],
        },
        log: {
          erp: 'WorkManager',
          tipo: 'rpa_wm',
          cantidadRegistros: imported.length,
          totalMonto: imported.reduce((s, i) => s + i.total, 0),
          moneda: imported[0]?.moneda || 'COP',
          archivoNombre: file.name,
          estado: 'ok',
          detalle: `${imported.length} facturas radicadas cargadas y cruzadas contra Clara.`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: `Se cargaron ${imported.length} facturas de Work Manager y se ejecutó el cruce automático.`,
      });
    } catch (err: any) {
      setBannerFeedback({
        type: 'error',
        text: err?.message || 'Error leyendo archivo de Work Manager.',
      });
    }
  };

  // Batch Gemini AI Invoice Extraction
  const handleBatchInvoiceFiles = async (files: FileList | null, forcedTxId?: string) => {
    if (!files || files.length === 0) return;
    const fileArr = Array.from(files);
    setIsScanningInvoices(true);
    let processedCount = 0;
    let matchedCount = 0;
    const errors: string[] = [];

    const workingTxs = [...data.transactions];
    const tolerance = data.connectorConfig.toleranciaCruceMonto;
    const newPreviewMap: Record<string, string> = {};

    for (let i = 0; i < fileArr.length; i++) {
      const file = fileArr[i];
      setScanProgress({ current: i + 1, total: fileArr.length, file: file.name });

      const targetId = forcedTxId || (batchTargetTxId !== 'AUTO' ? batchTargetTxId : undefined);
      const hintTx = targetId ? workingTxs.find((t) => t.id === targetId) : undefined;

      try {
        const extracted = await extractClaraInvoiceFile({
          file,
          expectedCurrency: hintTx?.moneda,
          expectedAmount: hintTx?.valor,
          expectedMerchant: hintTx?.comercio,
        });
        processedCount += 1;

        const fileDataUrl = await readFileAsDataUrl(file).catch(() => '');
        let savedAttachmentId: string | undefined;
        const mimeType = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
        if (fileDataUrl) {
          savedAttachmentId = `clara-media-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
          await saveClaraMedia(
            {
              id: savedAttachmentId,
              fileName: file.name,
              mimeType,
              size: file.size,
              dataUrl: fileDataUrl,
              createdAtIso: new Date().toISOString(),
            },
            { syncToCloud: Boolean(currentUser), workspaceId: data.docId }
          ).catch(() => {});
        }

        let matchedTx =
          hintTx || findBestTxForExtractedInvoice(extracted, file.name, workingTxs, tolerance);

        if (matchedTx) {
          const updatedTx: ClaraTransaction = {
            ...applyExtractedInvoiceToTransaction(matchedTx, extracted, file.name, tolerance),
            ...(savedAttachmentId ? { pdfAttachmentId: savedAttachmentId, pdfMimeType: mimeType } : {}),
          };
          const idx = workingTxs.findIndex((t) => t.id === matchedTx!.id);
          if (idx >= 0) workingTxs[idx] = updatedTx;
          newPreviewMap[matchedTx.id] = URL.createObjectURL(file);
          matchedCount += 1;
        } else {
          // Create new transaction row directly from extracted invoice when no existing movement matches
          const createdId = `clara-ai-${Date.now()}-${i}`;
          const foreignCheck = data.connectorConfig.detectarExteriorAutomatico
            ? detectIsForeignExpense({
                moneda: extracted.moneda,
                comercio: extracted.razonSocialEmisor,
              })
            : { isForeign: false };

          const newTx: ClaraTransaction = {
            ...applyExtractedInvoiceToTransaction(
              {
                id: createdId,
                claraTxId: `IA-${Date.now().toString().slice(-4)}-${i + 1}`,
                fecha: extracted.fechaFactura || new Date().toISOString().slice(0, 10),
                sociedad: moduleCompanies[0]?.nombre || 'PREMEX',
                tarjetahabiente: extracted.consultorTitular || permissions.displayName || 'Por asignar',
                comercio: extracted.razonSocialEmisor || file.name,
                nitComercio: extracted.nitEmisor,
                pais: foreignCheck.isForeign ? 'Exterior' : 'Colombia',
                moneda: extracted.moneda || 'COP',
                valor: extracted.total || 0,
                centroCosto: extracted.centroCostoSugerido || '',
                observacion: extracted.descripcionSugerida || `Factura ${extracted.numeroFactura}`,
                estadoClara: 'Autorizada',
                origenGasto: foreignCheck.isForeign ? 'exterior' : 'nacional',
                motivoExterior: foreignCheck.reason,
                workManagerStatus: foreignCheck.isForeign ? 'exenta_exterior' : 'pendiente_factura',
                erpDestino: 'SAP',
                estadoContable: 'borrador',
                origenRegistro: 'manual',
              },
              extracted,
              file.name,
              tolerance
            ),
            ...(savedAttachmentId ? { pdfAttachmentId: savedAttachmentId, pdfMimeType: mimeType } : {}),
          };
          workingTxs.unshift(newTx);
          newPreviewMap[createdId] = URL.createObjectURL(file);
          matchedCount += 1;
        }
      } catch (err: any) {
        errors.push(`${file.name}: ${err?.message || 'Error de lectura'}`);
      }
    }

    if (Object.keys(newPreviewMap).length > 0) {
      setInvoicePreviewUrls((prev) => ({ ...prev, ...newPreviewMap }));
    }

    appendLogAndReconcile((prev) => ({
      next: {
        ...prev,
        transactions: workingTxs,
      },
      log: {
        erp: 'Clara',
        tipo: 'rpa_clara',
        cantidadRegistros: processedCount,
        totalMonto: workingTxs.slice(0, processedCount).reduce((s, t) => s + (Number(t.valor) || 0), 0),
        moneda: workingTxs[0]?.moneda || 'COP',
        archivoNombre: `Lectura IA (${fileArr.length} facturas)`,
        estado: errors.length > 0 ? 'alerta' : 'ok',
        detalle:
          errors.length > 0
            ? `${matchedCount}/${fileArr.length} procesadas. Alertas: ${errors[0]}`
            : `${matchedCount} facturas leídas con Gemini IA y validadas en cuadre.`,
      },
    }));

    setIsScanningInvoices(false);
    setScanProgress(null);

    if (errors.length > 0) {
      setBannerFeedback({
        type: matchedCount > 0 ? 'info' : 'error',
        text: `Lectura IA: ${matchedCount} de ${fileArr.length} facturas procesadas. Error: ${errors[0]}`,
      });
    } else {
      setBannerFeedback({
        type: 'ok',
        text: `Lectura IA completada: ${matchedCount} factura(s) extraída(s) y cuadradas.`,
      });
    }
  };

  // Manual transaction add
  const handleCreateManualTx = (e: React.FormEvent) => {
    e.preventDefault();
    const valorNum = Number(newTxForm.valor);
    if (!newTxForm.comercio.trim() || !Number.isFinite(valorNum) || valorNum <= 0) {
      setBannerFeedback({ type: 'error', text: 'Ingresa comercio y valor válido.' });
      return;
    }
    const autoForeign = data.connectorConfig.detectarExteriorAutomatico
      ? detectIsForeignExpense({
          moneda: newTxForm.moneda,
          comercio: newTxForm.comercio,
          sociedad: newTxForm.sociedad,
        })
      : { isForeign: false };

    const created: ClaraTransaction = {
      id: `clara-man-${Date.now()}`,
      claraTxId: `CLR-MAN-${Date.now().toString().slice(-5)}`,
      fecha: newTxForm.fecha,
      sociedad: newTxForm.sociedad,
      tarjetahabiente: newTxForm.tarjetahabiente || actorName,
      comercio: newTxForm.comercio.trim(),
      nitComercio: newTxForm.nitComercio.trim(),
      pais: autoForeign.isForeign ? 'Exterior' : 'Colombia',
      moneda: newTxForm.moneda,
      valor: valorNum,
      centroCosto: newTxForm.centroCosto.trim(),
      observacion: newTxForm.observacion.trim() || `Gasto en ${newTxForm.comercio.trim()}`,
      estadoClara: 'Autorizada',
      origenGasto: autoForeign.isForeign ? 'exterior' : 'nacional',
      motivoExterior: autoForeign.reason,
      workManagerStatus: autoForeign.isForeign ? 'exenta_exterior' : 'pendiente_factura',
      erpDestino: 'SAP',
      estadoContable: 'borrador',
      origenRegistro: 'manual',
    };

    appendLogAndReconcile((prev) => ({
      next: { ...prev, transactions: [created, ...prev.transactions] },
    }));
    setShowAddTxModal(false);
    setNewTxForm((f) => ({ ...f, comercio: '', nitComercio: '', valor: '', observacion: '' }));
    setBannerFeedback({ type: 'ok', text: `Gasto manual ${created.claraTxId} agregado.` });
  };

  // Server connectivity probe (/api/clara/probe)
  const handleRunServerProbe = async () => {
    setIsProbingServer(true);
    try {
      const res = await probeCorporatePortalsFromServer('all');
      setProbeResults(res.results);
      const summary = res.results
        .map((r) => `${r.target.toUpperCase()}: ${r.reachable ? `HTTP ${r.httpStatus}` : 'Bloqueado/VPN'}`)
        .join(' · ');
      onUpdateData(
        (prev) => ({
          ...prev,
          connectorConfig: {
            ...prev.connectorConfig,
            lastServerProbeIso: res.checkedAtIso,
            lastServerProbeSummary: summary,
          },
        }),
        true
      );
      setBannerFeedback({ type: 'info', text: `Diagnóstico de red completado: ${summary}` });
    } catch (err: any) {
      setBannerFeedback({ type: 'error', text: err?.message || 'Error en diagnóstico de red.' });
    } finally {
      setIsProbingServer(false);
    }
  };

  // Local Agent handlers
  const agentUrl = data.connectorConfig.agentUrl || 'http://127.0.0.1:4780';

  const handleTestLocalAgent = async () => {
    setAgentBusyAction('health');
    try {
      const health = await pingLocalAgent(agentUrl, agentBearerToken);
      setAgentHealth(health);
      setBannerFeedback({
        type: 'ok',
        text: `Agente Puente Local conectado (${health.agent} v${health.version}).`,
      });
    } catch (err: any) {
      setAgentHealth(null);
      setBannerFeedback({
        type: 'error',
        text: err?.message || 'No se pudo conectar al Agente Puente Local en 127.0.0.1:4780.',
      });
    } finally {
      setAgentBusyAction(null);
    }
  };

  const handleOpenAgentBrowserSession = async (target: 'clara' | 'workmanager') => {
    setAgentBusyAction(`open_${target}`);
    try {
      const res = await openLocalAgentSession(agentUrl, agentBearerToken, target);
      setBannerFeedback({ type: 'ok', text: res.message });
    } catch (err: any) {
      setBannerFeedback({ type: 'error', text: err?.message || 'Error abriendo sesión.' });
    } finally {
      setAgentBusyAction(null);
    }
  };

  const handleAgentCheckWorkManager = async () => {
    const candidates = scopedTransactions.filter(
      (t) =>
        t.origenGasto !== 'exterior' &&
        (t.facturaNumero || t.workManagerNumeroFactura)
    );
    if (candidates.length === 0) {
      setBannerFeedback({
        type: 'error',
        text: 'Primero extrae o ingresa el número de factura de los gastos nacionales a verificar.',
      });
      return;
    }
    setAgentBusyAction('wm_check');
    try {
      const payload = candidates.map((t) => ({
        txId: t.id,
        numeroFactura: t.facturaNumero || t.workManagerNumeroFactura || '',
        nitEmisor: t.facturaNit || t.nitComercio || '',
        total: t.facturaTotal || t.valor,
        fecha: t.facturaFecha || t.fecha,
      }));
      const res = await runLocalAgentWmCheck(agentUrl, agentBearerToken, payload);
      const mapByTx = new Map(res.results.map((r) => [r.txId, r]));

      appendLogAndReconcile((prev) => ({
        next: {
          ...prev,
          transactions: prev.transactions.map((tx) => {
            const r = mapByTx.get(tx.id);
            if (!r) return tx;
            return {
              ...tx,
              wmRadicacionStatus: r.estado,
              wmRadicacionNumero: r.numeroFactura || tx.wmRadicacionNumero,
              wmRadicacionFecha: r.radicacionFecha || tx.wmRadicacionFecha,
              wmMensajeValidacion: r.mensaje,
              workManagerStatus:
                r.estado === 'radicada'
                  ? 'validada'
                  : r.estado === 'inconsistencia'
                  ? 'diferencia_valor'
                  : 'pendiente_factura',
            };
          }),
        },
        log: {
          erp: 'WorkManager',
          tipo: 'rpa_wm',
          cantidadRegistros: res.results.length,
          totalMonto: candidates.reduce((s, t) => s + t.valor, 0),
          moneda: candidates[0]?.moneda || 'COP',
          archivoNombre: 'Verificación RPA Work Manager (:8037)',
          estado: 'ok',
          detalle: `${res.results.filter((r) => r.estado === 'radicada').length} radicadas confirmadas vía Agente.`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: `Verificación Work Manager (:8037) completada para ${res.results.length} factura(s).`,
      });
    } catch (err: any) {
      setBannerFeedback({ type: 'error', text: err?.message || 'Error consultando Work Manager.' });
    } finally {
      setAgentBusyAction(null);
    }
  };

  const handleAgentExtractClaraRows = async () => {
    setAgentBusyAction('clara_extract');
    try {
      const res = await runLocalAgentClaraExtract(agentUrl, agentBearerToken, data.selectedPeriod);
      const parsed = parseClaraPythonPayload(
        { transactions: res.transactions, rows: res.rows },
        {
          defaultSociedad: moduleCompanies[0]?.nombre || 'PREMEX',
          detectExteriorAuto: data.connectorConfig.detectarExteriorAutomatico,
        }
      );

      let addedCount = 0;
      appendLogAndReconcile((prev) => {
        const existingIds = new Set(prev.transactions.map((t) => t.claraTxId).filter(Boolean));
        const newTxs = parsed.transactions.filter(
          (t) => !t.claraTxId || !existingIds.has(t.claraTxId)
        );
        addedCount = newTxs.length;
        return {
          next: {
            ...prev,
            transactions: [...newTxs, ...prev.transactions],
          },
          log: {
            erp: 'Clara',
            tipo: 'rpa_clara',
            cantidadRegistros: addedCount || res.rawTableRowsCount,
            totalMonto: newTxs.reduce((s, t) => s + t.valor, 0),
            moneda: newTxs[0]?.moneda || 'COP',
            archivoNombre: `Extracción Clara vía Agente (${res.engine || 'Playwright'})`,
            estado: addedCount > 0 || res.rawTableRowsCount > 0 ? 'ok' : 'alerta',
            detalle:
              addedCount > 0
                ? `${addedCount} movimiento(s) nuevos importados desde Clara vía Agente Local.`
                : `${res.rawTableRowsCount} fila(s) detectadas en tabla Clara.`,
          },
        };
      });

      setBannerFeedback({
        type: addedCount > 0 ? 'ok' : 'info',
        text:
          addedCount > 0
            ? `Agente (${res.engine || 'RPA'}) extrajo e importó ${addedCount} movimiento(s) de Clara automáticamente.`
            : `Agente detectó ${res.rawTableRowsCount} fila(s) en la vista de Clara (sin registros nuevos por importar).`,
      });
    } catch (err: any) {
      setBannerFeedback({ type: 'error', text: err?.message || 'Error extrayendo desde Clara.' });
    } finally {
      setAgentBusyAction(null);
    }
  };

  // Import JSON generated by standalone Python script (clara_wm_extraccion.json / wm_resultados_python.json)
  const handleImportPythonJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rawText = await file.text();
      const jsonObj = JSON.parse(rawText);
      const parsed = parseClaraPythonPayload(jsonObj, {
        defaultSociedad: moduleCompanies[0]?.nombre || 'PREMEX',
        detectExteriorAuto: data.connectorConfig.detectarExteriorAutomatico,
      });

      if (parsed.transactions.length === 0 && parsed.wmResults.length === 0) {
        setBannerFeedback({
          type: 'error',
          text: 'El JSON no contiene transactions[], rows[] ni results[] de Python válidos.',
        });
        return;
      }

      let addedTxs = 0;
      let updatedWm = 0;

      appendLogAndReconcile((prev) => {
        const existingIds = new Set(prev.transactions.map((t) => t.claraTxId).filter(Boolean));
        const newTxs = parsed.transactions.filter(
          (t) => !t.claraTxId || !existingIds.has(t.claraTxId)
        );
        addedTxs = newTxs.length;

        const wmByTxId = new Map(
          parsed.wmResults.filter((r) => r.txId).map((r) => [String(r.txId), r])
        );
        const wmByFactura = new Map(
          parsed.wmResults
            .filter((r) => r.numeroFactura)
            .map((r) => [String(r.numeroFactura).toUpperCase(), r])
        );

        const mergedTxs = [...newTxs, ...prev.transactions].map((tx): ClaraTransaction => {
          const match =
            wmByTxId.get(tx.id) ||
            (tx.facturaNumero ? wmByFactura.get(tx.facturaNumero.toUpperCase()) : undefined);
          if (!match) return tx;
          updatedWm += 1;
          const nextWorkManagerStatus: ClaraWorkManagerStatus =
            match.estado === 'radicada'
              ? 'validada'
              : match.estado === 'inconsistencia'
              ? 'diferencia_valor'
              : match.estado === 'exenta_exterior'
              ? 'exenta_exterior'
              : 'pendiente_factura';
          return {
            ...tx,
            wmRadicacionStatus: match.estado,
            wmRadicacionNumero: match.numeroFactura || tx.wmRadicacionNumero,
            wmRadicacionFecha: match.radicacionFecha || tx.wmRadicacionFecha,
            wmMensajeValidacion: match.mensaje || tx.wmMensajeValidacion,
            workManagerStatus: nextWorkManagerStatus,
          };
        });

        return {
          next: {
            ...prev,
            transactions: mergedTxs,
          },
          log: {
            erp: updatedWm > 0 && addedTxs === 0 ? 'WorkManager' : 'Clara',
            tipo: updatedWm > 0 && addedTxs === 0 ? 'rpa_wm' : 'rpa_clara',
            cantidadRegistros: addedTxs + updatedWm,
            totalMonto: newTxs.reduce((s, t) => s + t.valor, 0),
            moneda: newTxs[0]?.moneda || 'COP',
            archivoNombre: file.name,
            estado: 'ok',
            detalle: `Importación Python: ${addedTxs} movimiento(s) Clara, ${updatedWm} estado(s) WM aplicados.`,
          },
        };
      });

      setBannerFeedback({
        type: 'ok',
        text: `JSON Python importado (${file.name}): ${addedTxs} movimiento(s) agregado(s) y ${updatedWm} factura(s) actualizadas en Work Manager.`,
      });
    } catch {
      setBannerFeedback({
        type: 'error',
        text: 'Archivo JSON inválido. Usa el formato generado por clara_wm_standalone.py.',
      });
    }
  };

  const handleDownloadWmPendingPython = () => {
    const res = downloadWmPendingForPythonJson(scopedTransactions);
    setBannerFeedback({
      type: 'ok',
      text: `Descargado ${res.fileName} (${res.count} facturas) para procesarlo con clara_wm_standalone.py.`,
    });
  };

  // Agente n8n Queue, Ingestion, Merge & Prompt Handlers
  const n8nWebhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/clara/n8n-ingest`
      : '/api/clara/n8n-ingest';

  const loadN8nQueue = async (silent = false) => {
    if (!silent) setN8nLoadingQueue(true);
    try {
      const res = await fetchN8nQueuedBatches();
      setN8nQueueBatches(res.batches);
      setN8nSecretConfigured(res.secretConfigured);
    } catch (err: any) {
      if (!silent) {
        setBannerFeedback({
          type: 'error',
          text: err?.message || 'No se pudo consultar la cola Webhook de n8n.',
        });
      }
    } finally {
      if (!silent) setN8nLoadingQueue(false);
    }
  };

  useEffect(() => {
    if (currentUser?.uid) {
      void loadN8nQueue(true);
    }
  }, [currentUser?.uid]);

  useEffect(() => {
    if ((showN8nModal || activeTab === 'conectores' || activeTab === 'conciliacion') && currentUser?.uid) {
      void loadN8nQueue(true);
    }
  }, [showN8nModal, activeTab, currentUser?.uid]);

  const n8nPreview = useMemo(() => {
    if (!n8nRawJsonInput.trim()) return null;
    try {
      const parsed = parseClaraN8nPayload(n8nRawJsonInput, {
        defaultSociedad: moduleCompanies[0]?.nombre || 'PREMEX',
        detectExteriorAuto: data.connectorConfig.detectarExteriorAutomatico,
      });
      const totalItems =
        parsed.transactions.length +
        parsed.workManagerInvoices.length +
        parsed.wmResults.length +
        parsed.vendors.length;
      return {
        valid: totalItems > 0,
        parsed,
        totalItems,
      };
    } catch {
      return {
        valid: false,
        parsed: null,
        totalItems: 0,
      };
    }
  }, [n8nRawJsonInput, moduleCompanies, data.connectorConfig.detectarExteriorAutomatico]);

  const handleApplyN8nPayload = async (
    rawPayload: unknown,
    sourceLabel: string,
    stagedBatchId?: string
  ) => {
    try {
      const parsed = parseClaraN8nPayload(rawPayload, {
        defaultSociedad: moduleCompanies[0]?.nombre || 'PREMEX',
        detectExteriorAuto: data.connectorConfig.detectarExteriorAutomatico,
      });

      const totalParsed =
        parsed.transactions.length +
        parsed.workManagerInvoices.length +
        parsed.wmResults.length +
        parsed.vendors.length;

      if (totalParsed === 0) {
        setBannerFeedback({
          type: 'error',
          text: 'El payload de n8n no contiene movimientos (transactions[]), facturas WM ni terceros válidos.',
        });
        return;
      }

      if (parsed.attachments.length > 0) {
        await Promise.all(
          parsed.attachments.map((att) =>
            saveClaraMedia(
              {
                id: att.attachmentId,
                fileName: att.fileName,
                mimeType: att.mimeType,
                size: att.size,
                dataUrl: att.dataUrl,
                createdAtIso: new Date().toISOString(),
              },
              { syncToCloud: Boolean(currentUser), workspaceId: data.docId }
            ).catch(() => null)
          )
        );
      }

      let summaryResult: ReturnType<typeof mergeN8nReconciliationPayload>['summary'] | null = null;

      onUpdateData((prev) => {
        const { nextData, summary } = mergeN8nReconciliationPayload({
          current: prev,
          parsed,
        });
        summaryResult = summary;

        const newLog: ClaraBatchExportLog = {
          id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          createdAtIso: new Date().toISOString(),
          createdBy: actorName,
          erp: summary.addedWmInvoices > 0 && summary.addedTxs === 0 ? 'WorkManager' : 'Clara',
          tipo: summary.addedWmInvoices > 0 && summary.addedTxs === 0 ? 'rpa_wm' : 'rpa_clara',
          cantidadRegistros:
            summary.addedTxs +
            summary.updatedTxs +
            summary.addedWmInvoices +
            summary.wmUpdatesApplied,
          totalMonto: parsed.transactions.reduce((s, t) => s + (Number(t.valor) || 0), 0),
          moneda: parsed.transactions[0]?.moneda || parsed.workManagerInvoices[0]?.moneda || 'COP',
          archivoNombre: sourceLabel,
          estado: 'ok',
          detalle: `Agente n8n: +${summary.addedTxs} nuevos Clara, ${summary.updatedTxs} actualizados, +${summary.addedWmInvoices} facturas WM, ${summary.pdfsAttached} PDFs adjuntos, ${summary.cuadreOkCount} con cuadre OK.`,
        };

        return {
          ...nextData,
          batchLogs: [newLog, ...nextData.batchLogs].slice(0, 180),
        };
      }, true);

      if (stagedBatchId) {
        await ackN8nQueuedBatch(stagedBatchId).catch(() => {});
        setN8nQueueBatches((prev) => prev.filter((b) => b.batchId !== stagedBatchId));
      } else {
        setN8nRawJsonInput('');
      }

      if (summaryResult) {
        const s = summaryResult as ReturnType<typeof mergeN8nReconciliationPayload>['summary'];
        setBannerFeedback({
          type: 'ok',
          text: `Ingesta n8n conciliada (${sourceLabel}): +${s.addedTxs} movimientos Clara, ${s.updatedTxs} enriquecidos, +${s.addedWmInvoices} facturas WM, ${s.pdfsAttached} PDF(s) adjuntos, ${s.readySapCount} listos para archivo modelo.`,
        });
      }
    } catch (err: any) {
      setBannerFeedback({
        type: 'error',
        text: err?.message || 'Error procesando el JSON del Agente n8n.',
      });
    }
  };

  // Auto-consumo en segundo plano de lotes enviados por n8n (en orden cronológico: WM + PDFs -> Clara)
  useEffect(() => {
    if (!currentUser?.uid || !permissions.canOperate || n8nQueueBatches.length === 0) return;
    if (isProcessingN8nQueueRef.current) return;

    const pending = [...n8nQueueBatches]
      .filter((b) => !processedN8nBatchIdsRef.current.has(b.batchId))
      .sort((a, b) => a.receivedAtIso.localeCompare(b.receivedAtIso));

    if (pending.length === 0) return;

    isProcessingN8nQueueRef.current = true;
    void (async () => {
      try {
        for (const batch of pending) {
          processedN8nBatchIdsRef.current.add(batch.batchId);
          await handleApplyN8nPayload(
            batch.payload,
            `Webhook n8n (${batch.batchId})`,
            batch.batchId
          );
        }
      } finally {
        isProcessingN8nQueueRef.current = false;
      }
    })();
  }, [n8nQueueBatches, currentUser?.uid, permissions.canOperate]);

  // Respaldar PDFs locales hacia Firestore cuando el usuario esté conectado
  useEffect(() => {
    if (!currentUser?.uid || !permissions.canOperate) return;
    const ids = Array.from(
      new Set([
        ...data.transactions.map((t) => t.pdfAttachmentId || '').filter(Boolean),
        ...data.workManagerInvoices.map((w) => w.pdfAttachmentId || '').filter(Boolean),
      ])
    );
    if (ids.length === 0) return;
    void syncLocalClaraMediaToCloud(ids).catch(() => {});
  }, [currentUser?.uid, permissions.canOperate, data.transactions.length, data.workManagerInvoices.length]);

  const handleOpenPdfPreview = async (params: {
    attachmentId?: string;
    sessionUrl?: string;
    title: string;
    fileName?: string;
    mimeType?: string;
  }) => {
    const { attachmentId, sessionUrl, title, fileName, mimeType } = params;
    if (sessionUrl && !attachmentId) {
      setPreviewPdfState({
        title,
        fileName: fileName || 'soporte.pdf',
        mimeType: mimeType || 'application/pdf',
        blobUrl: sessionUrl,
        dataUrl: sessionUrl,
      });
      return;
    }
    if (!attachmentId) {
      setBannerFeedback({ type: 'info', text: 'Este registro aún no tiene archivo PDF/imagen adjunto.' });
      return;
    }

    setIsLoadingPreview(true);
    try {
      const media = await getClaraMedia(attachmentId);
      if (!media) {
        if (sessionUrl) {
          setPreviewPdfState({
            title,
            fileName: fileName || 'soporte.pdf',
            mimeType: mimeType || 'application/pdf',
            blobUrl: sessionUrl,
            dataUrl: sessionUrl,
          });
          return;
        }
        setBannerFeedback({
          type: 'error',
          text: 'No se encontró el archivo PDF adjunto en memoria local ni en la nube.',
        });
        return;
      }
      const blobUrl = dataUrlToBlobUrl(media.dataUrl, media.mimeType) || media.dataUrl;
      setPreviewPdfState({
        title,
        fileName: media.fileName || fileName || 'factura.pdf',
        mimeType: media.mimeType || mimeType || 'application/pdf',
        blobUrl,
        dataUrl: media.dataUrl,
      });
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const handleAttachWmPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = wmPdfAttachTargetId;
    e.target.value = '';
    setWmPdfAttachTargetId(null);
    if (!file || !targetId) return;

    try {
      const dataUrl = await readFileAsDataUrl(file);
      const mimeType = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
      const attId = `clara-wm-pdf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await saveClaraMedia(
        {
          id: attId,
          fileName: file.name,
          mimeType,
          size: file.size,
          dataUrl,
          createdAtIso: new Date().toISOString(),
        },
        { syncToCloud: Boolean(currentUser), workspaceId: data.docId }
      );

      appendLogAndReconcile((prev) => ({
        next: {
          ...prev,
          workManagerInvoices: prev.workManagerInvoices.map((inv) =>
            inv.id === targetId
              ? { ...inv, pdfAttachmentId: attId, pdfFileName: file.name, pdfMimeType: mimeType }
              : inv
          ),
        },
        log: {
          erp: 'WorkManager',
          tipo: 'rpa_wm',
          cantidadRegistros: 1,
          totalMonto: 0,
          moneda: 'COP',
          archivoNombre: file.name,
          estado: 'ok',
          detalle: `PDF adjuntado a factura Work Manager (${file.name}).`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: `PDF "${file.name}" adjuntado y propagado al gasto conciliado correspondiente.`,
      });
    } catch (err: any) {
      setBannerFeedback({
        type: 'error',
        text: err?.message || 'No se pudo adjuntar el PDF.',
      });
    }
  };

  const triggerDownloadBytes = (bytes: Uint8Array, fileName: string, mimeType: string) => {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([buffer], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleDownloadModelExcel = (overrideTxs?: ClaraTransaction[], consultantSlug?: string) => {
    const targetTxs = overrideTxs || modelTargetTransactions;
    if (targetTxs.length === 0) {
      setBannerFeedback({
        type: 'error',
        text: 'No hay gastos disponibles en el filtro actual para generar el archivo modelo.',
      });
      return;
    }
    const dateTag = new Date().toISOString().slice(0, 10);
    const fileNameOverride = consultantSlug
      ? `Archivo_Modelo_Clara_${consultantSlug}_${dateTag}.xlsx`
      : `Archivo_Modelo_Clara_${dateTag}.xlsx`;

    const artifact = buildSapBotExcelArtifact({
      transactions: targetTxs,
      vendors: data.vendors,
      rules: data.costCenterRules,
      connectorConfig: data.connectorConfig,
      userName: actorName,
      fileNameOverride,
    });
    triggerDownloadBytes(
      artifact.xlsxUint8Array,
      artifact.fileName,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    appendLogAndReconcile((prev) => ({
      next: prev,
      log: {
        ...artifact.log,
        estado: 'ok',
        detalle: `Archivo modelo descargado (${artifact.rows.length} fila(s)).`,
      },
    }));
    setBannerFeedback({
      type: 'ok',
      text: `Archivo modelo descargado (${artifact.fileName}) con ${artifact.rows.length} fila(s).`,
    });
  };

  const handleSaveModelToLocalFolder = async () => {
    if (modelTargetTransactions.length === 0) {
      setBannerFeedback({
        type: 'error',
        text: 'No hay gastos disponibles para guardar en carpeta.',
      });
      return;
    }
    const artifact = buildSapBotExcelArtifact({
      transactions: modelTargetTransactions,
      vendors: data.vendors,
      rules: data.costCenterRules,
      connectorConfig: data.connectorConfig,
      userName: actorName,
    });

    const picker = typeof window !== 'undefined' ? (window as any).showDirectoryPicker : undefined;
    if (typeof picker !== 'function') {
      triggerDownloadBytes(
        artifact.xlsxUint8Array,
        artifact.fileName,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      setBannerFeedback({
        type: 'info',
        text: `Tu navegador no permite elegir carpeta directa; se descargó ${artifact.fileName} en tu carpeta de Descargas.`,
      });
      return;
    }

    setIsSavingLocalFolder(true);
    try {
      const dirHandle = await picker({ mode: 'readwrite' });
      const fileHandle = await dirHandle.getFileHandle(artifact.fileName, { create: true });
      const writable = await fileHandle.createWritable();
      const buffer = artifact.xlsxUint8Array.buffer.slice(
        artifact.xlsxUint8Array.byteOffset,
        artifact.xlsxUint8Array.byteOffset + artifact.xlsxUint8Array.byteLength
      ) as ArrayBuffer;
      await writable.write(new Blob([buffer]));
      await writable.close();

      appendLogAndReconcile((prev) => ({
        next: {
          ...prev,
          connectorConfig: {
            ...prev.connectorConfig,
            exportLocalFolderLabel: String(dirHandle.name || 'Carpeta local'),
          },
        },
        log: {
          ...artifact.log,
          estado: 'ok',
          detalle: `Archivo modelo guardado en carpeta local "${dirHandle.name}".`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: `Archivo modelo "${artifact.fileName}" guardado correctamente en la carpeta "${dirHandle.name}".`,
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      triggerDownloadBytes(
        artifact.xlsxUint8Array,
        artifact.fileName,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      setBannerFeedback({
        type: 'info',
        text: `El entorno bloqueó el acceso directo a disco (${err?.message || 'iframe'}). Se descargó ${artifact.fileName} normalmente; también puedes enviarlo a una ruta HTTPS.`,
      });
    } finally {
      setIsSavingLocalFolder(false);
    }
  };

  const handleDispatchModelToRoute = async () => {
    const targetUrl = String(data.connectorConfig.exportRouteUrl || '').trim();
    if (!targetUrl.toLowerCase().startsWith('https://')) {
      setBannerFeedback({
        type: 'error',
        text: 'Ingresa una ruta de destino HTTPS válida (ej. https://tu-servidor.com/webhook/modelo).',
      });
      return;
    }
    if (modelTargetTransactions.length === 0) {
      setBannerFeedback({
        type: 'error',
        text: 'No hay gastos en el filtro actual para cargar a la ruta.',
      });
      return;
    }

    setIsDispatchingRoute(true);
    try {
      const artifact = buildSapBotExcelArtifact({
        transactions: modelTargetTransactions,
        vendors: data.vendors,
        rules: data.costCenterRules,
        connectorConfig: data.connectorConfig,
        userName: actorName,
      });

      const res = await dispatchClaraModelToRoute({
        targetUrl,
        fileName: artifact.fileName,
        xlsxBase64: artifact.xlsxBase64,
        rows: artifact.rows,
        summary: {
          rowsCount: artifact.rows.length,
          selectedPeriod: data.selectedPeriod,
          scopeMode: modelScopeMode,
          generatedBy: actorName,
        },
        routeToken: routeTokenInput.trim() || undefined,
      });

      appendLogAndReconcile((prev) => ({
        next: prev,
        log: {
          ...artifact.log,
          estado: 'ok',
          detalle: `Archivo modelo enviado a ruta ${res.targetHost || targetUrl} (${res.rowsCount} filas).`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: res.message || `Archivo modelo cargado correctamente en ${res.targetHost || 'la ruta configurada'}.`,
      });
    } catch (err: any) {
      setBannerFeedback({
        type: 'error',
        text: err?.message || 'No se pudo cargar el archivo modelo a la ruta configurada.',
      });
    } finally {
      setIsDispatchingRoute(false);
    }
  };

  // Descargar documentos conciliados (Excel 12 columnas + PDFs adjuntos + resumen) en ZIP
  const handleDownloadReconciledBundle = async (
    overrideTxs?: ClaraTransaction[],
    consultantSlug?: string
  ) => {
    const targetTxs =
      overrideTxs ||
      (modelTargetTransactions.length > 0 ? modelTargetTransactions : reconciledTransactions);
    if (targetTxs.length === 0) {
      setBannerFeedback({
        type: 'error',
        text: 'No hay gastos conciliados disponibles para descargar en paquete.',
      });
      return;
    }

    setIsDownloadingBundle(true);
    try {
      const dateTag = new Date().toISOString().slice(0, 10);
      const excelName = consultantSlug
        ? `Archivo_Modelo_Clara_${consultantSlug}_${dateTag}.xlsx`
        : `Archivo_Modelo_Clara_${dateTag}.xlsx`;

      const artifact = buildSapBotExcelArtifact({
        transactions: targetTxs,
        vendors: data.vendors,
        rules: data.costCenterRules,
        connectorConfig: data.connectorConfig,
        userName: actorName,
        fileNameOverride: excelName,
      });

      const zip = new JSZip();
      zip.file(artifact.fileName, artifact.xlsxUint8Array);

      const attachmentIds = Array.from(
        new Set(targetTxs.map((t) => t.pdfAttachmentId || '').filter(Boolean))
      );
      const mediaMap = attachmentIds.length > 0 ? await getClaraMediaBatch(attachmentIds) : {};

      const pdfsFolder = zip.folder('PDFs_Conciliados');
      let includedPdfs = 0;
      const missingPdfRefs: string[] = [];

      targetTxs.forEach((tx, idx) => {
        const refLabel = String(
          tx.facturaNumero || tx.wmRadicacionNumero || tx.workManagerNumeroFactura || tx.claraTxId || tx.id
        )
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 50);
        const consultantDir = String(tx.tarjetahabiente || 'Sin_Consultor')
          .trim()
          .replace(/[^a-zA-Z0-9 _-]/g, '')
          .replace(/\s+/g, '_')
          .slice(0, 50);

        const media = tx.pdfAttachmentId ? mediaMap[tx.pdfAttachmentId] : undefined;
        if (media?.dataUrl) {
          const decoded = dataUrlToUint8Array(media.dataUrl);
          if (decoded && pdfsFolder) {
            const safeOrigName = String(media.fileName || `${refLabel}.pdf`)
              .replace(/[^a-zA-Z0-9._-]/g, '_')
              .slice(0, 80);
            const finalPdfName = safeOrigName.startsWith(refLabel)
              ? safeOrigName
              : `${refLabel}_${safeOrigName}`;
            pdfsFolder.file(`${consultantDir}/${finalPdfName}`, decoded.bytes);
            includedPdfs += 1;
            return;
          }
        }
        if (tx.origenGasto !== 'exterior') {
          missingPdfRefs.push(`${idx + 1}. ${tx.tarjetahabiente} · ${tx.comercio} (${refLabel})`);
        }
      });

      const summaryLines = [
        'PAQUETE DE DOCUMENTOS CONCILIADOS · WORK MANAGER + CLARA',
        `Fecha generación: ${new Date().toLocaleString('es-CO')}`,
        `Generado por: ${actorName}`,
        `Periodo activo: ${data.selectedPeriod}`,
        `Archivo Excel Modelo (12 columnas): ${artifact.fileName}`,
        `Filas en el Excel Modelo: ${artifact.rows.length}`,
        `Soportes PDF/Imágenes incluidos en PDFs_Conciliados/: ${includedPdfs}`,
        '',
        missingPdfRefs.length > 0
          ? `Registros nacionales sin archivo PDF adjunto (${missingPdfRefs.length}):\n${missingPdfRefs.join('\n')}`
          : 'Todos los gastos nacionales incluidos cuentan con soporte adjunto o están exentos del exterior.',
      ];
      zip.file('Resumen_Conciliacion_WM_Clara.txt', summaryLines.join('\n'));

      const zipBytes = await zip.generateAsync({ type: 'uint8array' });
      const zipFileName = consultantSlug
        ? `Conciliados_Clara_WM_${consultantSlug}_${dateTag}.zip`
        : `Conciliados_Clara_WM_${dateTag}.zip`;

      triggerDownloadBytes(zipBytes, zipFileName, 'application/zip');

      appendLogAndReconcile((prev) => ({
        next: prev,
        log: {
          ...artifact.log,
          archivoNombre: zipFileName,
          estado: 'ok',
          detalle: `Paquete conciliado descargado: Excel Modelo (${artifact.rows.length} filas) + ${includedPdfs} PDF(s).`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: `Descargado "${zipFileName}" con el Excel Modelo (${artifact.rows.length} fila(s)) y ${includedPdfs} soporte(s) PDF conciliados.`,
      });
    } catch (err: any) {
      setBannerFeedback({
        type: 'error',
        text: err?.message || 'No se pudo generar el paquete .zip de documentos conciliados.',
      });
    } finally {
      setIsDownloadingBundle(false);
    }
  };

  // Google Drive Folder & Auto-Upload Handlers
  const refreshDriveFoldersList = async (silent = false) => {
    const token = await getAccessToken();
    if (!token) {
      setDriveConnected(false);
      return;
    }
    setDriveConnected(true);
    setDriveErrorNotice(null);
    setIsLoadingDriveFolders(true);
    try {
      const folders = await listDriveFolders({ pageSize: 50 });
      setDriveFolders(folders);
    } catch (err: any) {
      if (err instanceof DriveAuthError) {
        setDriveConnected(false);
        setDriveErrorNotice(err.message);
      } else if (!silent) {
        setDriveErrorNotice(err?.message || 'No se pudieron consultar las carpetas de Google Drive.');
      }
    } finally {
      setIsLoadingDriveFolders(false);
    }
  };

  useEffect(() => {
    let active = true;
    void getAccessToken().then((token) => {
      if (!active) return;
      const hasToken = Boolean(token);
      setDriveConnected(hasToken);
      if (hasToken && showDrivePanel && driveFolders.length === 0) {
        void refreshDriveFoldersList(true);
      }
    });
    return () => {
      active = false;
    };
  }, [currentUser?.uid, showDrivePanel]);

  const handleConnectGoogleDrive = async () => {
    setDriveErrorNotice(null);
    try {
      const token = await reconnectGoogleWorkspace();
      if (!token) {
        setDriveConnected(false);
        setDriveErrorNotice('Conexión con Google Drive cancelada. Vuelve a intentarlo.');
        return;
      }
      setDriveConnected(true);
      await refreshDriveFoldersList(false);
      setBannerFeedback({
        type: 'ok',
        text: 'Google Drive conectado correctamente. Selecciona o crea una carpeta destino.',
      });
    } catch (err: any) {
      setDriveErrorNotice(err?.message || 'No se pudo conectar con Google Drive.');
    }
  };

  const handleValidatePastedDriveFolder = async () => {
    if (!driveFolderUrlInput.trim()) return;
    setIsLoadingDriveFolders(true);
    setDriveErrorNotice(null);
    try {
      const folder = await getDriveFolderMetadata(driveFolderUrlInput);
      onUpdateData(
        (prev) => ({
          ...prev,
          connectorConfig: {
            ...prev.connectorConfig,
            driveFolderId: folder.id,
            driveFolderName: folder.name,
          },
        }),
        true
      );
      setDriveFolders((prev) =>
        prev.some((f) => f.id === folder.id) ? prev : [folder, ...prev]
      );
      setDriveFolderUrlInput('');
      setBannerFeedback({
        type: 'ok',
        text: `Carpeta de Google Drive vinculada: "${folder.name}".`,
      });
    } catch (err: any) {
      if (err instanceof DriveAuthError) setDriveConnected(false);
      setDriveErrorNotice(err?.message || 'No se pudo validar la carpeta en Google Drive.');
    } finally {
      setIsLoadingDriveFolders(false);
    }
  };

  const handleCreateNewDriveFolder = async () => {
    const cleanName = newDriveFolderName.trim() || 'Clara WM - Modelo Contable';
    setIsCreatingDriveFolder(true);
    setDriveErrorNotice(null);
    try {
      const folder = await createDriveFolder(cleanName);
      onUpdateData(
        (prev) => ({
          ...prev,
          connectorConfig: {
            ...prev.connectorConfig,
            driveFolderId: folder.id,
            driveFolderName: folder.name,
          },
        }),
        true
      );
      setDriveFolders((prev) => [folder, ...prev]);
      setBannerFeedback({
        type: 'ok',
        text: `Carpeta "${folder.name}" creada y seleccionada en Google Drive.`,
      });
    } catch (err: any) {
      if (err instanceof DriveAuthError) setDriveConnected(false);
      setDriveErrorNotice(err?.message || 'No se pudo crear la carpeta en Google Drive.');
    } finally {
      setIsCreatingDriveFolder(false);
    }
  };

  const executeDriveUpload = async (params: {
    folderId: string;
    folderName: string;
    fileName: string;
    existingFileIdToOverwrite?: string;
    artifactBytes: Uint8Array;
    rowsCount: number;
    targetTxs: ClaraTransaction[];
    includePdfs: boolean;
    log: ClaraBatchExportLog;
    isAuto?: boolean;
  }) => {
    const uploadedExcel = await uploadBinaryToDriveFolder({
      fileName: params.fileName,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes: params.artifactBytes,
      folderId: params.folderId,
      existingFileIdToOverwrite: params.existingFileIdToOverwrite,
    });

    let uploadedPdfsCount = 0;
    if (params.includePdfs) {
      const attachmentIds = Array.from(
        new Set(params.targetTxs.map((t) => t.pdfAttachmentId || '').filter(Boolean))
      );
      if (attachmentIds.length > 0) {
        const mediaMap = await getClaraMediaBatch(attachmentIds);
        const pdfEntries = params.targetTxs
          .map((tx) => ({ tx, media: tx.pdfAttachmentId ? mediaMap[tx.pdfAttachmentId] : undefined }))
          .filter((item): item is { tx: ClaraTransaction; media: NonNullable<typeof item.media> } =>
            Boolean(item.media?.dataUrl)
          );

        if (pdfEntries.length > 0) {
          const pdfsSubfolder = await findOrCreateChildFolder(
            params.folderId,
            'PDFs_Conciliados'
          );
          for (const { tx, media } of pdfEntries) {
            const decoded = dataUrlToUint8Array(media.dataUrl);
            if (!decoded) continue;
            const refTag = String(
              tx.facturaNumero || tx.wmRadicacionNumero || tx.claraTxId || tx.id
            )
              .replace(/[^a-zA-Z0-9_-]/g, '_')
              .slice(0, 40);
            const safeBase = String(media.fileName || `${refTag}.pdf`)
              .replace(/[^a-zA-Z0-9._-]/g, '_')
              .slice(0, 80);
            const targetPdfName = safeBase.startsWith(refTag)
              ? safeBase
              : `${refTag}_${safeBase}`;
            const existingPdfs = await findExistingDriveFilesByName(
              pdfsSubfolder.id,
              targetPdfName
            ).catch(() => []);
            if (existingPdfs.length === 0) {
              await uploadBinaryToDriveFolder({
                fileName: targetPdfName,
                mimeType: decoded.mimeType || 'application/pdf',
                bytes: decoded.bytes,
                folderId: pdfsSubfolder.id,
              });
              uploadedPdfsCount += 1;
            }
          }
        }
      }
    }

    const folderUrl = `https://drive.google.com/drive/folders/${params.folderId}`;
    setLastDriveUploadResult({
      fileName: uploadedExcel.name,
      webViewLink: uploadedExcel.webViewLink,
      folderName: params.folderName,
      folderUrl,
      pdfsCount: uploadedPdfsCount,
      uploadedAtIso: new Date().toISOString(),
    });

    appendLogAndReconcile((prev) => ({
      next: prev,
      log: {
        ...params.log,
        archivoNombre: uploadedExcel.name,
        estado: 'ok',
        detalle: `${params.isAuto ? 'Carga automática' : 'Carga manual'} a Google Drive ("${params.folderName}"): ${params.rowsCount} fila(s)${
          uploadedPdfsCount > 0 ? ` + ${uploadedPdfsCount} PDF(s)` : ''
        }.`,
      },
    }));

    setBannerFeedback({
      type: 'ok',
      text: `${
        params.isAuto ? 'Carga automática a Google Drive completada' : 'Excel modelo subido a Google Drive'
      }: "${uploadedExcel.name}" en carpeta "${params.folderName}" (${params.rowsCount} fila(s)${
        uploadedPdfsCount > 0 ? ` + ${uploadedPdfsCount} PDF(s)` : ''
      }).`,
    });
  };

  const handleUploadModelToDrive = async (options?: {
    silentAuto?: boolean;
    overrideTxs?: ClaraTransaction[];
  }) => {
    const targetTxs =
      options?.overrideTxs ||
      (modelTargetTransactions.length > 0 ? modelTargetTransactions : reconciledTransactions);

    if (targetTxs.length === 0) {
      if (!options?.silentAuto) {
        setBannerFeedback({
          type: 'error',
          text: 'No hay gastos conciliados o filtrados para cargar a Google Drive.',
        });
      }
      return;
    }

    const folderId = String(data.connectorConfig.driveFolderId || '').trim();
    const folderName = String(data.connectorConfig.driveFolderName || 'Carpeta Google Drive').trim();
    if (!folderId) {
      if (!options?.silentAuto) {
        setShowDrivePanel(true);
        setBannerFeedback({
          type: 'info',
          text: 'Selecciona o crea primero una carpeta destino de Google Drive.',
        });
      }
      return;
    }

    const token = await getAccessToken();
    if (!token) {
      setDriveConnected(false);
      const msg =
        'Conecta tu sesión de Google Drive para habilitar la carga automática del Excel modelo.';
      setDriveErrorNotice(msg);
      if (!options?.silentAuto) {
        setShowDrivePanel(true);
        setBannerFeedback({ type: 'info', text: msg });
      }
      return;
    }

    setIsUploadingToDrive(true);
    setDriveErrorNotice(null);
    try {
      const now = new Date();
      const dateTag = now.toISOString().slice(0, 10);
      const timeTag = now.toTimeString().slice(0, 8).replace(/:/g, '');
      const fileNameOverride = options?.silentAuto
        ? `Archivo_Modelo_Clara_${dateTag}_${timeTag}.xlsx`
        : `Archivo_Modelo_Clara_${dateTag}.xlsx`;

      const artifact = buildSapBotExcelArtifact({
        transactions: targetTxs,
        vendors: data.vendors,
        rules: data.costCenterRules,
        connectorConfig: data.connectorConfig,
        userName: actorName,
        fileNameOverride,
      });

      const includePdfs = Boolean(data.connectorConfig.driveIncludePdfs);

      if (!options?.silentAuto) {
        const existingMatches = await findExistingDriveFilesByName(folderId, artifact.fileName);
        if (existingMatches.length > 0) {
          setDriveOverwriteConfirmState({
            folderId,
            folderName,
            fileName: artifact.fileName,
            existingFileId: existingMatches[0].id,
            existingFileLink: existingMatches[0].webViewLink,
            artifactBytes: artifact.xlsxUint8Array,
            rowsCount: artifact.rows.length,
            targetTxs,
            includePdfs,
            log: artifact.log,
          });
          setIsUploadingToDrive(false);
          return;
        }
      }

      await executeDriveUpload({
        folderId,
        folderName,
        fileName: artifact.fileName,
        artifactBytes: artifact.xlsxUint8Array,
        rowsCount: artifact.rows.length,
        targetTxs,
        includePdfs,
        log: artifact.log,
        isAuto: Boolean(options?.silentAuto),
      });
    } catch (err: any) {
      if (err instanceof DriveAuthError) {
        setDriveConnected(false);
        setDriveErrorNotice(err.message);
      } else {
        setDriveErrorNotice(err?.message || 'Error al subir el Excel modelo a Google Drive.');
      }
      if (!options?.silentAuto) {
        setBannerFeedback({
          type: 'error',
          text: err?.message || 'No se pudo cargar el archivo a Google Drive.',
        });
      }
    } finally {
      setIsUploadingToDrive(false);
    }
  };

  // Carga automática a Google Drive en formato Excel cuando se concilian gastos y la opción está activa
  useEffect(() => {
    if (
      !data.connectorConfig.driveAutoUploadEnabled ||
      !data.connectorConfig.driveFolderId ||
      !driveConnected ||
      reconciledTransactions.length === 0 ||
      isAutoUploadingDriveRef.current
    ) {
      return;
    }

    const sig = reconciledTransactions
      .map(
        (t) =>
          `${t.id}:${t.valor}:${t.workManagerNumeroFactura || t.facturaNumero || ''}:${
            t.sapSociedad || ''
          }:${t.sapCentroCosto || ''}`
      )
      .sort()
      .join('|');

    if (!sig || sig === lastAutoDriveSignatureRef.current) return;
    lastAutoDriveSignatureRef.current = sig;
    isAutoUploadingDriveRef.current = true;

    void handleUploadModelToDrive({
      silentAuto: true,
      overrideTxs: reconciledTransactions,
    }).finally(() => {
      isAutoUploadingDriveRef.current = false;
    });
  }, [
    data.connectorConfig.driveAutoUploadEnabled,
    data.connectorConfig.driveFolderId,
    driveConnected,
    reconciledTransactions,
  ]);

  const handleImportN8nFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setN8nRawJsonInput(text);
      await handleApplyN8nPayload(text, file.name);
    } catch {
      setBannerFeedback({
        type: 'error',
        text: 'No se pudo leer el archivo JSON de n8n.',
      });
    }
  };

  const handleCopyN8nText = async (
    key: 'prompt' | 'url' | 'schema' | 'context' | 'guide',
    text: string
  ) => {
    await navigator.clipboard?.writeText(text).catch(() => {});
    setN8nCopiedKey(key);
    setTimeout(() => setN8nCopiedKey((cur) => (cur === key ? null : cur)), 2200);
  };

  const handleDownloadN8nContext = () => {
    const res = downloadN8nPendingContextJson(data, scopedTransactions);
    setBannerFeedback({
      type: 'ok',
      text: `Contexto descargado (${res.fileName}) con ${res.count} gasto(s) pendientes, reglas de CECO y catálogo de terceros para n8n.`,
    });
  };

  // SAP Bot Dispatch Builders & Exporters
  const readySapTxs = useMemo(() => {
    return scopedTransactions.filter((t) => {
      const wm = getEffectiveWmStatus(t);
      return (wm === 'radicada' || wm === 'exenta_exterior') && evaluateTransactionReadiness(t, data.vendors).ready;
    });
  }, [scopedTransactions, data.vendors]);

  const handleDownloadSapJson = () => {
    const targetTxs = readySapTxs.length > 0 ? readySapTxs : scopedTransactions;
    if (targetTxs.length === 0) {
      setBannerFeedback({ type: 'error', text: 'No hay gastos disponibles para generar paquete SAP.' });
      return;
    }
    const pkg = buildSapBotDispatchPackage({
      transactions: targetTxs,
      vendors: data.vendors,
      rules: data.costCenterRules,
      connectorConfig: data.connectorConfig,
      userName: actorName,
    });
    const fileName = downloadSapBotPackageJson(pkg);
    const idSet = new Set(targetTxs.map((t) => t.id));
    appendLogAndReconcile((prev) => ({
      next: {
        ...prev,
        transactions: prev.transactions.map((t) =>
          idSet.has(t.id)
            ? {
                ...t,
                sapDespachoEstado: t.sapDespachoEstado === 'contabilizado' ? 'contabilizado' : 'en_paquete',
                loteExportacionId: pkg.batchId,
              }
            : t
        ),
      },
      log: {
        erp: 'SAP',
        tipo: 'sap_bot',
        cantidadRegistros: pkg.itemsCount,
        totalMonto: targetTxs.reduce((s, t) => s + t.valor, 0),
        moneda: targetTxs[0]?.moneda || 'COP',
        archivoNombre: fileName,
        estado: 'ok',
        detalle: `Paquete JSON ${pkg.batchId} generado para Bot SAP.`,
      },
    }));
    setBannerFeedback({
      type: 'ok',
      text: `Descargado ${fileName} con ${pkg.itemsCount} registros listos para Bot SAP.`,
    });
  };

  const handleDownloadSapTxt = () => {
    const targetTxs = readySapTxs.length > 0 ? readySapTxs : scopedTransactions;
    if (targetTxs.length === 0) return;
    const pkg = buildSapBotDispatchPackage({
      transactions: targetTxs,
      vendors: data.vendors,
      rules: data.costCenterRules,
      connectorConfig: data.connectorConfig,
      userName: actorName,
    });
    const fileName = downloadSapBotPackageTxt(pkg);
    setBannerFeedback({ type: 'ok', text: `Archivo plano FB60 descargado (${fileName}).` });
  };

  const handleDownloadSapExcel = () => {
    const targetTxs = readySapTxs.length > 0 ? readySapTxs : scopedTransactions;
    if (targetTxs.length === 0) return;
    const log = exportAccountingBatchExcel({
      erp: 'SAP',
      transactions: targetTxs,
      vendors: data.vendors,
      rules: data.costCenterRules,
      userName: actorName,
    });
    appendLogAndReconcile((prev) => ({
      next: prev,
      log: { ...log, estado: 'ok', detalle: 'Lote Excel FB60 descargado para contabilización asistida.' },
    }));
    setBannerFeedback({ type: 'ok', text: `Lote Excel SAP descargado (${log.archivoNombre}).` });
  };

  const handleDispatchSapToLocalAgent = async () => {
    const targetTxs = readySapTxs.length > 0 ? readySapTxs : scopedTransactions;
    if (targetTxs.length === 0) {
      setBannerFeedback({ type: 'error', text: 'No hay registros listos para despachar a SAP.' });
      return;
    }
    const pkg = buildSapBotDispatchPackage({
      transactions: targetTxs,
      vendors: data.vendors,
      rules: data.costCenterRules,
      connectorConfig: data.connectorConfig,
      userName: actorName,
    });
    setAgentBusyAction('sap_dispatch');
    try {
      const res = await dispatchSapPackageToLocalAgent(agentUrl, agentBearerToken, pkg);
      const idSet = new Set(targetTxs.map((t) => t.id));
      appendLogAndReconcile((prev) => ({
        next: {
          ...prev,
          transactions: prev.transactions.map((t) =>
            idSet.has(t.id)
              ? {
                  ...t,
                  sapDespachoEstado: 'enviado_agente',
                  sapMensaje: `Enviado a ${res.savedFile}`,
                  loteExportacionId: pkg.batchId,
                }
              : t
          ),
        },
        log: {
          erp: 'SAP',
          tipo: 'sap_bot',
          cantidadRegistros: res.itemsCount,
          totalMonto: targetTxs.reduce((s, t) => s + t.valor, 0),
          moneda: targetTxs[0]?.moneda || 'COP',
          archivoNombre: res.savedFile,
          estado: 'ok',
          detalle: `Depositado en cola local del Bot SAP (${res.fullPath}).`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: `Paquete enviado al Agente Local (${res.savedFile}). Ejecuta ahora el Bot SAP.`,
      });
    } catch (err: any) {
      setBannerFeedback({ type: 'error', text: err?.message || 'Error enviando al Agente Local.' });
    } finally {
      setAgentBusyAction(null);
    }
  };

  // Re-import sap_results.json generated by sap_posting_bot.py or sap_odata_poster.mjs
  const handleImportSapResultsJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list: Array<{
        txId: string;
        status?: string;
        sapDocContable?: string;
        message?: string;
      }> = Array.isArray(parsed?.results) ? parsed.results : [];
      if (list.length === 0) {
        setBannerFeedback({ type: 'error', text: 'El JSON no contiene el arreglo results[].' });
        return;
      }
      const resMap = new Map(list.map((r) => [r.txId, r]));
      let postedCount = 0;

      appendLogAndReconcile((prev) => ({
        next: {
          ...prev,
          transactions: prev.transactions.map((t) => {
            const r = resMap.get(t.id);
            if (!r) return t;
            const isOk = r.status === 'contabilizado';
            if (isOk) postedCount += 1;
            return {
              ...t,
              sapDocContable: r.sapDocContable || t.sapDocContable,
              sapMensaje: r.message || t.sapMensaje,
              sapDespachoEstado:
                r.status === 'contabilizado'
                  ? 'contabilizado'
                  : r.status === 'error'
                  ? 'error'
                  : 'en_paquete',
              estadoContable: isOk ? 'contabilizado' : t.estadoContable,
            };
          }),
        },
        log: {
          erp: 'SAP',
          tipo: 'sap_bot',
          cantidadRegistros: list.length,
          totalMonto: 0,
          moneda: 'COP',
          archivoNombre: file.name,
          estado: postedCount > 0 ? 'ok' : 'alerta',
          detalle: `Resultado bot SAP importado: ${postedCount} contabilizado(s) de ${list.length}.`,
        },
      }));
      setBannerFeedback({
        type: 'ok',
        text: `Resultados SAP importados (${file.name}): ${postedCount} contabilizado(s).`,
      });
    } catch {
      setBannerFeedback({ type: 'error', text: 'Archivo JSON de resultados SAP inválido.' });
    }
  };

  // Vendor quick create from missing candidates
  const handleQuickCreateVendor = (candidate: ReturnType<typeof detectPendingVendorCandidates>[number]) => {
    const newVendor: ClaraVendor = candidate.existingVendor
      ? {
          ...candidate.existingVendor,
          nitTaxId: candidate.nitSugerido || candidate.existingVendor.nitTaxId,
        }
      : {
          id: `vnd-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          nitTaxId: candidate.nitSugerido || 'PENDIENTE-NIT',
          razonSocial: candidate.comercio.toUpperCase(),
          aliasComerciosClara: [candidate.comercio],
          pais: candidate.paisSugerido,
          esExterior: candidate.esExterior,
          tipoPersona: candidate.esExterior ? 'Extranjero' : 'Jurídica',
          regimenFiscal: candidate.esExterior ? 'Proveedor del Exterior' : 'Responsable de IVA',
          erpObjetivo: 'SAP',
          codigoTerceroSap: '',
          estadoCreacion: 'pendiente_crear',
          notas: 'Creado automáticamente desde detección Clara/IA.',
        };

    appendLogAndReconcile((prev) => ({
      next: {
        ...prev,
        vendors: candidate.existingVendor
          ? prev.vendors.map((v) => (v.id === newVendor.id ? newVendor : v))
          : [newVendor, ...prev.vendors],
      },
    }));
    setBannerFeedback({
      type: 'ok',
      text: `Tercero ${newVendor.razonSocial} registrado en el catálogo. Asigna su Código Acreedor SAP.`,
    });
  };

  const handleAddCostCenterRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRuleForm.centroCostoClara.trim() || !newRuleForm.codigoCentroCostoErp.trim()) return;
    const rule: ClaraCostCenterRule = {
      id: `cc-rule-${Date.now()}`,
      sociedad: newRuleForm.sociedad,
      centroCostoClara: newRuleForm.centroCostoClara.trim(),
      erpDestino: 'SAP',
      codigoCentroCostoErp: newRuleForm.codigoCentroCostoErp.trim(),
      sociedadSap: newRuleForm.sociedadSap.trim() || '1000',
      cuentaContableDefault: newRuleForm.cuentaContableDefault.trim(),
      activa: true,
    };
    appendLogAndReconcile((prev) => ({
      next: { ...prev, costCenterRules: [rule, ...prev.costCenterRules] },
    }));
    setNewRuleForm((r) => ({ ...r, centroCostoClara: '', codigoCentroCostoErp: '' }));
  };

  const editingTx = useMemo(
    () => data.transactions.find((t) => t.id === editingTxId) || null,
    [data.transactions, editingTxId]
  );

  return (
    <div className="min-h-screen bg-[#F6F7F5] text-zinc-900 flex font-sans antialiased">
      <ClaraSidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        isOpenMobile={isMobileMenuOpen}
        onCloseMobile={() => setIsMobileMenuOpen(false)}
        isCollapsedDesktop={isSidebarCollapsed}
        onToggleDesktopCollapse={toggleSidebarCollapsed}
        onSwitchModule={onSwitchModule}
        permissions={permissions}
        reconciledCount={metrics.reconciled}
        transactionsCount={scopedTransactions.length}
        pendingWmCount={metrics.wmCounts.pendiente + metrics.wmCounts.no_radicada + metrics.wmCounts.inconsistencia}
        readySapCount={metrics.sapReady}
        pendingVendorsCount={missingVendors.length}
        logsCount={data.batchLogs.length}
        agentConnected={Boolean(agentHealth?.ok)}
      />

      <div
        className={`flex-1 ${
          isSidebarCollapsed ? 'lg:pl-0' : 'lg:pl-64'
        } flex flex-col min-w-0 transition-[padding] duration-200 ease-out`}
      >
        <ClaraHeader
          activeTab={activeTab}
          selectedPeriod={data.selectedPeriod}
          availablePeriods={availablePeriods}
          onChangePeriod={(p) => onUpdateData((prev) => ({ ...prev, selectedPeriod: p }), false)}
          onToggleMobileMenu={() => setIsMobileMenuOpen(true)}
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleDesktopSidebar={toggleSidebarCollapsed}
          onSwitchModule={onSwitchModule}
          onReconcileAll={handleReconcileAll}
          onDownloadClaraTemplate={downloadClaraImportTemplate}
          onDownloadWmTemplate={downloadWorkManagerImportTemplate}
          onDownloadSapJson={handleDownloadSapJson}
          onDownloadSapExcel={handleDownloadSapExcel}
          onSaveToCloud={handleSaveCloudClick}
          isSavingCloud={isSavingCloud}
          hasUnsavedChanges={data.hasUnsavedChanges}
          currentUser={currentUser}
          onSignInWithGoogle={onSignInWithGoogle}
          onSignOut={onSignOut}
          permissions={permissions}
        />

        {/* Hidden file inputs */}
        <input
          ref={claraFileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={handleImportClaraFile}
        />
        <input
          ref={wmFileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          className="hidden"
          onChange={handleImportWmFile}
        />
        <input
          ref={batchInvoicesInputRef}
          type="file"
          multiple
          accept="image/*,.pdf"
          className="hidden"
          onChange={(e) => {
            void handleBatchInvoiceFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={singleInvoiceInputRef}
          type="file"
          accept="image/*,.pdf"
          className="hidden"
          onChange={(e) => {
            if (editingTx) {
              void handleBatchInvoiceFiles(e.target.files, editingTx.id);
            }
            e.target.value = '';
          }}
        />
        <input
          ref={sapResultsInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={handleImportSapResultsJson}
        />
        <input
          ref={pythonJsonInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={handleImportPythonJson}
        />
        <input
          ref={n8nJsonFileInputRef}
          type="file"
          accept=".json,application/json,.txt"
          className="hidden"
          onChange={handleImportN8nFile}
        />
        <input
          ref={wmPdfInputRef}
          type="file"
          accept=".pdf,image/*"
          className="hidden"
          onChange={handleAttachWmPdf}
        />

        <main className="flex-1 p-4 lg:p-6 max-w-7xl w-full mx-auto space-y-5 pb-16">
          {bannerFeedback && (
            <div
              className={`rounded-xl border px-4 py-3 text-xs font-medium flex items-center justify-between gap-3 ${
                bannerFeedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : bannerFeedback.type === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-900'
                  : 'bg-sky-50 border-sky-200 text-sky-900'
              }`}
            >
              <span>{bannerFeedback.text}</span>
              <button
                type="button"
                onClick={() => setBannerFeedback(null)}
                className="p-1 rounded-lg hover:bg-black/5 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Search & Period Filter Bar (shown on main operational tabs) */}
          {activeTab !== 'conectores' && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar comercio, NIT, factura, titular o ID Clara..."
                  className="w-full pl-9 pr-8 py-2 bg-white border border-stone-200 rounded-xl text-xs text-zinc-800 placeholder:text-zinc-400 focus:outline-hidden focus:ring-2 focus:ring-violet-600/25 focus:border-violet-600"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs text-zinc-500">
                <span className="font-medium">
                  Modo activo:{' '}
                  <strong className="text-zinc-800">
                    {agentHealth?.ok ? 'Agente Local Playwright + IA' : 'Web Híbrido + Gemini IA'}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('conectores')}
                  className="text-violet-700 hover:underline font-semibold cursor-pointer"
                >
                  Configurar conectores
                </button>
              </div>
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB PRINCIPAL: GASTOS CONCILIADOS POR CONSULTOR & MODELO         */}
          {/* ================================================================ */}
          {activeTab === 'conciliacion' && (
            <div className="space-y-5">
              {/* Summary Strip */}
              <div className="bg-white rounded-xl border border-stone-200 grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-stone-100">
                <div className="p-4">
                  <div className="text-xs font-medium text-zinc-500">Gastos Conciliados</div>
                  <div className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
                    {metrics.reconciled}
                    <span className="text-sm font-medium text-zinc-400 ml-1">/ {metrics.total}</span>
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs font-medium text-zinc-500">Consultores Activos</div>
                  <div className="mt-1 text-2xl font-bold text-zinc-900 tabular-nums">
                    {consultantGroups.length}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs font-medium text-zinc-500">Facturas WM Extraídas</div>
                  <div className="mt-1 text-2xl font-bold text-violet-700 tabular-nums">
                    {scopedWmInvoices.length}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs font-medium text-zinc-500">Con PDF Adjunto</div>
                  <div className="mt-1 text-2xl font-bold text-sky-700 tabular-nums">
                    {metrics.withPdf}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs font-medium text-zinc-500">Cola n8n Pendiente</div>
                  <div className="mt-1 text-2xl font-bold text-amber-700 tabular-nums">
                    {n8nQueueBatches.length}
                  </div>
                </div>
              </div>

              {/* Generador, Descarga y Carga a Ruta del Archivo Modelo (12 Columnas) */}
              <div className="bg-white rounded-xl border border-stone-200 p-4 lg:p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-zinc-900 flex items-center gap-2">
                      <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                      <span>Archivo Modelo de Contabilización (12 Columnas) · Descarga y Carga a Ruta</span>
                    </h3>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Flujo automático: n8n extrae Work Manager + PDF → extrae Clara → conciliación por consultor → descarga o envío directo del modelo.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDownloadModelExcel()}
                      disabled={modelTargetTransactions.length === 0}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl cursor-pointer disabled:opacity-45"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Descargar Modelo (.xlsx)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDownloadReconciledBundle()}
                      disabled={modelTargetTransactions.length === 0 || isDownloadingBundle}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-emerald-950 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl cursor-pointer disabled:opacity-45"
                      title="Descarga un archivo .zip con el Excel Modelo (12 columnas) + todos los PDFs conciliados"
                    >
                      {isDownloadingBundle ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700" />
                      ) : (
                        <Archive className="w-3.5 h-3.5 text-emerald-700" />
                      )}
                      <span>Descargar Conciliados (.zip)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setShowDrivePanel((v) => !v);
                        if (!showDrivePanel) {
                          void refreshDriveFoldersList(true);
                        }
                      }}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border transition-colors cursor-pointer ${
                        showDrivePanel
                          ? 'bg-sky-700 text-white border-sky-700'
                          : 'bg-sky-50 text-sky-900 border-sky-200 hover:bg-sky-100'
                      }`}
                    >
                      <HardDrive className="w-3.5 h-3.5" />
                      <span>
                        {data.connectorConfig.driveFolderName
                          ? `Google Drive (${data.connectorConfig.driveFolderName})`
                          : 'Google Drive'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleSaveModelToLocalFolder()}
                      disabled={modelTargetTransactions.length === 0 || isSavingLocalFolder}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-800 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl cursor-pointer disabled:opacity-45"
                      title="Elige una carpeta local o sincronizada (OneDrive/Drive/Red) donde guardar directamente el Excel"
                    >
                      {isSavingLocalFolder ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-700" />
                      ) : (
                        <FolderOpen className="w-3.5 h-3.5 text-violet-700" />
                      )}
                      <span>
                        {data.connectorConfig.exportLocalFolderLabel
                          ? `Carpeta Local (${data.connectorConfig.exportLocalFolderLabel})`
                          : 'Carpeta Local'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowRouteDispatchPanel((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border transition-colors cursor-pointer ${
                        showRouteDispatchPanel
                          ? 'bg-violet-700 text-white border-violet-700'
                          : 'bg-violet-50 text-violet-900 border-violet-200 hover:bg-violet-100'
                      }`}
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Ruta HTTPS</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setN8nModalTab('ingesta');
                        setShowN8nModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl cursor-pointer"
                    >
                      <Workflow className="w-3.5 h-3.5 text-emerald-700" />
                      <span>n8n ({n8nQueueBatches.length})</span>
                    </button>
                  </div>
                </div>

                {/* Scope Filters */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-100 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Alcance de gastos para archivo modelo"
                      value={modelScopeMode}
                      onChange={(e) => setModelScopeMode(e.target.value as 'reconciled' | 'all')}
                      className="px-2.5 py-1.5 bg-white border border-stone-200 rounded-lg font-semibold text-zinc-800"
                    >
                      <option value="reconciled">Solo Gastos Conciliados ({reconciledTransactions.length})</option>
                      <option value="all">Todos los Movimientos ({scopedTransactions.length})</option>
                    </select>

                    <select
                      aria-label="Filtrar consultor"
                      value={selectedConsultantFilter}
                      onChange={(e) => setSelectedConsultantFilter(e.target.value)}
                      className="px-2.5 py-1.5 bg-white border border-stone-200 rounded-lg font-medium text-zinc-700"
                    >
                      <option value="ALL">Todos los Consultores ({consultantGroups.length})</option>
                      {consultantGroups.map((g) => (
                        <option key={g.consultantKey} value={g.consultantKey}>
                          {g.consultorName} ({g.reconciledCount}/{g.totalCount})
                        </option>
                      ))}
                    </select>

                    <span className="text-zinc-500 font-medium">
                      Filas listas en el modelo:{' '}
                      <strong className="text-zinc-900 tabular-nums">{modelPreviewRows.length}</strong>
                    </span>

                    {data.connectorConfig.driveAutoUploadEnabled && data.connectorConfig.driveFolderName && (
                      <span className="text-sky-700 font-semibold">
                        · Auto-carga Drive activa ({data.connectorConfig.driveFolderName})
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowModelPreviewTable((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-700 hover:underline cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>
                      {showModelPreviewTable
                        ? 'Ocultar vista previa (12 columnas)'
                        : 'Ver vista previa del modelo (12 columnas)'}
                    </span>
                  </button>
                </div>

                {/* Google Drive Folder & Auto-Upload Drawer */}
                {showDrivePanel && (
                  <div className="p-4 rounded-xl bg-sky-50/60 border border-sky-200 space-y-3.5 text-xs">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-zinc-900 flex items-center gap-2">
                          <HardDrive className="w-4 h-4 text-sky-700" />
                          <span>Carpeta de Google Drive para Excel Modelo y Documentos Conciliados</span>
                        </div>
                        <div className="text-[11px] text-zinc-600 mt-0.5">
                          Sube el Excel modelo (12 columnas) directamente a tu carpeta de Google Drive o activa la carga automática cada vez que se concilien gastos.
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {!driveConnected ? (
                          <button
                            type="button"
                            onClick={() => void handleConnectGoogleDrive()}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-sky-700 hover:bg-sky-800 rounded-xl cursor-pointer"
                          >
                            <Link2 className="w-3.5 h-3.5" />
                            <span>Conectar Google Drive</span>
                          </button>
                        ) : (
                          <>
                            <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                              Google Drive conectado
                            </span>
                            <button
                              type="button"
                              disabled={isLoadingDriveFolders}
                              onClick={() => void refreshDriveFoldersList(false)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-lg cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 text-sky-700 ${
                                  isLoadingDriveFolders ? 'animate-spin' : ''
                                }`}
                              />
                              <span>Actualizar</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {driveErrorNotice && (
                      <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-center justify-between gap-2">
                        <span>{driveErrorNotice}</span>
                        {!driveConnected && (
                          <button
                            type="button"
                            onClick={() => void handleConnectGoogleDrive()}
                            className="px-2.5 py-1 text-[11px] font-bold text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer shrink-0"
                          >
                            Reconectar
                          </button>
                        )}
                      </div>
                    )}

                    {driveConnected && (
                      <>
                        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                          <div>
                            <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                              1. Seleccionar Carpeta Existente en Drive
                            </label>
                            <select
                              aria-label="Carpeta destino en Google Drive"
                              value={data.connectorConfig.driveFolderId || ''}
                              onChange={(e) => {
                                const selectedId = e.target.value;
                                const match = driveFolders.find((f) => f.id === selectedId);
                                onUpdateData(
                                  (prev) => ({
                                    ...prev,
                                    connectorConfig: {
                                      ...prev.connectorConfig,
                                      driveFolderId: selectedId,
                                      driveFolderName: match?.name || '',
                                    },
                                  }),
                                  true
                                );
                              }}
                              className="w-full px-3 py-2 bg-white border border-stone-200 rounded-lg text-xs font-medium text-zinc-800"
                            >
                              <option value="">-- Elige una carpeta de Drive --</option>
                              {data.connectorConfig.driveFolderId &&
                                !driveFolders.some(
                                  (f) => f.id === data.connectorConfig.driveFolderId
                                ) && (
                                  <option value={data.connectorConfig.driveFolderId}>
                                    {data.connectorConfig.driveFolderName ||
                                      data.connectorConfig.driveFolderId}
                                  </option>
                                )}
                              {driveFolders.map((folder) => (
                                <option key={folder.id} value={folder.id}>
                                  {folder.name}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                              2. O Pegar Link / ID de Carpeta Drive
                            </label>
                            <div className="flex gap-1.5">
                              <input
                                type="text"
                                value={driveFolderUrlInput}
                                onChange={(e) => setDriveFolderUrlInput(e.target.value)}
                                placeholder="https://drive.google.com/drive/folders/..."
                                className="flex-1 min-w-0 px-3 py-2 bg-white border border-stone-200 rounded-lg text-xs font-mono"
                              />
                              <button
                                type="button"
                                disabled={!driveFolderUrlInput.trim() || isLoadingDriveFolders}
                                onClick={() => void handleValidatePastedDriveFolder()}
                                className="px-3 py-2 text-xs font-semibold text-sky-900 bg-white hover:bg-sky-100 border border-sky-200 rounded-lg cursor-pointer disabled:opacity-45 shrink-0"
                              >
                                Validar
                              </button>
                            </div>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                              3. O Crear Carpeta Nueva en Drive
                            </label>
                            <div className="flex gap-1.5">
                              <input
                                type="text"
                                value={newDriveFolderName}
                                onChange={(e) => setNewDriveFolderName(e.target.value)}
                                placeholder="Clara WM - Modelo Contable"
                                className="flex-1 min-w-0 px-3 py-2 bg-white border border-stone-200 rounded-lg text-xs"
                              />
                              <button
                                type="button"
                                disabled={isCreatingDriveFolder}
                                onClick={() => void handleCreateNewDriveFolder()}
                                className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg cursor-pointer disabled:opacity-45 shrink-0"
                              >
                                {isCreatingDriveFolder ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <FolderPlus className="w-3.5 h-3.5" />
                                )}
                                <span>Crear</span>
                              </button>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-2 border-t border-sky-200/70">
                          <div className="flex flex-wrap items-center gap-4">
                            <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-zinc-800">
                              <input
                                type="checkbox"
                                checked={Boolean(data.connectorConfig.driveAutoUploadEnabled)}
                                onChange={(e) =>
                                  onUpdateData(
                                    (prev) => ({
                                      ...prev,
                                      connectorConfig: {
                                        ...prev.connectorConfig,
                                        driveAutoUploadEnabled: e.target.checked,
                                      },
                                    }),
                                    true
                                  )
                                }
                                className="rounded border-stone-300 text-sky-700"
                              />
                              <span>Cargar automáticamente a Drive cuando haya conciliaciones nuevas</span>
                            </label>

                            <label className="inline-flex items-center gap-2 cursor-pointer font-medium text-zinc-800">
                              <input
                                type="checkbox"
                                checked={Boolean(data.connectorConfig.driveIncludePdfs)}
                                onChange={(e) =>
                                  onUpdateData(
                                    (prev) => ({
                                      ...prev,
                                      connectorConfig: {
                                        ...prev.connectorConfig,
                                        driveIncludePdfs: e.target.checked,
                                      },
                                    }),
                                    true
                                  )
                                }
                                className="rounded border-stone-300 text-sky-700"
                              />
                              <span>Subir también PDFs conciliados (subcarpeta PDFs_Conciliados)</span>
                            </label>
                          </div>

                          <button
                            type="button"
                            disabled={
                              isUploadingToDrive ||
                              modelTargetTransactions.length === 0 ||
                              !data.connectorConfig.driveFolderId
                            }
                            onClick={() => void handleUploadModelToDrive({ silentAuto: false })}
                            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-sky-700 hover:bg-sky-800 rounded-xl cursor-pointer disabled:opacity-45 shrink-0"
                          >
                            {isUploadingToDrive ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CloudUpload className="w-3.5 h-3.5" />
                            )}
                            <span>Subir Modelo (.xlsx) a Drive Ahora</span>
                          </button>
                        </div>

                        {lastDriveUploadResult && (
                          <div className="p-3 rounded-lg bg-white border border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                            <div className="text-zinc-700">
                              Último archivo subido:{' '}
                              <strong className="text-zinc-900">{lastDriveUploadResult.fileName}</strong>{' '}
                              en <strong className="text-sky-800">{lastDriveUploadResult.folderName}</strong>
                              {lastDriveUploadResult.pdfsCount > 0 && (
                                <span className="ml-1 text-emerald-700 font-semibold">
                                  (+{lastDriveUploadResult.pdfsCount} PDF(s))
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-3">
                              <a
                                href={lastDriveUploadResult.webViewLink}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-sky-700 hover:underline"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Abrir Excel en Drive</span>
                              </a>
                              <a
                                href={lastDriveUploadResult.folderUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-zinc-700 hover:underline"
                              >
                                <FolderOpen className="w-3.5 h-3.5" />
                                <span>Abrir Carpeta</span>
                              </a>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Inline Route Upload Drawer */}
                {showRouteDispatchPanel && (
                  <div className="p-4 rounded-xl bg-stone-50 border border-stone-200 space-y-3 text-xs">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-zinc-900">
                          Enviar Archivo Modelo (.xlsx + filas JSON) a Ruta Corporativa o Webhook n8n/RPA
                        </div>
                        <div className="text-[11px] text-zinc-500 mt-0.5">
                          Requiere URL HTTPS pública (ej. endpoint SharePoint/PowerAutomate/n8n/ERP). El token se usa solo en memoria y no se guarda.
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                          URL de Ruta Destino (HTTPS)
                        </label>
                        <input
                          type="url"
                          value={data.connectorConfig.exportRouteUrl || ''}
                          onChange={(e) =>
                            onUpdateData(
                              (prev) => ({
                                ...prev,
                                connectorConfig: {
                                  ...prev.connectorConfig,
                                  exportRouteUrl: e.target.value,
                                },
                              }),
                              true
                            )
                          }
                          placeholder="https://n8n.tu-empresa.com/webhook/cargar-modelo-sap"
                          className="w-full px-3 py-2 bg-white border border-stone-200 rounded-lg font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-zinc-600 mb-1">
                          Token Bearer (opcional, solo sesión)
                        </label>
                        <input
                          type="password"
                          value={routeTokenInput}
                          onChange={(e) => setRouteTokenInput(e.target.value)}
                          placeholder="Opcional si usa CLARA_ROUTE_DISPATCH_TOKEN"
                          className="w-full px-3 py-2 bg-white border border-stone-200 rounded-lg font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-500">
                        Se enviará el Excel modelo en base64 + arreglo de {modelPreviewRows.length} fila(s) estructurada(s).
                      </span>
                      <button
                        type="button"
                        disabled={isDispatchingRoute || modelTargetTransactions.length === 0}
                        onClick={() => void handleDispatchModelToRoute()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-xl cursor-pointer disabled:opacity-45"
                      >
                        {isDispatchingRoute ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Send className="w-3.5 h-3.5" />
                        )}
                        <span>Cargar Archivo Modelo a Ruta</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Collapsible 12-column Live Model Preview Table */}
                {showModelPreviewTable && (
                  <div className="rounded-xl border border-stone-200 overflow-hidden">
                    <div className="overflow-x-auto max-h-80">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                            <th className="py-2 px-2.5">Sociedad</th>
                            <th className="py-2 px-2.5">Fondo</th>
                            <th className="py-2 px-2.5">Operación contable</th>
                            <th className="py-2 px-2.5 text-right">Importe</th>
                            <th className="py-2 px-2.5">Indicador</th>
                            <th className="py-2 px-2.5">Fecha Doc</th>
                            <th className="py-2 px-2.5">Fecha contable</th>
                            <th className="py-2 px-2.5">NIT/Asignacion</th>
                            <th className="py-2 px-2.5">Referencia</th>
                            <th className="py-2 px-2.5">Detalle/TXT</th>
                            <th className="py-2 px-2.5">Centro de costos</th>
                            <th className="py-2 px-2.5">Clase factura</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100 text-[11px] font-mono">
                          {modelPreviewRows.length === 0 ? (
                            <tr>
                              <td colSpan={12} className="py-6 text-center text-zinc-400 font-sans">
                                No hay filas para mostrar en la vista previa del modelo.
                              </td>
                            </tr>
                          ) : (
                            modelPreviewRows.map((row, idx) => (
                              <tr key={`${row.Referencia}-${idx}`} className="hover:bg-stone-50/70">
                                <td className="py-2 px-2.5 whitespace-nowrap font-bold text-zinc-800">{row.Sociedad}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap">{row.Fondo}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap">{row['Operación contable']}</td>
                                <td className="py-2 px-2.5 text-right whitespace-nowrap tabular-nums">{row.Importe}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap">{row.Indicador}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap">{row['Fecha Doc']}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap">{row['Fecha contable']}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap">{row['NIT/Asignacion'] || '-'}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap text-violet-800">{row.Referencia}</td>
                                <td className="py-2 px-2.5 max-w-[220px] truncate" title={row['Detalle/TXT']}>
                                  {row['Detalle/TXT']}
                                </td>
                                <td className="py-2 px-2.5 whitespace-nowrap">{row['Centro de costos'] || '-'}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap font-sans">{row['Clase factura']}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>

              {/* Consultant Grouped Reconciliation Cards */}
              {consultantGroups.length === 0 ? (
                <div className="bg-white rounded-xl border border-stone-200 p-10 text-center space-y-3">
                  <div className="text-sm font-bold text-zinc-800">
                    Aún no hay gastos conciliados o movimientos cargados en este periodo
                  </div>
                  <p className="text-xs text-zinc-500 max-w-lg mx-auto">
                    Envía las facturas extraídas de Work Manager (con su PDF) y los movimientos de Clara desde n8n o impórtalos en las pestañas de extracción para ver el resumen conciliado por consultor.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setActiveTab('workmanager')}
                      className="px-3.5 py-2 text-xs font-semibold text-violet-900 bg-violet-50 hover:bg-violet-100 border border-violet-200 rounded-xl cursor-pointer"
                    >
                      Ir a Extracción Work Manager
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('bandeja')}
                      className="px-3.5 py-2 text-xs font-semibold text-zinc-800 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl cursor-pointer"
                    >
                      Ir a Extracción Datos Clara
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {consultantGroups
                    .filter(
                      (g) => selectedConsultantFilter === 'ALL' || g.consultantKey === selectedConsultantFilter
                    )
                    .map((group) => {
                      const isExpanded =
                        expandedConsultants[group.consultantKey] ??
                        (selectedConsultantFilter !== 'ALL' || consultantGroups.length <= 4);

                      const currencySummary = Object.entries(
                        Object.keys(group.reconciledTotalsByCurrency).length > 0
                          ? group.reconciledTotalsByCurrency
                          : group.totalsByCurrency
                      )
                        .map(([cur, amt]) => formatClaraMoney(amt, cur))
                        .join(' · ');

                      return (
                        <div
                          key={group.consultantKey}
                          className="bg-white rounded-xl border border-stone-200 overflow-hidden"
                        >
                          <div className="px-4 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 bg-stone-50/50">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedConsultants((prev) => ({
                                  ...prev,
                                  [group.consultantKey]: !isExpanded,
                                }))
                              }
                              className="flex items-center gap-3 text-left min-w-0 cursor-pointer"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-4 h-4 text-zinc-500 shrink-0" />
                              ) : (
                                <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" />
                              )}
                              <div className="w-8 h-8 rounded-full bg-violet-100 text-violet-800 flex items-center justify-center font-bold text-xs shrink-0">
                                {group.consultorName.slice(0, 2).toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-zinc-900 truncate">
                                  {group.consultorName}
                                </div>
                                <div className="text-[11px] text-zinc-500 flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-emerald-700">
                                    {group.reconciledCount}/{group.totalCount} conciliados
                                  </span>
                                  <span>·</span>
                                  <span>{group.withPdfCount} PDFs adjuntos</span>
                                  {group.pendingWmCount > 0 && (
                                    <>
                                      <span>·</span>
                                      <span className="text-amber-700 font-medium">
                                        {group.pendingWmCount} pendientes WM
                                      </span>
                                    </>
                                  )}
                                  {group.differencesCount > 0 && (
                                    <>
                                      <span>·</span>
                                      <span className="text-rose-700 font-medium">
                                        {group.differencesCount} con diferencia
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </button>

                            <div className="flex flex-wrap items-center gap-3 shrink-0">
                              <div className="text-right">
                                <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-400">
                                  Total Conciliado
                                </div>
                                <div className="text-sm font-bold font-mono text-zinc-900 tabular-nums">
                                  {currencySummary || 'Sin montos'}
                                </div>
                              </div>

                              <button
                                type="button"
                                onClick={() =>
                                  handleDownloadModelExcel(
                                    group.reconciledItems.length > 0 ? group.reconciledItems : group.items,
                                    group.consultorName.replace(/\s+/g, '_')
                                  )
                                }
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg cursor-pointer"
                                title="Descargar Excel Modelo solo para este consultor"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>Modelo (.xlsx)</span>
                              </button>

                              <button
                                type="button"
                                disabled={isDownloadingBundle}
                                onClick={() =>
                                  void handleDownloadReconciledBundle(
                                    group.reconciledItems.length > 0 ? group.reconciledItems : group.items,
                                    group.consultorName.replace(/\s+/g, '_')
                                  )
                                }
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-900 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg cursor-pointer disabled:opacity-45"
                                title="Descargar Excel Modelo + PDFs conciliados de este consultor en .zip"
                              >
                                <Archive className="w-3.5 h-3.5" />
                                <span>Excel + PDFs (.zip)</span>
                              </button>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="overflow-x-auto border-t border-stone-100">
                              <table className="w-full text-left border-collapse">
                                <thead>
                                  <tr className="border-b border-stone-200 bg-stone-50/70 text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                                    <th className="py-2.5 px-3.5">Fecha</th>
                                    <th className="py-2.5 px-3.5">Comercio / Sociedad</th>
                                    <th className="py-2.5 px-3.5">Factura WM</th>
                                    <th className="py-2.5 px-3.5">PDF Soporte</th>
                                    <th className="py-2.5 px-3.5 text-right">Monto Clara</th>
                                    <th className="py-2.5 px-3.5 text-right">Total Factura</th>
                                    <th className="py-2.5 px-3.5">Estado Conciliación</th>
                                    <th className="py-2.5 px-3.5 text-right">Acciones</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-stone-100 text-xs">
                                  {group.items.map((tx) => {
                                    const reconciled = isTransactionReconciled(tx);
                                    const cuadre = evaluateClaraInvoiceCuadre(
                                      tx,
                                      data.connectorConfig.toleranciaCruceMonto
                                    );
                                    const hasPdf = Boolean(tx.pdfAttachmentId || invoicePreviewUrls[tx.id]);
                                    return (
                                      <tr key={tx.id} className="hover:bg-stone-50/70">
                                        <td className="py-2.5 px-3.5 font-mono text-zinc-600 whitespace-nowrap tabular-nums">
                                          {tx.fecha}
                                        </td>
                                        <td className="py-2.5 px-3.5 max-w-[220px]">
                                          <div className="font-semibold text-zinc-900 truncate">
                                            {tx.comercio}
                                          </div>
                                          <div className="text-[11px] text-zinc-500 truncate">
                                            {tx.sociedad} · {tx.centroCosto || 'Sin CC'}
                                          </div>
                                        </td>
                                        <td className="py-2.5 px-3.5 whitespace-nowrap font-mono">
                                          <div className="font-semibold text-violet-900">
                                            {tx.facturaNumero || tx.wmRadicacionNumero || 'Sin factura'}
                                          </div>
                                          <div className="text-[11px] text-zinc-400">
                                            {tx.facturaNit || tx.nitComercio || '-'}
                                          </div>
                                        </td>
                                        <td className="py-2.5 px-3.5 whitespace-nowrap">
                                          {hasPdf ? (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void handleOpenPdfPreview({
                                                  attachmentId: tx.pdfAttachmentId,
                                                  sessionUrl: invoicePreviewUrls[tx.id],
                                                  title: `${tx.comercio} · ${tx.facturaNumero || tx.fecha}`,
                                                  fileName: tx.facturaArchivoNombre,
                                                  mimeType: tx.pdfMimeType,
                                                })
                                              }
                                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg cursor-pointer"
                                            >
                                              <Eye className="w-3 h-3" />
                                              <span>Ver PDF</span>
                                            </button>
                                          ) : (
                                            <span className="text-[11px] text-zinc-400">Sin PDF</span>
                                          )}
                                        </td>
                                        <td className="py-2.5 px-3.5 text-right font-mono font-semibold tabular-nums">
                                          {formatClaraMoney(tx.valor, tx.moneda)}
                                        </td>
                                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-zinc-700">
                                          {tx.facturaTotal
                                            ? formatClaraMoney(tx.facturaTotal, tx.facturaMoneda || tx.moneda)
                                            : '-'}
                                        </td>
                                        <td className="py-2.5 px-3.5 whitespace-nowrap">
                                          <span
                                            title={cuadre.note}
                                            className={`font-semibold ${
                                              reconciled && cuadre.status === 'cuadra_ok'
                                                ? 'text-emerald-700'
                                                : reconciled
                                                ? 'text-sky-700'
                                                : 'text-amber-700'
                                            }`}
                                          >
                                            {reconciled && cuadre.status === 'cuadra_ok'
                                              ? 'Conciliado OK'
                                              : tx.origenGasto === 'exterior'
                                              ? 'Exterior Exento'
                                              : reconciled
                                              ? 'WM Radicado'
                                              : 'Pendiente WM'}
                                          </span>
                                        </td>
                                        <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                                          <button
                                            type="button"
                                            onClick={() => setEditingTxId(tx.id)}
                                            className="px-2.5 py-1 text-xs font-semibold text-violet-700 hover:bg-violet-50 rounded-lg cursor-pointer"
                                          >
                                            Detalle
                                          </button>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 1: EXTRACCIÓN DATOS CLARA & LECTURA IA                       */}
          {/* ================================================================ */}
          {activeTab === 'bandeja' && (
            <div className="space-y-5">
              {/* Single-surface summary strip */}
              <div className="bg-white rounded-xl border border-slate-200 grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-100">
                <button
                  type="button"
                  onClick={() => setStatusFilter('ALL')}
                  className={`p-4 text-left transition-colors cursor-pointer ${
                    statusFilter === 'ALL' ? 'bg-slate-50/70' : 'hover:bg-slate-50/40'
                  }`}
                >
                  <div className="text-xs font-medium text-slate-500">Movimientos Clara</div>
                  <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                    {metrics.total}
                  </div>
                </button>
                <div className="p-4">
                  <div className="text-xs font-medium text-zinc-500">Con Factura IA Leída</div>
                  <div className="mt-1 text-2xl font-bold text-violet-700 tabular-nums">
                    {metrics.withInvoice}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setStatusFilter('CUADRA')}
                  className={`p-4 text-left transition-colors cursor-pointer ${
                    statusFilter === 'CUADRA' ? 'bg-emerald-50/60' : 'hover:bg-stone-50/60'
                  }`}
                >
                  <div className="text-xs font-medium text-zinc-500">Cuadre OK (Clara = Factura)</div>
                  <div className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
                    {metrics.cuadreOk}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('ALERTA')}
                  className={`p-4 text-left transition-colors cursor-pointer ${
                    statusFilter === 'ALERTA' ? 'bg-amber-50/60' : 'hover:bg-stone-50/60'
                  }`}
                >
                  <div className="text-xs font-medium text-zinc-500">Diferencias / Inconsistencias</div>
                  <div className="mt-1 text-2xl font-bold text-amber-700 tabular-nums">
                    {metrics.alerts}
                  </div>
                </button>
              </div>

              {/* Action & AI Batch Extraction Panel */}
              <div className="bg-white rounded-xl border border-stone-200 p-4 lg:p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-zinc-900 flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-violet-700" />
                      <span>Motor de Extracción Clara y Lectura Inteligente de Facturas</span>
                    </h3>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Importa Clara (Excel/CSV o RPA) y sube facturas para lectura y cuadre automático.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!permissions.canOperate}
                      onClick={() => claraFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl transition-colors cursor-pointer disabled:opacity-45"
                    >
                      <Upload className="w-3.5 h-3.5 text-violet-700" />
                      <span>Importar Excel Clara</span>
                    </button>

                    <button
                      type="button"
                      disabled={!permissions.canOperate}
                      onClick={() => pythonJsonInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl transition-colors cursor-pointer disabled:opacity-45"
                      title="Importar JSON generado por clara_wm_standalone.py"
                    >
                      <FileJson className="w-3.5 h-3.5 text-amber-600" />
                      <span>Importar JSON Python</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowPythonKitModal(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-violet-900 bg-violet-50 hover:bg-violet-100 border border-violet-200 rounded-xl transition-colors cursor-pointer"
                    >
                      <Code2 className="w-3.5 h-3.5 text-violet-700" />
                      <span>Programar / Kit Python</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setN8nModalTab('ingesta');
                        setShowN8nModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl transition-colors cursor-pointer"
                      title="Configurar e ingresar información descargada por Agente n8n + Prompt oficial"
                    >
                      <Workflow className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Agente n8n</span>
                      {n8nQueueBatches.length > 0 && (
                        <span className="px-1.5 py-0.5 text-[10px] font-bold bg-emerald-600 text-white rounded-md tabular-nums">
                          {n8nQueueBatches.length}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={!permissions.canOperate || agentBusyAction === 'clara_extract'}
                      onClick={() => {
                        if (!agentHealth?.ok) {
                          setActiveTab('conectores');
                          setBannerFeedback({
                            type: 'info',
                            text: 'Inicia clara_wm_agent.py (o agent.mjs) y conéctalo en "Conectores RPA" para leer Clara en vivo.',
                          });
                          return;
                        }
                        void handleAgentExtractClaraRows();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl transition-colors cursor-pointer disabled:opacity-45"
                    >
                      <Cpu className="w-3.5 h-3.5 text-violet-700" />
                      <span>Leer Clara vía Agente</span>
                    </button>

                    <button
                      type="button"
                      disabled={!permissions.canOperate}
                      onClick={() => setShowAddTxModal(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-xl transition-colors cursor-pointer disabled:opacity-45"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Nuevo Gasto</span>
                    </button>
                  </div>
                </div>

                {/* Multi-file Invoice AI Dropzone Strip */}
                <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50/70 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-violet-100 text-violet-700 flex items-center justify-center shrink-0">
                      {isScanningInvoices ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FileScan className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-zinc-800">
                        {scanProgress
                          ? `Analizando con Gemini IA (${scanProgress.current}/${scanProgress.total}): ${scanProgress.file}`
                          : 'Lector Masivo de Facturas IA (JPG, PNG, WebP o PDF)'}
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        {batchTargetTxId === 'AUTO'
                          ? 'Auto-empareja cada factura contra movimientos Clara existentes (por monto, NIT o nombre) o crea una fila nueva.'
                          : 'Adjuntará la factura escaneada directamente al movimiento seleccionado.'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <select
                      aria-label="Destino de factura IA"
                      value={batchTargetTxId}
                      onChange={(e) => setBatchTargetTxId(e.target.value)}
                      className="max-w-[220px] px-2.5 py-1.5 text-xs bg-white border border-stone-200 rounded-lg text-zinc-700"
                    >
                      <option value="AUTO">Auto-emparejar movimientos</option>
                      {scopedTransactions.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.claraTxId || t.id} · {t.comercio.slice(0, 22)}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={!permissions.canOperate || isScanningInvoices}
                      onClick={() => batchInvoicesInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-xl transition-colors cursor-pointer disabled:opacity-45"
                    >
                      {isScanningInvoices ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>Cargar Facturas (Lote IA)</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Main Movements + Extracted Invoice Table */}
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-3.5">Fecha</th>
                        <th className="py-3 px-3.5">Comercio / Titular</th>
                        <th className="py-3 px-3.5">Sociedad / CC</th>
                        <th className="py-3 px-3.5 text-right">Monto Clara</th>
                        <th className="py-3 px-3.5">Factura IA Extraída</th>
                        <th className="py-3 px-3.5">Cuadre</th>
                        <th className="py-3 px-3.5">Work Manager</th>
                        <th className="py-3 px-3.5 text-right">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredBandejaTxs.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-10 text-center text-slate-500">
                            No hay movimientos en el filtro actual. Importa un Excel de Clara o carga facturas IA.
                          </td>
                        </tr>
                      ) : (
                        filteredBandejaTxs.map((tx) => {
                          const cuadre = evaluateClaraInvoiceCuadre(
                            tx,
                            data.connectorConfig.toleranciaCruceMonto
                          );
                          const wmStatus = getEffectiveWmStatus(tx);
                          return (
                            <tr key={tx.id} className="hover:bg-slate-50/70 transition-colors">
                              <td className="py-3 px-3.5 whitespace-nowrap font-mono text-slate-700 tabular-nums">
                                <div>{tx.fecha}</div>
                                <div className="text-[11px] text-slate-400">{tx.claraTxId || tx.id}</div>
                              </td>
                              <td className="py-3 px-3.5 max-w-[230px]">
                                <div className="font-semibold text-slate-900 truncate" title={tx.comercio}>
                                  {tx.comercio}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {tx.tarjetahabiente} · {tx.nitComercio || tx.facturaNit || 'Sin NIT'}
                                </div>
                                <div className="text-[11px] text-slate-400 truncate" title={tx.observacion}>
                                  {tx.observacion}
                                </div>
                              </td>
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                <div className="font-semibold text-slate-800">{tx.sociedad}</div>
                                <div className="text-[11px] text-slate-500 truncate max-w-[140px]">
                                  {tx.centroCosto || 'Sin CC'}
                                </div>
                              </td>
                              <td className="py-3 px-3.5 text-right whitespace-nowrap font-mono font-semibold text-slate-900 tabular-nums">
                                {formatClaraMoney(tx.valor, tx.moneda)}
                              </td>
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                {tx.facturaNumero ? (
                                  <div>
                                    <div className="font-semibold text-violet-900 font-mono">
                                      {tx.facturaNumero}
                                    </div>
                                    <div className="text-[11px] text-slate-500 tabular-nums">
                                      Sub {formatClaraMoney(tx.facturaSubtotal || 0, tx.facturaMoneda || tx.moneda)} · Imp{' '}
                                      {formatClaraMoney(tx.facturaImpuesto || 0, tx.facturaMoneda || tx.moneda)}
                                    </div>
                                    {(tx.pdfAttachmentId || invoicePreviewUrls[tx.id]) && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleOpenPdfPreview({
                                            attachmentId: tx.pdfAttachmentId,
                                            sessionUrl: invoicePreviewUrls[tx.id],
                                            title: `${tx.comercio} · ${tx.facturaNumero}`,
                                            fileName: tx.facturaArchivoNombre,
                                            mimeType: tx.pdfMimeType,
                                          })
                                        }
                                        className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:underline cursor-pointer"
                                      >
                                        <Eye className="w-3 h-3" />
                                        <span>Ver PDF soporte</span>
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-slate-400">Sin factura escaneada</span>
                                )}
                              </td>
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                <span
                                  title={cuadre.note}
                                  className={`font-semibold ${
                                    cuadre.status === 'cuadra_ok'
                                      ? 'text-emerald-700'
                                      : cuadre.status === 'sin_soporte'
                                      ? 'text-slate-400'
                                      : 'text-amber-700'
                                  }`}
                                >
                                  {cuadre.status === 'cuadra_ok'
                                    ? 'Cuadra OK'
                                    : cuadre.status === 'sin_soporte'
                                    ? 'Sin soporte'
                                    : cuadre.status === 'error_aritmetico'
                                    ? 'Error aritm.'
                                    : 'Diferencia'}
                                </span>
                              </td>
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                <span
                                  className={`font-semibold ${
                                    wmStatus === 'radicada'
                                      ? 'text-emerald-700'
                                      : wmStatus === 'exenta_exterior'
                                      ? 'text-sky-700'
                                      : wmStatus === 'inconsistencia'
                                      ? 'text-rose-700'
                                      : wmStatus === 'no_radicada'
                                      ? 'text-amber-700'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {wmStatus === 'radicada'
                                    ? 'Radicada'
                                    : wmStatus === 'exenta_exterior'
                                    ? 'Exenta ext.'
                                    : wmStatus === 'inconsistencia'
                                    ? 'Inconsistencia'
                                    : wmStatus === 'no_radicada'
                                    ? 'No radicada'
                                    : 'Pendiente'}
                                </span>
                              </td>
                              <td className="py-3 px-3.5 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => setEditingTxId(tx.id)}
                                  className="px-2.5 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-50 rounded-lg cursor-pointer"
                                >
                                  Revisar / Factura
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 2: VALIDACIÓN DE RADICACIÓN EN WORK MANAGER (:8037)          */}
          {/* ================================================================ */}
          {activeTab === 'workmanager' && (
            <div className="space-y-5">
              <div className="bg-white rounded-xl border border-slate-200 grid grid-cols-2 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-100">
                {(
                  [
                    { key: 'radicada', label: 'Radicadas', val: metrics.wmCounts.radicada, color: 'text-emerald-700' },
                    { key: 'no_radicada', label: 'No Radicadas', val: metrics.wmCounts.no_radicada, color: 'text-amber-700' },
                    { key: 'inconsistencia', label: 'Inconsistencias', val: metrics.wmCounts.inconsistencia, color: 'text-rose-700' },
                    { key: 'pendiente', label: 'Pendientes', val: metrics.wmCounts.pendiente, color: 'text-slate-700' },
                    { key: 'exenta_exterior', label: 'Exentas Exterior', val: metrics.wmCounts.exenta_exterior, color: 'text-sky-700' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setWmFilter((cur) => (cur === item.key ? 'ALL' : item.key))}
                    className={`p-4 text-left transition-colors cursor-pointer ${
                      wmFilter === item.key ? 'bg-slate-50' : 'hover:bg-slate-50/50'
                    }`}
                  >
                    <div className="text-xs font-medium text-slate-500">{item.label}</div>
                    <div className={`mt-1 text-2xl font-bold tabular-nums ${item.color}`}>
                      {item.val}
                    </div>
                  </button>
                ))}
              </div>

              <div className="bg-white rounded-xl border border-slate-200 p-4 lg:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Motor de Validación en Work Manager ({data.connectorConfig.workManagerUrl || 'pan.iluma.bio:8037'})
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cruza factura, CUFE, NIT y monto contra Work Manager (:8037).
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleReconcileAll}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-violet-700" />
                    <span>Cruzar vs Base WM</span>
                  </button>

                  <button
                    type="button"
                    disabled={!permissions.canOperate}
                    onClick={() => wmFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-45"
                  >
                    <Upload className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Importar Excel WM</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadWmPendingPython}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
                    title="Descarga wm_pendientes_python.json para procesarlo con tu script Python"
                  >
                    <Download className="w-3.5 h-3.5 text-amber-600" />
                    <span>Exportar JSON Python</span>
                  </button>

                  <button
                    type="button"
                    disabled={!permissions.canOperate}
                    onClick={() => pythonJsonInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer disabled:opacity-45"
                    title="Cargar wm_resultados_python.json devuelto por Python"
                  >
                    <Upload className="w-3.5 h-3.5 text-amber-600" />
                    <span>Importar Resultados Python</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setN8nModalTab('ingesta');
                      setShowN8nModal(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl cursor-pointer"
                    title="Ingresar resultados o copiar prompt del Agente n8n para Work Manager (:8037)"
                  >
                    <Workflow className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Agente n8n / Prompt</span>
                    {n8nQueueBatches.length > 0 && (
                      <span className="px-1.5 py-0.5 text-[10px] font-bold bg-emerald-600 text-white rounded-md tabular-nums">
                        {n8nQueueBatches.length}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={!permissions.canOperate || agentBusyAction === 'wm_check'}
                    onClick={() => {
                      if (!agentHealth?.ok) {
                        setActiveTab('conectores');
                        setBannerFeedback({
                          type: 'info',
                          text: 'Para consultar el puerto :8037 en vivo desde tu equipo/VPN, inicia clara_wm_agent.py y conéctalo en Conectores RPA.',
                        });
                        return;
                      }
                      void handleAgentCheckWorkManager();
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-xl cursor-pointer disabled:opacity-45"
                  >
                    {agentBusyAction === 'wm_check' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5" />
                    )}
                    <span>Consultar WM (:8037) vía Agente</span>
                  </button>
                </div>
              </div>

              {/* Dedicated Standalone Work Manager Extracted Invoices + PDFs */}
              <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
                <div className="px-4 py-3.5 border-b border-stone-100 flex flex-wrap items-center justify-between gap-2 bg-stone-50/60">
                  <div>
                    <h3 className="text-sm font-bold text-zinc-900">
                      Facturas y PDFs Extraídos de Work Manager ({scopedWmInvoices.length})
                    </h3>
                    <p className="text-[11px] text-zinc-500 mt-0.5">
                      Paso 1 del flujo n8n: las facturas y sus PDFs llegan aquí primero y se concilian automáticamente cuando llega Clara.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={n8nLoadingQueue}
                    onClick={() => void loadN8nQueue(false)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${n8nLoadingQueue ? 'animate-spin' : ''}`} />
                    <span>Sincronizar Cola n8n ({n8nQueueBatches.length})</span>
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                        <th className="py-2.5 px-3.5">Emisión / Sociedad</th>
                        <th className="py-2.5 px-3.5">N° Factura / CUFE</th>
                        <th className="py-2.5 px-3.5">Emisor / NIT</th>
                        <th className="py-2.5 px-3.5 text-right">Subtotal / IVA / Total</th>
                        <th className="py-2.5 px-3.5">PDF Extraído</th>
                        <th className="py-2.5 px-3.5">Cruce Clara</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 text-xs">
                      {scopedWmInvoices.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-zinc-400">
                            No hay facturas extraídas de Work Manager aún. Envíalas desde n8n o importa un Excel de Work Manager.
                          </td>
                        </tr>
                      ) : (
                        scopedWmInvoices.map((inv) => (
                          <tr key={inv.id} className="hover:bg-stone-50/70">
                            <td className="py-2.5 px-3.5 whitespace-nowrap">
                              <div className="font-mono text-zinc-700">{inv.fechaEmision}</div>
                              <div className="text-[11px] text-zinc-500">{inv.sociedadReceptora}</div>
                            </td>
                            <td className="py-2.5 px-3.5 max-w-[200px]">
                              <div className="font-mono font-bold text-violet-900">{inv.numeroFactura}</div>
                              {inv.cufe && (
                                <div className="text-[10px] font-mono text-zinc-400 truncate" title={inv.cufe}>
                                  {inv.cufe}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3.5 max-w-[220px]">
                              <div className="font-semibold text-zinc-900 truncate">{inv.razonSocialEmisor}</div>
                              <div className="text-[11px] font-mono text-zinc-500">
                                NIT {inv.nitEmisor || '-'} · {inv.estadoDian}
                              </div>
                            </td>
                            <td className="py-2.5 px-3.5 text-right whitespace-nowrap font-mono tabular-nums">
                              <div className="font-bold text-zinc-900">
                                {formatClaraMoney(inv.total, inv.moneda)}
                              </div>
                              <div className="text-[10px] text-zinc-500">
                                Sub {formatClaraMoney(inv.subtotal, inv.moneda)} · IVA{' '}
                                {formatClaraMoney(inv.impuesto, inv.moneda)}
                              </div>
                            </td>
                            <td className="py-2.5 px-3.5 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                {inv.pdfAttachmentId ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleOpenPdfPreview({
                                        attachmentId: inv.pdfAttachmentId,
                                        title: `Factura WM ${inv.numeroFactura} · ${inv.razonSocialEmisor}`,
                                        fileName: inv.pdfFileName,
                                        mimeType: inv.pdfMimeType,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg cursor-pointer"
                                  >
                                    <Eye className="w-3 h-3" />
                                    <span>Ver PDF</span>
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-zinc-400">Sin PDF</span>
                                )}
                                {permissions.canOperate && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setWmPdfAttachTargetId(inv.id);
                                      wmPdfInputRef.current?.click();
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-zinc-700 bg-white hover:bg-stone-100 border border-stone-200 rounded-lg cursor-pointer"
                                    title={inv.pdfAttachmentId ? 'Reemplazar PDF' : 'Adjuntar PDF manualmente'}
                                  >
                                    <Paperclip className="w-3 h-3" />
                                    <span>{inv.pdfAttachmentId ? 'Cambiar' : 'Adjuntar'}</span>
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3.5 whitespace-nowrap">
                              {inv.vinculadaClaraTxId ? (
                                <span className="font-semibold text-emerald-700">
                                  Conciliada con Clara
                                </span>
                              ) : (
                                <span className="font-medium text-amber-700">
                                  En espera de Clara
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-3.5">Movimiento Clara</th>
                        <th className="py-3 px-3.5">Factura / NIT / CUFE</th>
                        <th className="py-3 px-3.5 text-right">Valor</th>
                        <th className="py-3 px-3.5">Estado Radicación WM</th>
                        <th className="py-3 px-3.5">Detalle / Evidencia</th>
                        <th className="py-3 px-3.5 text-right">Validación</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredWmTxs.map((tx) => {
                        const wmStatus = getEffectiveWmStatus(tx);
                        return (
                          <tr key={tx.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-3.5">
                              <div className="font-semibold text-slate-900">{tx.comercio}</div>
                              <div className="text-[11px] text-slate-500 font-mono">
                                {tx.fecha} · {tx.claraTxId || tx.id}
                              </div>
                            </td>
                            <td className="py-3 px-3.5">
                              <div className="font-mono font-semibold text-violet-900">
                                {tx.facturaNumero || tx.wmRadicacionNumero || tx.workManagerNumeroFactura || 'Sin N° factura'}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate max-w-[200px]">
                                NIT: {tx.facturaNit || tx.nitComercio || '-'}
                              </div>
                            </td>
                            <td className="py-3 px-3.5 text-right font-mono font-semibold tabular-nums">
                              {formatClaraMoney(tx.valor, tx.moneda)}
                            </td>
                            <td className="py-3 px-3.5">
                              <select
                                aria-label={`Estado Work Manager ${tx.comercio}`}
                                disabled={!permissions.canOperate || tx.origenGasto === 'exterior'}
                                value={wmStatus}
                                onChange={(e) => {
                                  const nextWm = e.target.value as ClaraWorkManagerRadicacionStatus;
                                  appendLogAndReconcile((prev) => ({
                                    next: {
                                      ...prev,
                                      transactions: prev.transactions.map((item) =>
                                        item.id === tx.id
                                          ? {
                                              ...item,
                                              wmRadicacionStatus: nextWm,
                                              workManagerStatus:
                                                nextWm === 'radicada'
                                                  ? 'validada'
                                                  : nextWm === 'inconsistencia'
                                                  ? 'diferencia_valor'
                                                  : nextWm === 'exenta_exterior'
                                                  ? 'exenta_exterior'
                                                  : 'pendiente_factura',
                                              wmMensajeValidacion:
                                                nextWm === 'radicada'
                                                  ? 'Radicación confirmada manualmente.'
                                                  : item.wmMensajeValidacion,
                                            }
                                          : item
                                      ),
                                    },
                                  }));
                                }}
                                className="px-2.5 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg bg-white text-slate-800"
                              >
                                <option value="radicada">Radicada</option>
                                <option value="no_radicada">No radicada</option>
                                <option value="inconsistencia">Inconsistencia</option>
                                <option value="pendiente">Pendiente</option>
                                <option value="exenta_exterior">Exenta exterior</option>
                              </select>
                            </td>
                            <td className="py-3 px-3.5 text-slate-600 max-w-[260px]">
                              <div className="truncate" title={tx.wmMensajeValidacion}>
                                {tx.wmMensajeValidacion || 'Sin verificación ejecutada aún.'}
                              </div>
                              {tx.wmRadicacionFecha && (
                                <div className="text-[11px] text-slate-400 font-mono">
                                  Fecha WM: {tx.wmRadicacionFecha}
                                </div>
                              )}
                            </td>
                              <td className="py-3 px-3.5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setEditingTxId(tx.id)}
                                className="px-2.5 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-50 rounded-lg cursor-pointer"
                              >
                                Editar / Soporte
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 3: CENTRO DE DESPACHO PARA BOT SAP                           */}
          {/* ================================================================ */}
          {activeTab === 'contabilizacion' && (
            <div className="space-y-5">
              <div className="bg-white rounded-xl border border-stone-200 grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-stone-100">
                <div className="p-4">
                  <div className="text-xs font-medium text-zinc-500">Listos para Bot SAP</div>
                  <div className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">
                    {metrics.sapReady}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs font-medium text-zinc-500">Contabilizados en SAP</div>
                  <div className="mt-1 text-2xl font-bold text-violet-700 tabular-nums">
                    {metrics.sapPosted}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs font-medium text-slate-500">Pendientes WM / Tercero</div>
                  <div className="mt-1 text-2xl font-bold text-amber-700 tabular-nums">
                    {Math.max(0, metrics.total - metrics.sapReady - metrics.sapPosted)}
                  </div>
                </div>
                <div className="p-4">
                  <div className="text-xs font-medium text-slate-500">Sociedad / Clase SAP Base</div>
                  <div className="mt-1 text-lg font-bold text-slate-900 font-mono">
                    {data.connectorConfig.sapSociedadDefault || '1000'} ·{' '}
                    {data.connectorConfig.sapClaseDocDefault || 'KR'}
                  </div>
                </div>
              </div>

              {/* Dispatch Control Card */}
              <div className="bg-white rounded-xl border border-slate-200 p-4 lg:p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Despacho Estructurado hacia Bot SAP Independiente o Contabilización Asistida
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Incluye solo gastos con factura radicada, tercero homologado y CC/cuenta SAP asignados.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleDownloadSapJson}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-xl cursor-pointer"
                    >
                      <FileJson className="w-3.5 h-3.5" />
                      <span>Descargar Paquete Bot SAP (JSON)</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleDownloadSapExcel}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Excel FB60</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleDownloadSapTxt}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5 text-zinc-600" />
                      <span>Plano TXT</span>
                    </button>

                    <button
                      type="button"
                      disabled={!permissions.canOperate || agentBusyAction === 'sap_dispatch'}
                      onClick={() => {
                        if (!agentHealth?.ok) {
                          setActiveTab('conectores');
                          setBannerFeedback({
                            type: 'info',
                            text: 'Para enviar directo a la carpeta de cola local del Bot SAP, conecta el Agente Puente Local.',
                          });
                          return;
                        }
                        void handleDispatchSapToLocalAgent();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-violet-900 bg-violet-50 hover:bg-violet-100 border border-violet-200 rounded-xl cursor-pointer disabled:opacity-45"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Enviar a Agente Local</span>
                    </button>

                    <button
                      type="button"
                      disabled={!permissions.canOperate}
                      onClick={() => sapResultsInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl cursor-pointer disabled:opacity-45"
                    >
                      <Upload className="w-3.5 h-3.5 text-violet-700" />
                      <span>Importar sap_results.json</span>
                    </button>
                  </div>
                </div>

                {/* SAP Bot Download Templates Strip */}
                <div className="pt-3 border-t border-stone-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-zinc-600">
                    Plantillas ejecutables para tu bot independiente SAP:
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => downloadAgentTemplateFile('sap_python_bot')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-zinc-700 bg-stone-50 hover:bg-stone-100 border border-stone-200 rounded-lg cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-violet-700" />
                      <span>sap_posting_bot.py (SAP GUI FB60)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadAgentTemplateFile('sap_odata_bot')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-zinc-700 bg-stone-50 hover:bg-stone-100 border border-stone-200 rounded-lg cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-violet-700" />
                      <span>sap_odata_poster.mjs (OData REST)</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* SAP Dispatch Queue Table */}
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-3.5">Factura / Comercio</th>
                        <th className="py-3 px-3.5">Acreedor SAP</th>
                        <th className="py-3 px-3.5">Cuenta Mayor</th>
                        <th className="py-3 px-3.5">CC SAP</th>
                        <th className="py-3 px-3.5">Ind. Imp.</th>
                        <th className="py-3 px-3.5 text-right">Total</th>
                        <th className="py-3 px-3.5">Estado / Bloqueos</th>
                        <th className="py-3 px-3.5">N° Doc SAP (BELNR)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {scopedTransactions.map((tx) => {
                        const readiness = evaluateTransactionReadiness(tx, data.vendors);
                        const wmStatus = getEffectiveWmStatus(tx);
                        const vendor = findMatchingVendor(tx, data.vendors);
                        const canDispatch =
                          (wmStatus === 'radicada' || wmStatus === 'exenta_exterior') && readiness.ready;
                        return (
                          <tr key={tx.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-3.5">
                              <div className="font-semibold text-slate-900">
                                {tx.facturaNumero || tx.workManagerNumeroFactura || tx.comercio}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate max-w-[200px]">
                                {tx.comercio} · {tx.fecha}
                              </div>
                            </td>
                            <td className="py-3 px-3.5 font-mono text-slate-700">
                              {vendor?.codigoTerceroSap || 'SIN CODIGO'}
                            </td>
                            <td className="py-3 px-3.5">
                              <input
                                type="text"
                                disabled={!permissions.canOperate}
                                value={tx.cuentaContable || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  onUpdateData(
                                    (prev) => ({
                                      ...prev,
                                      transactions: prev.transactions.map((item) =>
                                        item.id === tx.id ? { ...item, cuentaContable: val } : item
                                      ),
                                    }),
                                    true
                                  );
                                }}
                                placeholder="Cuenta mayor"
                                className="w-28 px-2 py-1 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                              />
                            </td>
                            <td className="py-3 px-3.5">
                              <input
                                type="text"
                                disabled={!permissions.canOperate}
                                value={tx.sapCentroCosto || tx.centroCosto || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  onUpdateData(
                                    (prev) => ({
                                      ...prev,
                                      transactions: prev.transactions.map((item) =>
                                        item.id === tx.id ? { ...item, sapCentroCosto: val } : item
                                      ),
                                    }),
                                    true
                                  );
                                }}
                                className="w-28 px-2 py-1 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                              />
                            </td>
                            <td className="py-3 px-3.5">
                              <input
                                type="text"
                                disabled={!permissions.canOperate}
                                value={tx.indicadorImpuesto || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  onUpdateData(
                                    (prev) => ({
                                      ...prev,
                                      transactions: prev.transactions.map((item) =>
                                        item.id === tx.id ? { ...item, indicadorImpuesto: val } : item
                                      ),
                                    }),
                                    true
                                  );
                                }}
                                placeholder="V19"
                                className="w-20 px-2 py-1 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                              />
                            </td>
                            <td className="py-3 px-3.5 text-right font-mono font-semibold tabular-nums">
                              {formatClaraMoney(tx.facturaTotal || tx.valor, tx.moneda)}
                            </td>
                            <td className="py-3 px-3.5 max-w-[210px]">
                              {tx.sapDespachoEstado === 'contabilizado' ? (
                                <span className="font-semibold text-emerald-700">Contabilizado SAP</span>
                              ) : canDispatch ? (
                                <span className="font-semibold text-violet-800">
                                  {tx.sapDespachoEstado === 'enviado_agente'
                                    ? 'En cola local Bot'
                                    : tx.sapDespachoEstado === 'en_paquete'
                                    ? 'En paquete JSON'
                                    : 'Listo para Bot SAP'}
                                </span>
                              ) : (
                                <span className="text-amber-700 truncate block" title={readiness.blockers.join(' · ')}>
                                  {readiness.blockers[0] || 'Pendiente WM'}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-3.5">
                              <input
                                type="text"
                                disabled={!permissions.canOperate}
                                value={tx.sapDocContable || ''}
                                onChange={(e) => {
                                  const belnr = e.target.value;
                                  onUpdateData(
                                    (prev) => ({
                                      ...prev,
                                      transactions: prev.transactions.map((item) =>
                                        item.id === tx.id
                                          ? {
                                              ...item,
                                              sapDocContable: belnr,
                                              sapDespachoEstado: belnr.trim()
                                                ? 'contabilizado'
                                                : item.sapDespachoEstado,
                                              estadoContable: belnr.trim()
                                                ? 'contabilizado'
                                                : item.estadoContable,
                                            }
                                          : item
                                      ),
                                    }),
                                    true
                                  );
                                }}
                                placeholder="Ej. 190004512"
                                className="w-28 px-2 py-1 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 4: TERCEROS Y REGLAS DE CENTROS DE COSTO                      */}
          {/* ================================================================ */}
          {activeTab === 'terceros' && (
            <div className="space-y-6">
              {missingVendors.length > 0 && (
                <div className="bg-white rounded-xl border border-amber-200 p-4 lg:p-5 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        <span>Terceros Detectados Pendientes de Creación / Homologación ({missingVendors.length})</span>
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Detectados sin código de acreedor SAP.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const log = exportPendingVendorsExcel(data.vendors, 'SAP', actorName);
                        appendLogAndReconcile((prev) => ({ next: prev, log }));
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer shrink-0"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Exportar Plantilla Terceros SAP</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {missingVendors.map((c) => (
                      <div
                        key={c.key}
                        className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 truncate">{c.comercio}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            NIT: {c.nitSugerido || 'Por completar'} · {c.transactionIds.length} mov. ·{' '}
                            {formatClaraMoney(c.totalValor, c.moneda)}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!permissions.canOperate}
                          onClick={() => handleQuickCreateVendor(c)}
                          className="px-3 py-1.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg shrink-0 cursor-pointer disabled:opacity-45"
                        >
                          Registrar
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Vendors Catalog */}
              <div className="bg-white rounded-xl border border-stone-200 overflow-hidden">
                <div className="px-4 py-3.5 border-b border-stone-100 flex items-center justify-between">
                  <h3 className="text-sm font-bold text-zinc-900 flex items-center gap-2">
                    <Users className="w-4 h-4 text-violet-700" />
                    <span>Catálogo de Proveedores / Terceros SAP</span>
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">{data.vendors.length} registrados</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 px-3.5">Razón Social</th>
                        <th className="py-2.5 px-3.5">NIT / Tax ID</th>
                        <th className="py-2.5 px-3.5">Código Acreedor SAP</th>
                        <th className="py-2.5 px-3.5">Cuenta Gasto Default</th>
                        <th className="py-2.5 px-3.5">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {data.vendors.map((v) => (
                        <tr key={v.id} className="hover:bg-slate-50/60">
                          <td className="py-2.5 px-3.5">
                            <div className="font-semibold text-slate-900">{v.razonSocial}</div>
                            <div className="text-[11px] text-slate-400">
                              Alias: {v.aliasComerciosClara.join(', ') || '-'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3.5 font-mono text-slate-700">{v.nitTaxId}</td>
                          <td className="py-2.5 px-3.5">
                            <input
                              type="text"
                              disabled={!permissions.canOperate}
                              value={v.codigoTerceroSap || ''}
                              onChange={(e) => {
                                const code = e.target.value;
                                appendLogAndReconcile((prev) => ({
                                  next: {
                                    ...prev,
                                    vendors: prev.vendors.map((item) =>
                                      item.id === v.id
                                        ? {
                                            ...item,
                                            codigoTerceroSap: code,
                                            estadoCreacion: code.trim()
                                              ? item.partnerIdOdoo
                                                ? 'sincronizado_ambos'
                                                : 'creado_sap'
                                              : 'pendiente_crear',
                                          }
                                        : item
                                    ),
                                  },
                                }));
                              }}
                              placeholder="Ej. 20001458"
                              className="w-32 px-2 py-1 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                            />
                          </td>
                          <td className="py-2.5 px-3.5">
                            <input
                              type="text"
                              disabled={!permissions.canOperate}
                              value={v.cuentaGastoDefault || ''}
                              onChange={(e) => {
                                const acc = e.target.value;
                                onUpdateData(
                                  (prev) => ({
                                    ...prev,
                                    vendors: prev.vendors.map((item) =>
                                      item.id === v.id ? { ...item, cuentaGastoDefault: acc } : item
                                    ),
                                  }),
                                  true
                                );
                              }}
                              placeholder="5195..."
                              className="w-32 px-2 py-1 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                            />
                          </td>
                          <td className="py-2.5 px-3.5">
                            <span
                              className={`font-semibold ${
                                v.codigoTerceroSap ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                            >
                              {v.codigoTerceroSap ? 'Homologado SAP' : 'Pendiente código'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Cost Center Rules */}
              <div className="bg-white rounded-xl border border-slate-200 p-4 lg:p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Reglas de Homologación: Centro de Costo Clara → Centro de Costo & Cuenta SAP
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Asigna sociedad, centro de costo y cuenta SAP al importar movimientos.
                  </p>
                </div>

                {permissions.canOperate && (
                  <form onSubmit={handleAddCostCenterRule} className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                    <select
                      value={newRuleForm.sociedad}
                      onChange={(e) => setNewRuleForm((r) => ({ ...r, sociedad: e.target.value }))}
                      className="px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      {(moduleCompanies.length > 0 ? moduleCompanies : [{ id: '1', nombre: 'PREMEX' }]).map((c) => (
                        <option key={c.id} value={c.nombre}>
                          {c.nombre}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={newRuleForm.centroCostoClara}
                      onChange={(e) => setNewRuleForm((r) => ({ ...r, centroCostoClara: e.target.value }))}
                      placeholder="CC en Clara (ej. CC-COM-01 Ventas)"
                      className="px-2.5 py-2 text-xs border border-slate-200 rounded-lg"
                    />
                    <input
                      type="text"
                      value={newRuleForm.codigoCentroCostoErp}
                      onChange={(e) => setNewRuleForm((r) => ({ ...r, codigoCentroCostoErp: e.target.value }))}
                      placeholder="CC SAP (ej. 1000-COM01)"
                      className="px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                    <input
                      type="text"
                      value={newRuleForm.cuentaContableDefault}
                      onChange={(e) => setNewRuleForm((r) => ({ ...r, cuentaContableDefault: e.target.value }))}
                      placeholder="Cuenta Mayor Default"
                      className="px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                    <button
                      type="submit"
                      className="px-3 py-2 text-xs font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-lg cursor-pointer"
                    >
                      Agregar Regla
                    </button>
                  </form>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-stone-200 text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                        <th className="py-2 px-3">Sociedad</th>
                        <th className="py-2 px-3">Centro de Costo Clara</th>
                        <th className="py-2 px-3">Código CC SAP</th>
                        <th className="py-2 px-3">Sociedad SAP</th>
                        <th className="py-2 px-3">Cuenta Mayor Default</th>
                        <th className="py-2 px-3 text-right">Eliminar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 text-xs">
                      {data.costCenterRules.map((rule) => (
                        <tr key={rule.id}>
                          <td className="py-2 px-3 font-semibold">{rule.sociedad}</td>
                          <td className="py-2 px-3">{rule.centroCostoClara}</td>
                          <td className="py-2 px-3 font-mono font-semibold text-violet-800">
                            {rule.codigoCentroCostoErp}
                          </td>
                          <td className="py-2 px-3 font-mono">{rule.sociedadSap || '1000'}</td>
                          <td className="py-2 px-3 font-mono">{rule.cuentaContableDefault || '-'}</td>
                          <td className="py-2 px-3 text-right">
                            {permissions.canOperate && (
                              <button
                                type="button"
                                onClick={() =>
                                  appendLogAndReconcile((prev) => ({
                                    next: {
                                      ...prev,
                                      costCenterRules: prev.costCenterRules.filter((r) => r.id !== rule.id),
                                    },
                                  }))
                                }
                                className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ================================================================ */}
          {/* TAB 5: CONECTORES RPA, PORTALES (:8037) Y BITÁCORA               */}
          {/* ================================================================ */}
          {activeTab === 'conectores' && (
            <div className="space-y-5">
              {/* Top 3 Connection Cards: Clara, Work Manager, Local Playwright Agent */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Clara Card */}
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Origen 1 · Tarjetas Corporativas
                      </div>
                      <h3 className="text-sm font-bold text-slate-900 mt-0.5">Portal Clara</h3>
                    </div>
                    <Globe className="w-4 h-4 text-violet-700" />
                  </div>
                  <input
                    type="url"
                    value={data.connectorConfig.claraUrl || 'https://colombia.clara.com/auth/login'}
                    onChange={(e) =>
                      onUpdateData(
                        (prev) => ({
                          ...prev,
                          connectorConfig: { ...prev.connectorConfig, claraUrl: e.target.value },
                        }),
                        true
                      )
                    }
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-stone-200 rounded-lg bg-stone-50"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={data.connectorConfig.claraUrl || 'https://colombia.clara.com/auth/login'}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-lg"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Abrir Clara</span>
                    </a>
                    <button
                      type="button"
                      disabled={!agentHealth?.ok || agentBusyAction === 'open_clara'}
                      onClick={() => void handleOpenAgentBrowserSession('clara')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg cursor-pointer disabled:opacity-45"
                    >
                      <span>Abrir Sesión RPA</span>
                    </button>
                  </div>
                </div>

                {/* Work Manager Card */}
                <div className="bg-white rounded-xl border border-stone-200 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                        Origen 2 · Puerto :8037
                      </div>
                      <h3 className="text-sm font-bold text-zinc-900 mt-0.5">Work Manager (WM)</h3>
                    </div>
                    <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  </div>
                  <input
                    type="url"
                    value={
                      data.connectorConfig.workManagerUrl ||
                      'https://pan.iluma.bio:8037/Account/Login'
                    }
                    onChange={(e) =>
                      onUpdateData(
                        (prev) => ({
                          ...prev,
                          connectorConfig: {
                            ...prev.connectorConfig,
                            workManagerUrl: e.target.value,
                          },
                        }),
                        true
                      )
                    }
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-stone-200 rounded-lg bg-stone-50"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={
                        data.connectorConfig.workManagerUrl ||
                        'https://pan.iluma.bio:8037/Account/Login'
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-lg"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Abrir WM</span>
                    </a>
                    <button
                      type="button"
                      disabled={!agentHealth?.ok || agentBusyAction === 'open_workmanager'}
                      onClick={() => void handleOpenAgentBrowserSession('workmanager')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg cursor-pointer disabled:opacity-45"
                    >
                      <span>Abrir Sesión RPA</span>
                    </button>
                  </div>
                </div>

                {/* Local Playwright Agent Bridge Card */}
                <div className="bg-white rounded-xl border border-stone-200 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                        Puente Local Playwright
                      </div>
                      <h3 className="text-sm font-bold text-zinc-900 mt-0.5">
                        Agente Conector ({agentHealth?.ok ? 'Conectado' : 'No conectado'})
                      </h3>
                    </div>
                    <Link2 className={`w-4 h-4 ${agentHealth?.ok ? 'text-emerald-600' : 'text-zinc-400'}`} />
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    <input
                      type="url"
                      value={agentUrl}
                      onChange={(e) =>
                        onUpdateData(
                          (prev) => ({
                            ...prev,
                            connectorConfig: { ...prev.connectorConfig, agentUrl: e.target.value },
                          }),
                          true
                        )
                      }
                      placeholder="http://127.0.0.1:4780"
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-stone-200 rounded-lg bg-stone-50"
                    />
                    <input
                      type="password"
                      value={agentBearerToken}
                      onChange={(e) => setAgentBearerToken(e.target.value)}
                      placeholder="AGENT_TOKEN (solo en memoria de sesión)"
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-stone-200 rounded-lg"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={agentBusyAction === 'health'}
                      onClick={handleTestLocalAgent}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      {agentBusyAction === 'health' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Cpu className="w-3.5 h-3.5" />
                      )}
                      <span>Probar Agente Local</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Agente n8n Webhook & Conciliación Card */}
              <div className="bg-white rounded-xl border border-emerald-200 p-4 lg:p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 flex items-center gap-1.5">
                      <Workflow className="w-3.5 h-3.5" />
                      <span>Integración Agente n8n · Extracción y Conciliación Automática</span>
                    </div>
                    <h3 className="text-sm font-bold text-zinc-900 mt-0.5">
                      Recepción por Webhook JSON, Carga Manual de Salida n8n y Prompt Oficial
                    </h3>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Endpoint POST JSON para tu nodo HTTP Request en n8n con cruce y cuadre automático.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setN8nModalTab('prompt');
                        setShowN8nModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl cursor-pointer"
                    >
                      <Bot className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Ver / Copiar Prompt n8n</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleDownloadN8nContext}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-violet-700" />
                      <span>Contexto Pendiente JSON</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setN8nModalTab('ingesta');
                        setShowN8nModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Ingresar / Sincronizar n8n ({n8nQueueBatches.length})</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
                  <div className="lg:col-span-2 p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-zinc-700">
                        Endpoint Webhook Receptor (POST / GET):
                      </span>
                      <span
                        className={`text-[11px] font-semibold ${
                          n8nSecretConfigured ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {n8nSecretConfigured
                          ? 'Protegido con CLARA_N8N_WEBHOOK_SECRET en servidor'
                          : 'Opcional: define CLARA_N8N_WEBHOOK_SECRET en servidor'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 px-2.5 py-1.5 bg-white border border-stone-200 rounded-lg font-mono text-[11px] text-zinc-800 truncate">
                        {n8nWebhookUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyN8nText('url', n8nWebhookUrl)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-100 border border-stone-200 rounded-lg cursor-pointer shrink-0"
                      >
                        {n8nCopiedKey === 'url' ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 text-violet-700" />
                        )}
                        <span>{n8nCopiedKey === 'url' ? 'Copiado' : 'Copiar URL'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-bold text-emerald-900">Cola Webhook en espera</div>
                      <div className="text-[11px] text-emerald-700 mt-0.5">
                        {n8nQueueBatches.length > 0
                          ? `${n8nQueueBatches.length} lote(s) listos para conciliar`
                          : 'Sin lotes pendientes en cola'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={n8nLoadingQueue}
                      onClick={() => void loadN8nQueue(false)}
                      className="p-2 text-emerald-800 bg-white hover:bg-emerald-100 border border-emerald-200 rounded-lg cursor-pointer"
                      title="Actualizar cola de recepción n8n"
                    >
                      {n8nLoadingQueue ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <RefreshCw className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* Network Diagnostics + SAP Params + Downloadable Agent Bundle */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="bg-white rounded-xl border border-slate-200 p-4 lg:p-5 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Diagnóstico de Red Cloud vs Red Interna (:8037)
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Prueba conectividad cloud vs Agente Local para el puerto :8037.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isProbingServer}
                      onClick={handleRunServerProbe}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-xl cursor-pointer shrink-0"
                    >
                      {isProbingServer ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5 text-violet-700" />
                      )}
                      <span>Probar Red Servidor</span>
                    </button>
                  </div>

                  {probeResults.length > 0 ? (
                    <div className="space-y-2.5">
                      {probeResults.map((r) => (
                        <div
                          key={r.target}
                          className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1 text-xs"
                        >
                          <div className="flex items-center justify-between font-bold">
                            <span className="uppercase text-slate-800">{r.target}</span>
                            <span className={r.reachable ? 'text-emerald-700' : 'text-amber-700'}>
                              {r.reachable ? `HTTP ${r.httpStatus} · ${r.latencyMs} ms` : `Inaccesible cloud (${r.latencyMs} ms)`}
                            </span>
                          </div>
                          <p className="text-slate-600 leading-relaxed">{r.diagnosis}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl border border-slate-200 bg-slate-50/60 text-xs text-slate-600">
                      {data.connectorConfig.lastServerProbeSummary
                        ? `Último diagnóstico: ${data.connectorConfig.lastServerProbeSummary}`
                        : 'Presiona "Probar Red Servidor" para diagnosticar accesibilidad real hacia clara.com y pan.iluma.bio:8037.'}
                    </div>
                  )}

                  {/* SAP Default & Tolerance Controls */}
                  <div className="pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Sociedad SAP Base
                      </label>
                      <input
                        type="text"
                        value={data.connectorConfig.sapSociedadDefault || '1000'}
                        onChange={(e) =>
                          onUpdateData(
                            (prev) => ({
                              ...prev,
                              connectorConfig: {
                                ...prev.connectorConfig,
                                sapSociedadDefault: e.target.value,
                              },
                            }),
                            true
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Clase Doc SAP
                      </label>
                      <input
                        type="text"
                        value={data.connectorConfig.sapClaseDocDefault || 'KR'}
                        onChange={(e) =>
                          onUpdateData(
                            (prev) => ({
                              ...prev,
                              connectorConfig: {
                                ...prev.connectorConfig,
                                sapClaseDocDefault: e.target.value,
                              },
                            }),
                            true
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Tolerancia Cruce
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={data.connectorConfig.toleranciaCruceMonto}
                        onChange={(e) =>
                          onUpdateData(
                            (prev) => ({
                              ...prev,
                              connectorConfig: {
                                ...prev.connectorConfig,
                                toleranciaCruceMonto: Math.max(0, Number(e.target.value) || 0),
                              },
                            }),
                            true
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Ventana Días WM
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={data.connectorConfig.diasVentanaCruce}
                        onChange={(e) =>
                          onUpdateData(
                            (prev) => ({
                              ...prev,
                              connectorConfig: {
                                ...prev.connectorConfig,
                                diasVentanaCruce: Math.max(1, Number(e.target.value) || 20),
                              },
                            }),
                            true
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>
                </div>

                {/* Downloadable RPA Agent & SAP Bot Kit (Python & Node.js) */}
                <div className="bg-white rounded-xl border border-slate-200 p-4 lg:p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-zinc-900 flex items-center gap-2">
                        <Code2 className="w-4 h-4 text-violet-700" />
                        <span>Automatización en Python (Clara + Work Manager :8037) y Bots SAP</span>
                      </h3>
                      <p className="text-xs text-zinc-500 mt-1">
                        Usa <code className="font-mono">clara_wm_agent.py</code> (<code className="font-mono">:4780</code>) o <code className="font-mono">clara_wm_standalone.py</code> (JSON).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowPythonKitModal(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg cursor-pointer shrink-0"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      <span>Ver / Copiar Código Python</span>
                    </button>
                  </div>

                  <div className="space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                      Kit Python RPA (Playwright + Requests · Clara & Work Manager)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(
                        [
                          { key: 'python_agent_py', label: 'clara_wm_agent.py (Puente HTTP Python)' },
                          { key: 'python_standalone_py', label: 'clara_wm_standalone.py (Extractor CLI)' },
                          { key: 'python_requirements', label: 'requirements_clara_wm.txt' },
                          { key: 'python_env_example', label: '.env.python.example (Credenciales/URLs)' },
                          { key: 'python_readme', label: 'README_PYTHON_RPA.md (Guía Python)' },
                          { key: 'sap_python_bot', label: 'sap_posting_bot.py (SAP GUI FB60)' },
                        ] as const
                      ).map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => downloadAgentTemplateFile(item.key)}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-zinc-800 bg-violet-50/60 hover:bg-violet-100/70 border border-violet-200 rounded-xl cursor-pointer text-left"
                        >
                          <span className="truncate">{item.label}</span>
                          <Download className="w-3.5 h-3.5 text-violet-700 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Alternativa Node.js (Agente Puente & SAP OData)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(
                        [
                          { key: 'agent_mjs', label: 'agent.mjs (Servidor Node.js)' },
                          { key: 'agent_package_json', label: 'package.json (Node.js)' },
                          { key: 'sap_odata_bot', label: 'sap_odata_poster.mjs (SAP OData)' },
                          { key: 'agent_readme', label: 'README_AGENT_PREMEX.md' },
                        ] as const
                      ).map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => downloadAgentTemplateFile(item.key)}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-slate-600 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl cursor-pointer text-left"
                        >
                          <span className="truncate">{item.label}</span>
                          <Download className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Execution Log (Bitácora) */}
              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">
                    Bitácora de Ejecuciones RPA, Cargas IA y Despachos SAP
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">{data.batchLogs.length} eventos</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 px-3.5">Fecha / Hora</th>
                        <th className="py-2.5 px-3.5">Sistema / Tipo</th>
                        <th className="py-2.5 px-3.5">Archivo / Acción</th>
                        <th className="py-2.5 px-3.5 text-right">Reg.</th>
                        <th className="py-2.5 px-3.5">Usuario</th>
                        <th className="py-2.5 px-3.5">Detalle</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {data.batchLogs.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-400">
                            Aún no hay ejecuciones registradas en la bitácora.
                          </td>
                        </tr>
                      ) : (
                        data.batchLogs.map((log) => (
                          <tr key={log.id}>
                            <td className="py-2.5 px-3.5 font-mono text-slate-500 whitespace-nowrap">
                              {log.createdAtIso.replace('T', ' ').slice(0, 16)}
                            </td>
                            <td className="py-2.5 px-3.5 font-semibold text-slate-800 whitespace-nowrap">
                              {log.erp} · {log.tipo}
                            </td>
                            <td className="py-2.5 px-3.5 font-mono text-slate-700">{log.archivoNombre}</td>
                            <td className="py-2.5 px-3.5 text-right font-mono tabular-nums">
                              {log.cantidadRegistros}
                            </td>
                            <td className="py-2.5 px-3.5 text-slate-600">{log.createdBy}</td>
                            <td className="py-2.5 px-3.5 text-slate-600 max-w-[280px] truncate" title={log.detalle}>
                              {log.detalle || 'Completado'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Transaction Inspection & Invoice AI Edit Modal */}
      {editingTx && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setEditingTxId(null)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 max-w-3xl w-full shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {editingTx.claraTxId || editingTx.id} · {editingTx.sociedad}
                </div>
                <h3 className="text-base font-bold text-slate-900">{editingTx.comercio}</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingTxId(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <div className="font-bold text-slate-800">
                    Soporte adjunto: {editingTx.facturaArchivoNombre || 'Ninguno'}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {editingTx.facturaCuadreNota || 'Sube imagen o PDF para extraer con Gemini IA.'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {(editingTx.pdfAttachmentId || invoicePreviewUrls[editingTx.id]) && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleOpenPdfPreview({
                          attachmentId: editingTx.pdfAttachmentId,
                          sessionUrl: invoicePreviewUrls[editingTx.id],
                          title: `${editingTx.comercio} · ${editingTx.facturaNumero || editingTx.fecha}`,
                          fileName: editingTx.facturaArchivoNombre,
                          mimeType: editingTx.pdfMimeType,
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Ver PDF / Archivo</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!permissions.canOperate || isScanningInvoices}
                    onClick={() => singleInvoiceInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-lg cursor-pointer disabled:opacity-45"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Escanear Factura IA</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">N° Factura Oficial</label>
                  <input
                    type="text"
                    disabled={!permissions.canOperate}
                    value={editingTx.facturaNumero || ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      appendLogAndReconcile((prev) => ({
                        next: {
                          ...prev,
                          transactions: prev.transactions.map((t) =>
                            t.id === editingTx.id
                              ? { ...t, facturaNumero: v, workManagerNumeroFactura: v }
                              : t
                          ),
                        },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Fecha Factura</label>
                  <input
                    type="date"
                    disabled={!permissions.canOperate}
                    value={editingTx.facturaFecha || editingTx.fecha}
                    onChange={(e) => {
                      const v = e.target.value;
                      appendLogAndReconcile((prev) => ({
                        next: {
                          ...prev,
                          transactions: prev.transactions.map((t) =>
                            t.id === editingTx.id ? { ...t, facturaFecha: v } : t
                          ),
                        },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">NIT Emisor</label>
                  <input
                    type="text"
                    disabled={!permissions.canOperate}
                    value={editingTx.facturaNit || editingTx.nitComercio || ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      appendLogAndReconcile((prev) => ({
                        next: {
                          ...prev,
                          transactions: prev.transactions.map((t) =>
                            t.id === editingTx.id ? { ...t, facturaNit: v, nitComercio: v } : t
                          ),
                        },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Subtotal Factura</label>
                  <input
                    type="number"
                    disabled={!permissions.canOperate}
                    value={editingTx.facturaSubtotal ?? ''}
                    onChange={(e) => {
                      const v = Number(e.target.value) || 0;
                      appendLogAndReconcile((prev) => ({
                        next: {
                          ...prev,
                          transactions: prev.transactions.map((t) =>
                            t.id === editingTx.id ? { ...t, facturaSubtotal: v } : t
                          ),
                        },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Impuesto (IVA / IC)</label>
                  <input
                    type="number"
                    disabled={!permissions.canOperate}
                    value={editingTx.facturaImpuesto ?? ''}
                    onChange={(e) => {
                      const v = Number(e.target.value) || 0;
                      appendLogAndReconcile((prev) => ({
                        next: {
                          ...prev,
                          transactions: prev.transactions.map((t) =>
                            t.id === editingTx.id ? { ...t, facturaImpuesto: v } : t
                          ),
                        },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Total Factura</label>
                  <input
                    type="number"
                    disabled={!permissions.canOperate}
                    value={editingTx.facturaTotal ?? ''}
                    onChange={(e) => {
                      const v = Number(e.target.value) || 0;
                      appendLogAndReconcile((prev) => ({
                        next: {
                          ...prev,
                          transactions: prev.transactions.map((t) =>
                            t.id === editingTx.id ? { ...t, facturaTotal: v } : t
                          ),
                        },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Origen del Gasto</label>
                  <select
                    disabled={!permissions.canOperate}
                    value={editingTx.origenGasto}
                    onChange={(e) => {
                      const orig = e.target.value === 'exterior' ? 'exterior' : 'nacional';
                      appendLogAndReconcile((prev) => ({
                        next: {
                          ...prev,
                          transactions: prev.transactions.map((t) =>
                            t.id === editingTx.id ? { ...t, origenGasto: orig } : t
                          ),
                        },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="nacional">Nacional (Requiere Work Manager)</option>
                    <option value="exterior">Exterior (Exento de Work Manager)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">CUFE / CUDE</label>
                  <input
                    type="text"
                    disabled={!permissions.canOperate}
                    value={editingTx.facturaCufe || ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      onUpdateData(
                        (prev) => ({
                          ...prev,
                          transactions: prev.transactions.map((t) =>
                            t.id === editingTx.id ? { ...t, facturaCufe: v } : t
                          ),
                        }),
                        true
                      );
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50 flex items-center justify-between">
              {permissions.canOperate ? (
                <button
                  type="button"
                  onClick={() => {
                    const idToDelete = editingTx.id;
                    setEditingTxId(null);
                    appendLogAndReconcile((prev) => ({
                      next: {
                        ...prev,
                        transactions: prev.transactions.filter((t) => t.id !== idToDelete),
                      },
                    }));
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Eliminar Movimiento</span>
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={() => setEditingTxId(null)}
                className="px-4 py-2 text-xs font-bold text-white bg-zinc-900 hover:bg-zinc-800 rounded-xl cursor-pointer"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Manual Expense Modal */}
      {showAddTxModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowAddTxModal(false)}
        >
          <form
            onSubmit={handleCreateManualTx}
            className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Registrar Gasto Clara Manual</h3>
              <button
                type="button"
                onClick={() => setShowAddTxModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Fecha</label>
                <input
                  type="date"
                  required
                  value={newTxForm.fecha}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, fecha: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Sociedad</label>
                <input
                  type="text"
                  required
                  value={newTxForm.sociedad}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, sociedad: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-600 mb-1">Comercio / Proveedor</label>
                <input
                  type="text"
                  required
                  value={newTxForm.comercio}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, comercio: e.target.value }))}
                  placeholder="Ej. AVIANCA.COM o HOTEL DANN CARLTON"
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">NIT Comercio</label>
                <input
                  type="text"
                  value={newTxForm.nitComercio}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, nitComercio: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Tarjetahabiente</label>
                <input
                  type="text"
                  value={newTxForm.tarjetahabiente}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, tarjetahabiente: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Moneda</label>
                <select
                  value={newTxForm.moneda}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, moneda: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white"
                >
                  <option value="COP">COP</option>
                  <option value="USD">USD</option>
                  <option value="GTQ">GTQ</option>
                  <option value="MXN">MXN</option>
                  <option value="EUR">EUR</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Valor</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={newTxForm.valor}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, valor: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-600 mb-1">Centro de Costo Clara</label>
                <input
                  type="text"
                  value={newTxForm.centroCosto}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, centroCosto: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-600 mb-1">Observación / Descripción</label>
                <input
                  type="text"
                  value={newTxForm.observacion}
                  onChange={(e) => setNewTxForm((f) => ({ ...f, observacion: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddTxModal(false)}
                className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200/60 rounded-xl cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-bold text-white bg-zinc-900 hover:bg-zinc-800 rounded-xl cursor-pointer"
              >
                Guardar Gasto
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Python RPA Code Viewer & Downloader Modal */}
      {showPythonKitModal && (
        <div
          className="fixed inset-0 z-50 bg-zinc-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowPythonKitModal(false)}
        >
          <div
            className="bg-white rounded-2xl border border-stone-200 max-w-4xl w-full shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-stone-100 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-violet-700">
                  Automatización Python · Clara + Work Manager (:8037)
                </div>
                <h3 className="text-base font-bold text-zinc-900">
                  Scripts Python Listos para Usar y Personalizar
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowPythonKitModal(false)}
                className="p-1.5 text-zinc-400 hover:text-zinc-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 py-3 bg-stone-50 border-b border-stone-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'python_agent_py', label: 'clara_wm_agent.py (Puente HTTP)' },
                    { key: 'python_standalone_py', label: 'clara_wm_standalone.py (CLI)' },
                    { key: 'python_requirements', label: 'requirements.txt' },
                    { key: 'python_env_example', label: '.env.python.example' },
                    { key: 'python_readme', label: 'README_PYTHON_RPA.md' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setSelectedPythonKey(tab.key);
                      setCopiedPythonCode(false);
                    }}
                    className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                      selectedPythonKey === tab.key
                        ? 'bg-zinc-900 text-white'
                        : 'bg-white text-zinc-700 border border-stone-200 hover:bg-stone-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const spec = getAgentTemplateSpec(selectedPythonKey);
                    await navigator.clipboard?.writeText(spec.content).catch(() => {});
                    setCopiedPythonCode(true);
                    setTimeout(() => setCopiedPythonCode(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-100 border border-stone-200 rounded-lg cursor-pointer"
                >
                  {copiedPythonCode ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-violet-700" />
                  )}
                  <span>{copiedPythonCode ? 'Copiado' : 'Copiar código'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadAgentTemplateFile(selectedPythonKey)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-violet-700 hover:bg-violet-800 rounded-lg cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descargar archivo</span>
                </button>
              </div>
            </div>

            <div className="p-4 overflow-auto bg-[#141820] text-zinc-100 flex-1">
              <pre className="text-[11px] leading-relaxed font-mono whitespace-pre-wrap">
                {getAgentTemplateSpec(selectedPythonKey).content}
              </pre>
            </div>

            <div className="px-5 py-3 bg-stone-50 border-t border-stone-200 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600">
              <span>
                Tip: Puedes usar <strong>clara_wm_agent.py</strong> en vivo en{' '}
                <code className="font-mono">http://127.0.0.1:4780</code> o importar el JSON generado con{' '}
                <strong>Importar JSON Python</strong>.
              </span>
              <button
                type="button"
                onClick={() => {
                  downloadAgentTemplateFile('python_agent_py');
                  downloadAgentTemplateFile('python_standalone_py');
                  downloadAgentTemplateFile('python_requirements');
                  downloadAgentTemplateFile('python_env_example');
                  downloadAgentTemplateFile('python_readme');
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-violet-900 bg-violet-100 hover:bg-violet-200 rounded-lg cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar los 5 archivos Python</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Agente n8n Hub Modal (Webhook Queue, Paste/Upload JSON, Context Export & Official Prompt) */}
      {showN8nModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowN8nModal(false)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 max-w-4xl w-full shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 flex items-center gap-1.5">
                  <Workflow className="w-3.5 h-3.5" />
                  <span>Agente n8n · Clara → Facturas → Work Manager (:8037) → SAP/Odoo</span>
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  Centro de Ingesta, Conciliación y Prompt Oficial para n8n
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowN8nModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    {
                      key: 'ingesta',
                      label: `Ingresar y Conciliar Datos (${n8nQueueBatches.length})`,
                    },
                    { key: 'prompt', label: 'Prompt Oficial para n8n' },
                    { key: 'esquema', label: 'Esquema JSON & Webhook HTTP' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setN8nModalTab(t.key)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                      n8nModalTab === t.key
                        ? 'bg-zinc-900 text-white'
                        : 'bg-white text-zinc-700 border border-stone-200 hover:bg-stone-100'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadN8nContext}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-100 border border-stone-200 rounded-lg cursor-pointer"
                  title="Descarga gastos pendientes, reglas de CECO y terceros para alimentar a n8n"
                >
                  <Download className="w-3.5 h-3.5 text-violet-700" />
                  <span>Descargar Contexto Pendiente</span>
                </button>
              </div>
            </div>

            {n8nModalTab === 'ingesta' && (
              <div className="p-5 overflow-y-auto space-y-5 flex-1 text-xs">
                {/* 1. Live Webhook Queue */}
                <div className="rounded-xl border border-stone-200 p-4 space-y-3 bg-stone-50/60">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-zinc-900">
                        1. Lotes recibidos en Cola Webhook (POST {n8nWebhookUrl})
                      </div>
                      <div className="text-[11px] text-zinc-500 mt-0.5">
                        Cuando tu flujo n8n ejecute el nodo HTTP Request hacia la app, los lotes aparecerán aquí listos para fusionar y conciliar.
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={n8nLoadingQueue}
                      onClick={() => void loadN8nQueue(false)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold text-zinc-700 bg-white hover:bg-stone-100 border border-stone-200 rounded-lg cursor-pointer"
                    >
                      {n8nLoadingQueue ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5 text-violet-700" />
                      )}
                      <span>Actualizar Cola</span>
                    </button>
                  </div>

                  {n8nQueueBatches.length === 0 ? (
                    <div className="p-3 rounded-lg bg-white border border-stone-200 text-zinc-500">
                      No hay lotes pendientes en el Webhook todavía. Puedes enviar uno desde n8n o pegar/subir el JSON abajo.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {n8nQueueBatches.map((batch) => (
                        <div
                          key={batch.batchId}
                          className="p-3 rounded-xl bg-white border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div>
                            <div className="font-bold text-zinc-900 font-mono">
                              {batch.batchId} · <span className="text-emerald-700">{batch.source}</span>
                            </div>
                            <div className="text-[11px] text-zinc-600 mt-0.5">
                              Recibido: {batch.receivedAtIso.replace('T', ' ').slice(0, 19)} ·{' '}
                              <strong>{batch.counts.transactions}</strong> gastos Clara,{' '}
                              <strong>{batch.counts.workManagerInvoices}</strong> facturas WM,{' '}
                              <strong>{batch.counts.wmResults}</strong> estados WM,{' '}
                              <strong>{batch.counts.vendors}</strong> terceros
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={!permissions.canOperate}
                              onClick={() =>
                                void handleApplyN8nPayload(
                                  batch.payload,
                                  `Webhook n8n (${batch.batchId})`,
                                  batch.batchId
                                )
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer disabled:opacity-45"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Ingresar y Conciliar</span>
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await ackN8nQueuedBatch(batch.batchId).catch(() => {});
                                setN8nQueueBatches((prev) =>
                                  prev.filter((b) => b.batchId !== batch.batchId)
                                );
                              }}
                              className="p-1.5 text-zinc-400 hover:text-rose-600 rounded-lg cursor-pointer"
                              title="Descartar lote"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 2. Direct Paste or Upload JSON */}
                <div className="rounded-xl border border-stone-200 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-zinc-900">
                        2. Pegar Salida JSON de n8n o Subir Archivo (.json)
                      </div>
                      <div className="text-[11px] text-zinc-500 mt-0.5">
                        Acepta el JSON unificado (<code className="font-mono">premex-clara-n8n-v1</code>), arreglos directos de ítems n8n (<code className="font-mono">[{'{ json: {...} }'}]</code>) o salidas de AI Agent.
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!permissions.canOperate}
                      onClick={() => n8nJsonFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold text-violet-900 bg-violet-50 hover:bg-violet-100 border border-violet-200 rounded-lg cursor-pointer disabled:opacity-45"
                    >
                      <Upload className="w-3.5 h-3.5 text-violet-700" />
                      <span>Subir Archivo JSON n8n</span>
                    </button>
                  </div>

                  <textarea
                    rows={8}
                    value={n8nRawJsonInput}
                    onChange={(e) => setN8nRawJsonInput(e.target.value)}
                    placeholder='Pega aquí el JSON devuelto por tu agente n8n (ej. { "schemaVersion": "premex-clara-n8n-v1", "transactions": [...], "workManagerInvoices": [...] })'
                    className="w-full p-3 font-mono text-[11px] border border-stone-200 rounded-xl bg-stone-50 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/30"
                  />

                  {n8nPreview && (
                    <div
                      className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
                        n8nPreview.valid
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-rose-50 border-rose-200 text-rose-900'
                      }`}
                    >
                      {n8nPreview.valid && n8nPreview.parsed ? (
                        <span>
                          Vista previa válida: <strong>{n8nPreview.parsed.transactions.length}</strong> movimientos Clara ·{' '}
                          <strong>{n8nPreview.parsed.workManagerInvoices.length}</strong> facturas WM ·{' '}
                          <strong>{n8nPreview.parsed.wmResults.length}</strong> validaciones WM ·{' '}
                          <strong>{n8nPreview.parsed.vendors.length}</strong> terceros.
                        </span>
                      ) : (
                        <span>
                          JSON inválido o sin registros reconocibles. Verifica el esquema en la pestaña "Esquema JSON & Webhook HTTP".
                        </span>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setN8nRawJsonInput(JSON.stringify(CLARA_N8N_JSON_SCHEMA_EXAMPLE, null, 2))}
                      className="text-[11px] font-semibold text-violet-700 hover:underline cursor-pointer"
                    >
                      Cargar JSON de ejemplo para probar
                    </button>

                    <div className="flex items-center gap-2">
                      {n8nRawJsonInput && (
                        <button
                          type="button"
                          onClick={() => setN8nRawJsonInput('')}
                          className="px-3 py-1.5 font-semibold text-zinc-600 hover:bg-stone-100 rounded-lg cursor-pointer"
                        >
                          Limpiar
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!permissions.canOperate || !n8nPreview?.valid}
                        onClick={() => void handleApplyN8nPayload(n8nRawJsonInput, 'Pegado JSON n8n')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 font-bold text-white bg-zinc-900 hover:bg-zinc-800 rounded-xl cursor-pointer disabled:opacity-45"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Ingresar y Conciliar en Clara WM</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {n8nModalTab === 'prompt' && (
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="px-5 py-3 bg-emerald-50/70 border-b border-emerald-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-emerald-950">
                    Copia este <strong>System Prompt</strong> en tu nodo <strong>AI Agent</strong> de n8n para garantizar 100% de compatibilidad con la conciliación de Clara WM.
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyN8nText('prompt', CLARA_N8N_AGENT_PROMPT)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer"
                    >
                      {n8nCopiedKey === 'prompt' ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{n8nCopiedKey === 'prompt' ? 'Prompt Copiado' : 'Copiar Prompt Completo'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadAgentTemplateFile('n8n_prompt_md')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold text-zinc-700 bg-white hover:bg-stone-100 border border-stone-200 rounded-lg cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-violet-700" />
                      <span>Descargar .md</span>
                    </button>
                  </div>
                </div>

                <div className="p-4 overflow-auto bg-[#141820] text-zinc-100 flex-1">
                  <pre className="text-[11px] leading-relaxed font-mono whitespace-pre-wrap">
                    {CLARA_N8N_AGENT_PROMPT}
                  </pre>
                </div>
              </div>
            )}

            {n8nModalTab === 'esquema' && (
              <div className="p-5 overflow-y-auto space-y-4 flex-1 text-xs">
                <div className="p-4 rounded-xl bg-stone-50 border border-stone-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-zinc-900">
                      Configuración Nodo HTTP Request en n8n
                    </div>
                    <button
                      type="button"
                      onClick={() => downloadAgentTemplateFile('n8n_guide_md')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 font-semibold text-violet-700 bg-white border border-stone-200 rounded-lg cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Descargar Guía n8n (.md)</span>
                    </button>
                  </div>
                  <pre className="p-3 rounded-lg bg-white border border-stone-200 font-mono text-[11px] text-zinc-700 whitespace-pre-wrap">
                    {CLARA_N8N_WORKFLOW_GUIDE}
                  </pre>
                </div>

                <div className="rounded-xl border border-stone-200 overflow-hidden">
                  <div className="px-4 py-2.5 bg-stone-50 border-b border-stone-200 flex items-center justify-between">
                    <span className="font-bold text-zinc-800">
                      Ejemplo JSON Oficial (premex-clara-n8n-v1)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyN8nText(
                            'schema',
                            JSON.stringify(CLARA_N8N_JSON_SCHEMA_EXAMPLE, null, 2)
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 font-semibold text-zinc-700 bg-white border border-stone-200 rounded-lg cursor-pointer"
                      >
                        {n8nCopiedKey === 'schema' ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 text-violet-700" />
                        )}
                        <span>{n8nCopiedKey === 'schema' ? 'Copiado' : 'Copiar JSON'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadAgentTemplateFile('n8n_schema_json')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 font-semibold text-white bg-zinc-900 rounded-lg cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Descargar .json</span>
                      </button>
                    </div>
                  </div>
                  <div className="p-4 bg-[#141820] text-zinc-100 overflow-auto max-h-80">
                    <pre className="text-[11px] font-mono whitespace-pre-wrap">
                      {JSON.stringify(CLARA_N8N_JSON_SCHEMA_EXAMPLE, null, 2)}
                    </pre>
                  </div>
                </div>
              </div>
            )}

            <div className="px-5 py-3 bg-stone-50 border-t border-stone-200 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600">
              <span>
                También puedes copiar el JSON de contexto pendiente directo al portapapeles para pegarlo como input de prueba en n8n.
              </span>
              <button
                type="button"
                onClick={() =>
                  void handleCopyN8nText(
                    'context',
                    JSON.stringify(buildN8nPendingContextPayload(data, scopedTransactions), null, 2)
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold text-violet-900 bg-violet-100 hover:bg-violet-200 rounded-lg cursor-pointer"
              >
                {n8nCopiedKey === 'context' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{n8nCopiedKey === 'context' ? 'Contexto Copiado' : 'Copiar Contexto Pendiente'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In-App PDF / Soporte Preview Modal */}
      {(previewPdfState || isLoadingPreview) && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewPdfState(null)}
        >
          <div
            className="bg-white rounded-2xl border border-stone-200 max-w-5xl w-full h-[88vh] shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-stone-100 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wider text-sky-700">
                  Comprobante / PDF Extraído
                </div>
                <h3 className="text-sm font-bold text-zinc-900 truncate">
                  {previewPdfState ? `${previewPdfState.title} (${previewPdfState.fileName})` : 'Cargando PDF...'}
                </h3>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {previewPdfState && (
                  <a
                    href={previewPdfState.blobUrl}
                    download={previewPdfState.fileName}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Descargar</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewPdfState(null)}
                  className="p-1.5 text-zinc-400 hover:text-zinc-700 rounded-lg cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-stone-100 flex items-center justify-center overflow-hidden">
              {isLoadingPreview || !previewPdfState ? (
                <div className="flex items-center gap-2 text-xs font-semibold text-zinc-600">
                  <Loader2 className="w-4 h-4 animate-spin text-violet-700" />
                  <span>Cargando documento adjunto...</span>
                </div>
              ) : previewPdfState.mimeType.startsWith('image/') ? (
                <img
                  src={previewPdfState.dataUrl}
                  alt={previewPdfState.fileName}
                  className="max-w-full max-h-full object-contain p-4"
                />
              ) : (
                <iframe
                  title={previewPdfState.fileName}
                  src={previewPdfState.blobUrl}
                  className="w-full h-full border-0"
                />
              )}
            </div>
          </div>
        </div>
      )}
      {/* Explicit Confirmation Dialog before Overwriting an Existing File in Google Drive */}
      {driveOverwriteConfirmState && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setDriveOverwriteConfirmState(null)}
        >
          <div
            className="bg-white rounded-2xl border border-stone-200 max-w-md w-full p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-zinc-900">
                  Archivo existente en Google Drive
                </h3>
                <p className="text-xs text-zinc-600 mt-1">
                  Ya existe un archivo llamado{' '}
                  <strong>{driveOverwriteConfirmState.fileName}</strong> en la carpeta{' '}
                  <strong>{driveOverwriteConfirmState.folderName}</strong>. ¿Deseas sobrescribir ese archivo o subir una nueva versión con la hora actual?
                </p>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-stone-100 text-xs">
              <button
                type="button"
                onClick={() => setDriveOverwriteConfirmState(null)}
                className="px-3 py-2 font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  const st = driveOverwriteConfirmState;
                  setDriveOverwriteConfirmState(null);
                  if (!st) return;
                  const timeTag = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
                  const versionedName = st.fileName.replace(/\.xlsx$/i, `_${timeTag}.xlsx`);
                  setIsUploadingToDrive(true);
                  try {
                    await executeDriveUpload({
                      folderId: st.folderId,
                      folderName: st.folderName,
                      fileName: versionedName,
                      artifactBytes: st.artifactBytes,
                      rowsCount: st.rowsCount,
                      targetTxs: st.targetTxs,
                      includePdfs: st.includePdfs,
                      log: st.log,
                    });
                  } catch (err: any) {
                    setBannerFeedback({
                      type: 'error',
                      text: err?.message || 'Error al subir nueva versión a Google Drive.',
                    });
                  } finally {
                    setIsUploadingToDrive(false);
                  }
                }}
                className="px-3.5 py-2 font-bold text-sky-900 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-xl cursor-pointer"
              >
                Subir como versión nueva
              </button>
              <button
                type="button"
                onClick={async () => {
                  const st = driveOverwriteConfirmState;
                  setDriveOverwriteConfirmState(null);
                  if (!st) return;
                  setIsUploadingToDrive(true);
                  try {
                    await executeDriveUpload({
                      folderId: st.folderId,
                      folderName: st.folderName,
                      fileName: st.fileName,
                      existingFileIdToOverwrite: st.existingFileId,
                      artifactBytes: st.artifactBytes,
                      rowsCount: st.rowsCount,
                      targetTxs: st.targetTxs,
                      includePdfs: st.includePdfs,
                      log: st.log,
                    });
                  } catch (err: any) {
                    setBannerFeedback({
                      type: 'error',
                      text: err?.message || 'Error al sobrescribir archivo en Google Drive.',
                    });
                  } finally {
                    setIsUploadingToDrive(false);
                  }
                }}
                className="px-3.5 py-2 font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl cursor-pointer"
              >
                Sobrescribir existente
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
