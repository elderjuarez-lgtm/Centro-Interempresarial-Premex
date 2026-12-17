import React, { useMemo, useState, useEffect, useRef } from 'react';
import {
  FileSpreadsheet,
  FileText,
  Download,
  Search,
  X,
  AlertTriangle,
  Building2,
  Calendar,
  Coins,
  Users,
  Layers,
  Printer,
  Pencil,
  Check,
  Eye,
  Loader2,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  BadgeCheck,
  Filter,
  FolderOpen,
  Server,
} from 'lucide-react';
import {
  EffectivePermissions,
  OdooExpenseType,
  UserPermissionRecord,
  ViaticoConsultor,
  ViaticoCurrency,
  ViaticoExpenseItem,
  ViaticoExtraDistributionSelection,
  ViaticoLiquidation,
  ViaticoLiquidationStatus,
  ViaticoOdooCatalogs,
  ViaticoOdooConfig,
} from '../../types';
import { StoredReceiptMedia } from '../../services/viaticosMediaStore';
import {
  CURRENCY_SYMBOLS,
  formatViaticoAmount,
  loadViaticoOdooConfig,
  resolveLiquidationCostCenter,
} from '../../utils/viaticos';
import {
  findMatchingCostCenterEntry,
  formatAnalyticDistributionJson,
  mergeOdooCatalogsWithDefaults,
} from '../../utils/viaticosOdooCatalogs';
import {
  OdooConsolidatedExpenseRow,
  OdooExpenseUploadRow,
  buildOdooAccountingDataset,
  exportViaticosContabilidadPdf,
  exportViaticosOdooCsv,
  exportViaticosOdooExcel,
} from '../../utils/viaticosOdooExport';

interface ViaticosContabilidadViewProps {
  liquidaciones: ViaticoLiquidation[];
  consultores: ViaticoConsultor[];
  odooCatalogs?: ViaticoOdooCatalogs;
  permissionRecords?: UserPermissionRecord[];
  permissions: EffectivePermissions;
  mediaMap?: Record<string, StoredReceiptMedia>;
  loadingMediaIds?: Set<string>;
  onEnsureMediaLoaded?: (ids: string[]) => Promise<void>;
  onLoadReceiptMedia?: (attachmentId: string) => Promise<StoredReceiptMedia | null>;
  onPreviewPlanillaPdf: (liq: ViaticoLiquidation) => void;
  onDownloadLiquidationExcel: (liq: ViaticoLiquidation) => void;
  onDownloadLiquidationPdf?: (liq: ViaticoLiquidation) => void;
  onAssignConsultorCostCenter: (params: {
    consultorId: string;
    consultorNombre: string;
    consultorEmail: string;
    empresa: string;
    centroCosto: string;
    odooAnalyticDistribution?: string;
    odooEmployeeName?: string;
  }) => void;
  onUpdateExpenseItemOdoo?: (
    liquidationId: string,
    itemId: string,
    patch: Partial<ViaticoExpenseItem>
  ) => void;
  onMarkLiquidationsContabilizadas?: (
    liquidationIds: string[],
    contabilizada: boolean
  ) => void;
  onOpenOdooPost?: (liquidaciones: ViaticoLiquidation[]) => void;
  onNotify: (type: 'success' | 'info' | 'error', message: string) => void;
}

type AccountingSubTab = 'carga_odoo' | 'facturas' | 'centros';
type StatusScopeFilter = 'CLOSED_AND_SENT' | 'ALL' | ViaticoLiquidationStatus;
type ContabilizadoFilter = 'ALL' | 'pendientes' | 'contabilizadas';

export const ViaticosContabilidadView: React.FC<ViaticosContabilidadViewProps> = ({
  liquidaciones,
  consultores,
  odooCatalogs,
  permissionRecords = [],
  permissions,
  mediaMap = {},
  loadingMediaIds,
  onEnsureMediaLoaded,
  onLoadReceiptMedia,
  onPreviewPlanillaPdf,
  onDownloadLiquidationExcel,
  onDownloadLiquidationPdf,
  onAssignConsultorCostCenter,
  onUpdateExpenseItemOdoo,
  onMarkLiquidationsContabilizadas,
  onOpenOdooPost,
  onNotify,
}) => {
  const resolvedCatalogs = useMemo(
    () => mergeOdooCatalogsWithDefaults(odooCatalogs),
    [odooCatalogs]
  );

  const [subTab, setSubTab] = useState<AccountingSubTab>('carga_odoo');
  const [statusFilter, setStatusFilter] = useState<StatusScopeFilter>('ALL');
  const [contabilizadoFilter, setContabilizadoFilter] =
    useState<ContabilizadoFilter>('ALL');
  const [weekFilter, setWeekFilter] = useState<string>('ALL');
  const [consultorFilter, setConsultorFilter] = useState<string>('ALL');
  const [costCenterFilter, setCostCenterFilter] = useState<string>('ALL');
  const [companyFilter, setCompanyFilter] = useState<string>('ALL');
  const [currencyFilter, setCurrencyFilter] = useState<'ALL' | ViaticoCurrency>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Agrupación por liquidación (desactivada por defecto; activable a solicitud del usuario)
  const [groupByLiquidation, setGroupByLiquidation] = useState<boolean>(false);
  const [collapsedLiqIds, setCollapsedLiqIds] = useState<Set<string>>(() => new Set());
  const [showMoreFilters, setShowMoreFilters] = useState<boolean>(false);

  // Alerta explícita de contabilizado tras descarga de archivo Odoo
  const [accountingDownloadAlert, setAccountingDownloadAlert] = useState<{
    variant: 'success' | 'warning';
    formatLabel: string;
    filename: string;
    exportedCount: number;
    newlyCount: number;
    alreadyCount: number;
    summaryLabel: string;
    atIso: string;
  } | null>(null);

  // Track explicitly excluded liquidation IDs so newly filtered/added liquidations are included automatically
  const [excludedLiqIds, setExcludedLiqIds] = useState<Set<string>>(() => new Set());

  // Odoo defaults for product-based accounting export
  const [odooConfig] = useState<ViaticoOdooConfig>(() => loadViaticoOdooConfig());

  // Export loading states
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  // Scanned invoice Lightbox modal state
  const [receiptLightbox, setReceiptLightbox] = useState<{
    row: OdooConsolidatedExpenseRow;
    media: StoredReceiptMedia;
  } | null>(null);

  // Quick inline modal for assigning/updating a consultant's Cost Center directly from Contabilidad
  const [editingCC, setEditingCC] = useState<{
    consultorId: string;
    consultorNombre: string;
    consultorEmail: string;
    empresa: string;
    centroCosto: string;
    odooAnalyticDistribution?: string;
    odooEmployeeName?: string;
  } | null>(null);

  // Existing distinct cost center suggestions for autocomplete
  const costCenterSuggestions = useMemo(() => {
    const set = new Set<string>();
    resolvedCatalogs.costCenters.forEach((cc) => {
      if (cc.activo !== false && cc.cuentaAnalitica?.trim()) {
        set.add(cc.cuentaAnalitica.trim());
      }
    });
    consultores.forEach((c) => {
      if (c.centroCosto?.trim()) set.add(c.centroCosto.trim());
    });
    liquidaciones.forEach((l) => {
      const cc = resolveLiquidationCostCenter(
        l,
        consultores,
        resolvedCatalogs,
        permissionRecords
      );
      if (cc) set.add(cc);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [consultores, liquidaciones, resolvedCatalogs, permissionRecords]);

  // Distinct filter options across all liquidadores
  const filterOptions = useMemo(() => {
    const weeks = new Set<string>();
    const consultorNames = new Set<string>();
    const companies = new Set<string>();
    const currencies = new Set<ViaticoCurrency>();

    liquidaciones.forEach((l) => {
      if (l.semana?.trim()) weeks.add(l.semana.trim());
      if (l.consultorNombre?.trim()) consultorNames.add(l.consultorNombre.trim());
      if (l.empresa?.trim()) companies.add(l.empresa.trim());
      if (l.monedaBase) currencies.add(l.monedaBase);
    });

    return {
      weeks: Array.from(weeks).sort((a, b) => {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb)) return nb - na;
        return b.localeCompare(a);
      }),
      consultores: Array.from(consultorNames).sort((a, b) => a.localeCompare(b)),
      companies: Array.from(companies).sort((a, b) => a.localeCompare(b)),
      currencies: Array.from(currencies),
    };
  }, [liquidaciones]);

  // 1A. Filter liquidations across ALL liquidadores (before contabilizado filter so pill counts stay accurate)
  const baseFilteredLiquidaciones = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = liquidaciones.filter((liq) => {
      if (statusFilter === 'CLOSED_AND_SENT') {
        if (liq.estado === 'borrador') return false;
      } else if (statusFilter !== 'ALL' && liq.estado !== statusFilter) {
        return false;
      }

      if (weekFilter !== 'ALL' && (liq.semana || '').trim() !== weekFilter) return false;
      if (consultorFilter !== 'ALL' && liq.consultorNombre !== consultorFilter) return false;
      if (companyFilter !== 'ALL' && liq.empresa !== companyFilter) return false;
      if (currencyFilter !== 'ALL' && liq.monedaBase !== currencyFilter) return false;

      const resolvedCC = resolveLiquidationCostCenter(
        liq,
        consultores,
        resolvedCatalogs,
        permissionRecords
      );
      if (costCenterFilter === '__UNASSIGNED__') {
        if (resolvedCC) return false;
      } else if (costCenterFilter !== 'ALL' && resolvedCC !== costCenterFilter) {
        return false;
      }

      if (!q) return true;
      const matchesHeader =
        liq.lineaLiquidacion.toLowerCase().includes(q) ||
        liq.consultorNombre.toLowerCase().includes(q) ||
        liq.consultorEmail.toLowerCase().includes(q) ||
        liq.empresa.toLowerCase().includes(q) ||
        resolvedCC.toLowerCase().includes(q) ||
        liq.semana.toLowerCase().includes(q);
      if (matchesHeader) return true;

      return liq.items.some(
        (it) =>
          it.proveedor.toLowerCase().includes(q) ||
          it.nit.toLowerCase().includes(q) ||
          it.noDoc.toLowerCase().includes(q) ||
          it.categoria.toLowerCase().includes(q) ||
          it.descripcionGasto.toLowerCase().includes(q) ||
          (it.odooProductId || '').toLowerCase().includes(q) ||
          (it.odooDocType || '').toLowerCase().includes(q)
      );
    });

    return list.sort((a, b) => {
      const wa = Number(a.semana);
      const wb = Number(b.semana);
      if (Number.isFinite(wa) && Number.isFinite(wb) && wa !== wb) {
        return wb - wa;
      }
      const semCmp = (b.semana || '').localeCompare(a.semana || '');
      if (semCmp !== 0) return semCmp;
      const consCmp = a.consultorNombre.localeCompare(b.consultorNombre);
      if (consCmp !== 0) return consCmp;
      return (b.updatedAtIso || b.createdAtIso || '').localeCompare(
        a.updatedAtIso || a.createdAtIso || ''
      );
    });
  }, [
    liquidaciones,
    consultores,
    resolvedCatalogs,
    permissionRecords,
    statusFilter,
    weekFilter,
    consultorFilter,
    costCenterFilter,
    companyFilter,
    currencyFilter,
    searchQuery,
  ]);

  const contabilizadoCounts = useMemo(() => {
    let pendientes = 0;
    let contabilizadas = 0;
    baseFilteredLiquidaciones.forEach((l) => {
      if (l.contabilizada) contabilizadas += 1;
      else pendientes += 1;
    });
    return {
      total: baseFilteredLiquidaciones.length,
      pendientes,
      contabilizadas,
    };
  }, [baseFilteredLiquidaciones]);

  // 1B. Apply Contabilizado filter
  const filteredLiquidaciones = useMemo(() => {
    if (contabilizadoFilter === 'pendientes') {
      return baseFilteredLiquidaciones.filter((l) => !l.contabilizada);
    }
    if (contabilizadoFilter === 'contabilizadas') {
      return baseFilteredLiquidaciones.filter((l) => Boolean(l.contabilizada));
    }
    return baseFilteredLiquidaciones;
  }, [baseFilteredLiquidaciones, contabilizadoFilter]);

  // 2. Apply batch selection checkboxes
  const selectedLiquidaciones = useMemo(
    () => filteredLiquidaciones.filter((l) => !excludedLiqIds.has(l.id)),
    [filteredLiquidaciones, excludedLiqIds]
  );

  // 2B. Grouped per-liquidation datasets (for Agrupado por Liquidación)
  const groupedLiquidations = useMemo(
    () =>
      filteredLiquidaciones.map((liq) => ({
        liq,
        resolvedCC: resolveLiquidationCostCenter(
          liq,
          consultores,
          resolvedCatalogs,
          permissionRecords
        ),
        dataset: buildOdooAccountingDataset(
          [liq],
          consultores,
          odooConfig,
          resolvedCatalogs,
          permissionRecords
        ),
      })),
    [
      filteredLiquidaciones,
      consultores,
      odooConfig,
      resolvedCatalogs,
      permissionRecords,
    ]
  );

  // 3. Build consolidated Odoo accounting dataset from selected liquidaciones
  const dataset = useMemo(
    () =>
      buildOdooAccountingDataset(
        selectedLiquidaciones,
        consultores,
        odooConfig,
        resolvedCatalogs,
        permissionRecords
      ),
    [
      selectedLiquidaciones,
      consultores,
      odooConfig,
      resolvedCatalogs,
      permissionRecords,
    ]
  );

  // Preload scanned invoice attachments from Firestore when viewing consolidated invoices
  useEffect(() => {
    if (subTab !== 'facturas' || !onEnsureMediaLoaded) return;
    const ids = Array.from(
      new Set([
        ...dataset.expenseRows.map((r) => r.attachmentId || ''),
        ...filteredLiquidaciones.flatMap((l) =>
          l.items.map((it) => it.attachmentId || '')
        ),
      ])
    ).filter(Boolean);
    if (ids.length === 0) return;
    void onEnsureMediaLoaded(ids);
  }, [subTab, dataset.expenseRows, filteredLiquidaciones, onEnsureMediaLoaded]);

  const alreadyContabilizedInBatch = useMemo(
    () => selectedLiquidaciones.filter((l) => Boolean(l.contabilizada)),
    [selectedLiquidaciones]
  );

  const batchLabel = useMemo(() => {
    const parts: string[] = [];
    if (weekFilter !== 'ALL') parts.push(`Sem${weekFilter}`);
    if (consultorFilter !== 'ALL') parts.push(consultorFilter.split(' ').slice(0, 2).join('_'));
    if (companyFilter !== 'ALL') parts.push(companyFilter);
    if (costCenterFilter !== 'ALL' && costCenterFilter !== '__UNASSIGNED__') {
      parts.push(costCenterFilter);
    }
    return parts.length > 0 ? parts.join('_') : 'Consolidado';
  }, [weekFilter, consultorFilter, companyFilter, costCenterFilter]);

  const buildSingleLiquidationSlug = (liq: ViaticoLiquidation) => {
    const consPart = (liq.consultorNombre || 'Consultor')
      .split(' ')
      .slice(0, 2)
      .join('_');
    return `Sem${liq.semana || '0'}_${consPart}_${(liq.lineaLiquidacion || 'Liq').slice(0, 20)}`;
  };

  const hasActiveFilters =
    statusFilter !== 'ALL' ||
    contabilizadoFilter !== 'ALL' ||
    weekFilter !== 'ALL' ||
    consultorFilter !== 'ALL' ||
    costCenterFilter !== 'ALL' ||
    companyFilter !== 'ALL' ||
    currencyFilter !== 'ALL' ||
    Boolean(searchQuery.trim());

  const toggleLiquidationSelection = (id: string) => {
    setExcludedLiqIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleLiquidationCollapse = (id: string) => {
    setCollapsedLiqIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const expandAllLiquidations = () => setCollapsedLiqIds(new Set());
  const collapseAllLiquidations = () =>
    setCollapsedLiqIds(new Set(filteredLiquidaciones.map((l) => l.id)));

  const selectAllFiltered = () => {
    setExcludedLiqIds((prev) => {
      const next = new Set(prev);
      filteredLiquidaciones.forEach((l) => next.delete(l.id));
      return next;
    });
  };

  const unselectAllFiltered = () => {
    setExcludedLiqIds((prev) => {
      const next = new Set(prev);
      filteredLiquidaciones.forEach((l) => next.add(l.id));
      return next;
    });
  };

  const registerDownloadAndTriggerAlert = (
    exportedLiqs: ViaticoLiquidation[],
    formatLabel: string,
    filename: string
  ) => {
    if (exportedLiqs.length === 0) return;
    const alreadyMarked = exportedLiqs.filter((l) => Boolean(l.contabilizada));
    const newlyMarked = exportedLiqs.filter((l) => !l.contabilizada);
    const summaryLabel =
      exportedLiqs
        .slice(0, 3)
        .map((l) => `Sem #${l.semana || '-'} · ${l.consultorNombre}`)
        .join(' | ') +
      (exportedLiqs.length > 3 ? ` (+${exportedLiqs.length - 3} más)` : '');

    onMarkLiquidationsContabilizadas?.(
      exportedLiqs.map((l) => l.id),
      true
    );

    setAccountingDownloadAlert({
      variant: alreadyMarked.length > 0 ? 'warning' : 'success',
      formatLabel,
      filename,
      exportedCount: exportedLiqs.length,
      newlyCount: newlyMarked.length,
      alreadyCount: alreadyMarked.length,
      summaryLabel,
      atIso: new Date().toISOString(),
    });
  };

  const handleExportOdooExcel = async (targetLiquidations?: ViaticoLiquidation[]) => {
    const targetList =
      targetLiquidations && targetLiquidations.length > 0
        ? targetLiquidations
        : selectedLiquidaciones;
    const exportDataset = buildOdooAccountingDataset(
      targetList,
      consultores,
      odooConfig,
      resolvedCatalogs,
      permissionRecords,
      { expandEmployeeSplitsForDownload: true }
    );
    if (exportDataset.expenseRows.length === 0) return;
    const exportSlug =
      targetList.length === 1 && targetLiquidations
        ? buildSingleLiquidationSlug(targetList[0])
        : batchLabel;
    setIsExportingExcel(true);
    try {
      const filename = await exportViaticosOdooExcel(exportDataset, odooConfig, exportSlug);
      registerDownloadAndTriggerAlert(targetList, 'Excel Odoo (.xlsx)', filename);
      onNotify(
        'success',
        `Archivo contable Odoo descargado: ${filename} (${targetList.length} liquidación(es) marcada(s) como CONTABILIZADAS).`
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'No se pudo generar el Excel contable para Odoo.');
    } finally {
      setIsExportingExcel(false);
    }
  };

  const handleExportOdooCsv = (
    mode: 'gastos' | 'facturas',
    targetLiquidations?: ViaticoLiquidation[]
  ) => {
    const targetList =
      targetLiquidations && targetLiquidations.length > 0
        ? targetLiquidations
        : selectedLiquidaciones;
    const exportDataset = buildOdooAccountingDataset(
      targetList,
      consultores,
      odooConfig,
      resolvedCatalogs,
      permissionRecords,
      { expandEmployeeSplitsForDownload: true }
    );
    if (exportDataset.expenseRows.length === 0) return;
    const exportSlug =
      targetList.length === 1 && targetLiquidations
        ? buildSingleLiquidationSlug(targetList[0])
        : batchLabel;
    try {
      const filename = exportViaticosOdooCsv(exportDataset, mode, exportSlug);
      if (mode === 'gastos') {
        registerDownloadAndTriggerAlert(
          targetList,
          'CSV Carga Odoo (Hoja 1)',
          filename
        );
      }
      onNotify(
        'success',
        mode === 'gastos'
          ? `CSV Carga Odoo (Hoja 1 · Plantilla GT S-44) descargado: ${filename} (${targetList.length} liquidación(es) marcada(s) como CONTABILIZADAS).`
          : `CSV Consolidado de Facturas descargado: ${filename}`
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Error al exportar CSV.');
    }
  };

  const handleExportContabilidadPdf = async () => {
    if (dataset.expenseRows.length === 0) return;
    setIsExportingPdf(true);
    try {
      const filename = await exportViaticosContabilidadPdf(dataset, odooConfig, batchLabel);
      onNotify('success', `Reporte PDF de Contabilidad descargado: ${filename}`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Error generando el reporte PDF contable.');
    } finally {
      setIsExportingPdf(false);
    }
  };

  const handleSaveCostCenterEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCC) return;
    const matchedCC = findMatchingCostCenterEntry(
      editingCC.centroCosto,
      editingCC.odooAnalyticDistribution,
      resolvedCatalogs.costCenters
    );
    onAssignConsultorCostCenter({
      ...editingCC,
      centroCosto: matchedCC?.cuentaAnalitica || editingCC.centroCosto.trim(),
      odooAnalyticDistribution:
        editingCC.odooAnalyticDistribution?.trim() ||
        matchedCC?.analyticDistribution,
      odooEmployeeName: editingCC.odooEmployeeName?.trim().toUpperCase(),
    });
    setEditingCC(null);
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* 1. Executive Header + Odoo Export Toolbar */}
      <section className="bg-white rounded-2xl border border-stone-200/90 p-3.5 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5">
        <div className="min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider text-teal-700">
            Contabilidad Odoo
          </div>
          <h2 className="text-base sm:text-lg font-bold text-zinc-900 mt-0.5">
            Consolidado y Centros de Costo
          </h2>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 shrink-0">
          {permissions.canOperate && onOpenOdooPost && (
            <button
              type="button"
              onClick={() => onOpenOdooPost(selectedLiquidaciones)}
              disabled={dataset.hrExpenseRows.length === 0}
              title="Enviar esta carga plana (hr.expense) directamente al módulo de Gastos de Odoo"
              className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 text-xs font-extrabold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Server className="w-4 h-4 text-emerald-200" />
              <span>Contabilizar en Odoo (API)</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              void handleExportOdooExcel();
            }}
            disabled={dataset.expenseRows.length === 0 || isExportingExcel}
            className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 text-xs font-bold text-white bg-[#141820] hover:bg-zinc-800 disabled:opacity-50 rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
            <span>
              {isExportingExcel ? 'Generando Excel...' : 'Descargar Excel Odoo (.xlsx)'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleExportOdooCsv('gastos')}
            disabled={dataset.hrExpenseRows.length === 0}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-semibold text-zinc-800 bg-white hover:bg-stone-50 border border-stone-200 disabled:opacity-50 rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="CSV Hoja 1 exacto para importación en Odoo (Plantilla Gastos GT S-44)"
          >
            <Download className="w-3.5 h-3.5 text-teal-700" />
            <span>CSV Carga Odoo</span>
          </button>

          <button
            type="button"
            onClick={() => handleExportOdooCsv('facturas')}
            disabled={dataset.expenseRows.length === 0}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 disabled:opacity-50 rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="CSV plano consolidado con todas las facturas y centros de costo"
          >
            <Download className="w-3.5 h-3.5 text-emerald-700" />
            <span>CSV Facturas</span>
          </button>

          <button
            type="button"
            onClick={handleExportContabilidadPdf}
            disabled={dataset.expenseRows.length === 0 || isExportingPdf}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-50 border border-stone-200 disabled:opacity-50 rounded-xl transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="Descargar reporte PDF resumido para archivo contable"
          >
            <FileText className="w-3.5 h-3.5 text-rose-700" />
            <span>{isExportingPdf ? 'Generando PDF...' : 'PDF Resumen'}</span>
          </button>
        </div>
      </section>

      {/* 1B. Alerta de Contabilizado tras descarga */}
      {accountingDownloadAlert && (
        <section
          role="alert"
          className={`rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-xs ${
            accountingDownloadAlert.variant === 'warning'
              ? 'bg-amber-50 border-amber-300 text-amber-950'
              : 'bg-emerald-50 border-emerald-300 text-emerald-950'
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                accountingDownloadAlert.variant === 'warning'
                  ? 'bg-amber-200/80 text-amber-900'
                  : 'bg-emerald-200/80 text-emerald-900'
              }`}
            >
              {accountingDownloadAlert.variant === 'warning' ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <BadgeCheck className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider">
                  {accountingDownloadAlert.variant === 'warning'
                    ? 'Alerta de Contabilizado (Ya descargado previamente)'
                    : 'Alerta de Contabilizado'}
                </span>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-white/80 border border-current/15 font-semibold">
                  {accountingDownloadAlert.formatLabel}
                </span>
              </div>
              <p className="text-xs">
                {accountingDownloadAlert.variant === 'warning' ? (
                  <>
                    <strong>{accountingDownloadAlert.alreadyCount}</strong> de{' '}
                    <strong>{accountingDownloadAlert.exportedCount}</strong> ya estaban contabilizadas (
                    <strong>{accountingDownloadAlert.summaryLabel}</strong>). Revisa en Odoo para evitar duplicados.
                  </>
                ) : (
                  <>
                    <strong>{accountingDownloadAlert.filename}</strong> ·{' '}
                    <strong>{accountingDownloadAlert.exportedCount}</strong> marcada(s) como Contabilizado (
                    <strong>{accountingDownloadAlert.summaryLabel}</strong>).
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {contabilizadoCounts.pendientes > 0 &&
              contabilizadoFilter !== 'pendientes' && (
                <button
                  type="button"
                  onClick={() => setContabilizadoFilter('pendientes')}
                  className="px-3 py-1.5 text-xs font-bold rounded-xl bg-white hover:bg-stone-50 border border-current/20 text-zinc-900 cursor-pointer whitespace-nowrap shrink-0"
                >
                  Ver solo pendientes ({contabilizadoCounts.pendientes})
                </button>
              )}
            <button
              type="button"
              onClick={() => setAccountingDownloadAlert(null)}
              aria-label="Cerrar alerta de contabilizado"
              className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </section>
      )}

      {/* 4. Missing Cost Center Warning Strip (with 1-click inline assignment) */}
      {dataset.missingCostCenterConsultores.length > 0 && (
        <div className="px-4 py-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">
                {dataset.missingCostCenterConsultores.length}{' '}
                {dataset.missingCostCenterConsultores.length === 1
                  ? 'consultor en este lote no tiene Centro de Costo asignado'
                  : 'consultores en este lote no tienen Centro de Costo asignado'}
                :
              </span>{' '}
              <span>
                {dataset.missingCostCenterConsultores
                  .map((m) => m.consultorNombre)
                  .join(', ')}
                .
              </span>
            </div>
          </div>
          {permissions.canOperate && (
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {dataset.missingCostCenterConsultores.slice(0, 3).map((m) => (
                <button
                  key={m.consultorEmail || m.consultorId}
                  type="button"
                  onClick={() =>
                    setEditingCC({
                      consultorId: m.consultorId,
                      consultorNombre: m.consultorNombre,
                      consultorEmail: m.consultorEmail,
                      empresa: m.empresa,
                      centroCosto: '',
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-amber-950 bg-white hover:bg-amber-100 border border-amber-300 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <Pencil className="w-3 h-3" />
                  <span>Asignar C.C. ({m.consultorNombre.split(' ')[0]})</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4B. Persistent Alert Strip if current batch includes already-contabilized liquidations */}
      {alreadyContabilizedInBatch.length > 0 &&
        contabilizadoFilter === 'ALL' &&
        !accountingDownloadAlert && (
          <div className="px-4 py-2.5 rounded-2xl bg-emerald-50/90 border border-emerald-200 text-emerald-950 text-xs flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <BadgeCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>
                <strong>{alreadyContabilizedInBatch.length}</strong> ya marcadas como{' '}
                <strong>Contabilizadas</strong>.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setContabilizadoFilter('pendientes')}
              className="px-2.5 py-1 text-[11px] font-bold text-emerald-900 bg-white hover:bg-emerald-100 border border-emerald-300 rounded-lg cursor-pointer whitespace-nowrap"
            >
              Ocultar contabilizadas (ver {contabilizadoCounts.pendientes} pendientes)
            </button>
          </div>
        )}

      {/* 5. Filter Toolbar & Sub-View Navigation */}
      <section className="bg-white rounded-2xl border border-stone-200/90 p-3 sm:p-3.5 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          {/* Sub-Tab Switcher */}
          <div className="flex flex-wrap items-center bg-stone-100 p-1 rounded-xl border border-stone-200/70 w-full lg:w-auto gap-0.5">
            <button
              type="button"
              onClick={() => setSubTab('carga_odoo')}
              className={`min-h-[40px] lg:min-h-0 px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                subTab === 'carga_odoo'
                  ? 'bg-white text-zinc-900 shadow-2xs'
                  : 'text-stone-600 hover:text-zinc-900'
              }`}
            >
              Carga Odoo Hoja 1 ({dataset.hrExpenseRows.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('facturas')}
              className={`min-h-[40px] lg:min-h-0 px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                subTab === 'facturas'
                  ? 'bg-white text-zinc-900 shadow-2xs'
                  : 'text-stone-600 hover:text-zinc-900'
              }`}
            >
              Facturas ({dataset.expenseRows.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('centros')}
              className={`min-h-[40px] lg:min-h-0 px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                subTab === 'centros'
                  ? 'bg-white text-zinc-900 shadow-2xs'
                  : 'text-stone-600 hover:text-zinc-900'
              }`}
            >
              Lote y C.C. ({selectedLiquidaciones.length})
            </button>
          </div>

          {/* Search */}
          <div className="relative w-full lg:w-64">
            <Search className="w-4 h-4 lg:w-3.5 lg:h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar proveedor, NIT, consultor, C.C..."
              className="w-full min-h-[44px] lg:min-h-0 pl-9 lg:pl-8 pr-8 py-2 lg:py-1.5 text-base lg:text-xs rounded-xl border border-stone-200 bg-stone-50 focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-teal-700/25 focus:border-teal-700"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Limpiar búsqueda"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-zinc-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Multi-Liquidador Primary Filter Row */}
        {(() => {
          const secondaryActiveCount =
            (statusFilter !== 'ALL' ? 1 : 0) +
            (currencyFilter !== 'ALL' ? 1 : 0) +
            (costCenterFilter !== 'ALL' ? 1 : 0) +
            (companyFilter !== 'ALL' ? 1 : 0);

          return (
            <>
              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 pt-2 border-t border-stone-100">
                {/* Contabilizado Quick Filter */}
                <div
                  role="group"
                  aria-label="Filtrar por estado de contabilización"
                  className="col-span-2 sm:col-span-1 inline-flex items-center bg-stone-100 p-0.5 rounded-xl border border-stone-200 gap-0.5"
                >
                  <button
                    type="button"
                    onClick={() => setContabilizadoFilter('ALL')}
                    className={`px-2.5 py-1.5 text-[11px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      contabilizadoFilter === 'ALL'
                        ? 'bg-white text-zinc-900 shadow-2xs'
                        : 'text-stone-600 hover:text-zinc-900'
                    }`}
                  >
                    Todas ({contabilizadoCounts.total})
                  </button>
                  <button
                    type="button"
                    onClick={() => setContabilizadoFilter('pendientes')}
                    className={`px-2.5 py-1.5 text-[11px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      contabilizadoFilter === 'pendientes'
                        ? 'bg-amber-100 text-amber-950 shadow-2xs'
                        : 'text-stone-600 hover:text-zinc-900'
                    }`}
                  >
                    Pendientes ({contabilizadoCounts.pendientes})
                  </button>
                  <button
                    type="button"
                    onClick={() => setContabilizadoFilter('contabilizadas')}
                    className={`px-2.5 py-1.5 text-[11px] font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                      contabilizadoFilter === 'contabilizadas'
                        ? 'bg-emerald-100 text-emerald-950 shadow-2xs'
                        : 'text-stone-600 hover:text-zinc-900'
                    }`}
                  >
                    <BadgeCheck className="w-3 h-3" />
                    <span>Contabilizadas ({contabilizadoCounts.contabilizadas})</span>
                  </button>
                </div>

                <div className="inline-flex items-center gap-1.5 bg-white border border-stone-200 rounded-xl px-2.5 min-h-[40px] lg:min-h-0 lg:py-1.5 col-span-2 sm:col-span-1">
                  <Users className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                  <select
                    value={consultorFilter}
                    aria-label="Filtrar por consultor o liquidador"
                    onChange={(e) => setConsultorFilter(e.target.value)}
                    className="w-full text-sm lg:text-xs font-semibold text-zinc-700 bg-transparent focus:outline-hidden cursor-pointer sm:max-w-[200px]"
                  >
                    <option value="ALL">Consultor: Todos</option>
                    {filterOptions.consultores.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="inline-flex items-center gap-1.5 bg-white border border-stone-200 rounded-xl px-2.5 min-h-[40px] lg:min-h-0 lg:py-1.5">
                  <Calendar className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                  <select
                    value={weekFilter}
                    aria-label="Filtrar por semana"
                    onChange={(e) => setWeekFilter(e.target.value)}
                    className="w-full text-sm lg:text-xs font-semibold text-zinc-700 bg-transparent focus:outline-hidden cursor-pointer"
                  >
                    <option value="ALL">Semana: Todas</option>
                    {filterOptions.weeks.map((w) => (
                      <option key={w} value={w}>
                        Semana #{w}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => setShowMoreFilters((v) => !v)}
                  className={`inline-flex items-center justify-center gap-1.5 px-2.5 min-h-[40px] lg:min-h-0 lg:py-1.5 text-xs font-semibold rounded-xl border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    showMoreFilters || secondaryActiveCount > 0
                      ? 'bg-teal-50 text-teal-900 border-teal-200'
                      : 'bg-white text-stone-600 border-stone-200 hover:bg-stone-50'
                  }`}
                >
                  <Filter className="w-3.5 h-3.5 text-teal-700" />
                  <span>
                    Más filtros{secondaryActiveCount > 0 ? ` (${secondaryActiveCount})` : ''}
                  </span>
                  {showMoreFilters ? (
                    <ChevronUp className="w-3.5 h-3.5 text-stone-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-stone-400" />
                  )}
                </button>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setStatusFilter('ALL');
                      setContabilizadoFilter('ALL');
                      setWeekFilter('ALL');
                      setConsultorFilter('ALL');
                      setCostCenterFilter('ALL');
                      setCompanyFilter('ALL');
                      setCurrencyFilter('ALL');
                      setSearchQuery('');
                    }}
                    className="col-span-2 sm:col-span-1 min-h-[36px] lg:min-h-0 text-xs font-semibold text-teal-700 hover:text-teal-900 px-2 py-1 cursor-pointer whitespace-nowrap shrink-0 text-left sm:text-center"
                  >
                    Limpiar filtros
                  </button>
                )}
              </div>

              {/* Secondary Collapsible Filters Drawer */}
              {(showMoreFilters || secondaryActiveCount > 0) && (
                <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 pt-2 border-t border-stone-100">
                  <select
                    value={statusFilter}
                    aria-label="Filtrar por estado de liquidación"
                    onChange={(e) => setStatusFilter(e.target.value as StatusScopeFilter)}
                    className="min-h-[40px] lg:min-h-0 text-sm lg:text-xs font-semibold text-zinc-700 bg-white border border-stone-200 rounded-xl px-2.5 py-1.5 cursor-pointer"
                  >
                    <option value="ALL">Todos los estados</option>
                    <option value="CLOSED_AND_SENT">Solo Cerradas y Enviadas</option>
                    <option value="cerrada">Solo Cerradas</option>
                    <option value="enviada">Solo Enviadas</option>
                    <option value="borrador">Solo Abiertas (Borrador)</option>
                  </select>

                  <div className="inline-flex items-center gap-1.5 bg-white border border-stone-200 rounded-xl px-2.5 min-h-[40px] lg:min-h-0 lg:py-1.5">
                    <Coins className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                    <select
                      value={currencyFilter}
                      aria-label="Filtrar por moneda"
                      onChange={(e) =>
                        setCurrencyFilter(e.target.value as 'ALL' | ViaticoCurrency)
                      }
                      className="w-full text-sm lg:text-xs font-semibold text-zinc-700 bg-transparent focus:outline-hidden cursor-pointer"
                    >
                      <option value="ALL">Todas las monedas</option>
                      {filterOptions.currencies.map((cur) => (
                        <option key={cur} value={cur}>
                          {cur} ({CURRENCY_SYMBOLS[cur]})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="inline-flex items-center gap-1.5 bg-white border border-stone-200 rounded-xl px-2.5 min-h-[40px] lg:min-h-0 lg:py-1.5">
                    <Layers className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                    <select
                      value={costCenterFilter}
                      aria-label="Filtrar por centro de costo"
                      onChange={(e) => setCostCenterFilter(e.target.value)}
                      className="w-full text-sm lg:text-xs font-semibold text-zinc-700 bg-transparent focus:outline-hidden cursor-pointer sm:max-w-[200px]"
                    >
                      <option value="ALL">Todos los Centros de Costo</option>
                      <option value="__UNASSIGNED__">Sin Centro de Costo</option>
                      {costCenterSuggestions.map((cc) => (
                        <option key={cc} value={cc}>
                          {cc}
                        </option>
                      ))}
                    </select>
                  </div>

                  {filterOptions.companies.length > 1 && (
                    <div className="inline-flex items-center gap-1.5 bg-white border border-stone-200 rounded-xl px-2.5 min-h-[40px] lg:min-h-0 lg:py-1.5">
                      <Building2 className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                      <select
                        value={companyFilter}
                        aria-label="Filtrar por sociedad"
                        onChange={(e) => setCompanyFilter(e.target.value)}
                        className="w-full text-sm lg:text-xs font-semibold text-zinc-700 bg-transparent focus:outline-hidden cursor-pointer sm:max-w-[170px]"
                      >
                        <option value="ALL">Todas las sociedades</option>
                        {filterOptions.companies.map((comp) => (
                          <option key={comp} value={comp}>
                            {comp}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </>
          );
        })()}
      </section>

      {/* 6.0 SUB-TAB 0: CARGA ODOO HOJA 1 (FORMATO PLANTILLA GASTOS GT S-44) */}
      {subTab === 'carga_odoo' && (
        <section className="bg-white rounded-2xl border border-stone-200/90 overflow-clip">
          <div className="px-4 sm:px-5 py-3 border-b border-stone-100 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <span className="font-bold text-zinc-900">
                Hoja 1 Odoo (hr.expense) —{' '}
                {groupByLiquidation
                  ? `${filteredLiquidaciones.length} liq. · ${dataset.hrExpenseRows.length} líneas`
                  : `${dataset.hrExpenseRows.length} líneas`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setGroupByLiquidation((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-bold rounded-xl border cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                  groupByLiquidation
                    ? 'bg-[#141820] text-white border-[#141820]'
                    : 'bg-white text-zinc-700 border-stone-300 hover:bg-stone-50'
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>
                  {groupByLiquidation ? 'Agrupado por liquidación' : 'Agrupar por liquidación'}
                </span>
              </button>

              {groupByLiquidation && filteredLiquidaciones.length > 1 && (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={expandAllLiquidations}
                    className="px-2.5 py-1.5 text-[11px] font-semibold text-stone-600 hover:text-zinc-900 bg-stone-100 hover:bg-stone-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Expandir
                  </button>
                  <button
                    type="button"
                    onClick={collapseAllLiquidations}
                    className="px-2.5 py-1.5 text-[11px] font-semibold text-stone-600 hover:text-zinc-900 bg-stone-100 hover:bg-stone-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Colapsar
                  </button>
                </div>
              )}
            </div>
          </div>

          {groupByLiquidation ? (
            <div className="p-3 sm:p-4 space-y-3 bg-stone-50/70">
              {groupedLiquidations.length === 0 ? (
                <div className="py-12 text-center text-xs text-stone-500 bg-white rounded-xl border border-stone-200">
                  No hay liquidaciones para mostrar con los filtros actuales.
                </div>
              ) : (
                groupedLiquidations.map(({ liq, resolvedCC, dataset: liqDataset }) => {
                  const isIncluded = !excludedLiqIds.has(liq.id);
                  const isCollapsed = collapsedLiqIds.has(liq.id);
                  const isContab = Boolean(liq.contabilizada);
                  const contabDateLabel = liq.contabilizadaAtIso
                    ? new Date(liq.contabilizadaAtIso).toLocaleDateString('es-GT', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                      })
                    : '';

                  return (
                    <div
                      key={liq.id}
                      className={`rounded-2xl border overflow-clip bg-white transition-all ${
                        isContab
                          ? 'border-emerald-300/90'
                          : isIncluded
                          ? 'border-stone-200'
                          : 'border-stone-200 opacity-70'
                      }`}
                    >
                      {/* Liquidation Group Header */}
                      <div
                        className={`px-3.5 sm:px-4 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border-b ${
                          isContab
                            ? 'bg-emerald-50/75 border-emerald-200/80'
                            : 'bg-stone-50/90 border-stone-200/80'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={isIncluded}
                            onChange={() => toggleLiquidationSelection(liq.id)}
                            aria-label={`Incluir liquidación ${liq.lineaLiquidacion}`}
                            title="Incluir o excluir del lote consolidado"
                            className="mt-1 w-4 h-4 rounded border-stone-300 text-teal-700 cursor-pointer shrink-0"
                          />

                          <button
                            type="button"
                            onClick={() => toggleLiquidationCollapse(liq.id)}
                            aria-label={isCollapsed ? 'Expandir liquidación' : 'Colapsar liquidación'}
                            className="mt-0.5 p-1 rounded-lg text-stone-600 hover:bg-white/80 hover:text-zinc-900 cursor-pointer shrink-0"
                          >
                            {isCollapsed ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronUp className="w-4 h-4" />
                            )}
                          </button>

                          <div
                            onClick={() => toggleLiquidationCollapse(liq.id)}
                            className="min-w-0 cursor-pointer"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#141820] text-white font-mono text-[11px] font-bold">
                                Sem #{liq.semana || '-'}
                              </span>
                              <span className="text-sm font-bold text-zinc-900 break-words">
                                {liq.lineaLiquidacion || 'Liquidación de Viáticos'}
                              </span>

                              {isContab ? (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 border border-emerald-300 text-emerald-900 text-[11px] font-bold"
                                  title={
                                    liq.contabilizadaPorNombre
                                      ? `Contabilizado por ${liq.contabilizadaPorNombre}${contabDateLabel ? ` el ${contabDateLabel}` : ''}`
                                      : 'Liquidación descargada y contabilizada'
                                  }
                                >
                                  <BadgeCheck className="w-3.5 h-3.5 text-emerald-700" />
                                  <span>
                                    Contabilizado
                                    {contabDateLabel ? ` · ${contabDateLabel}` : ''}
                                    {(liq.contabilizadaDescargasCount || 0) > 1
                                      ? ` (${liq.contabilizadaDescargasCount}x)`
                                      : ''}
                                  </span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100/90 border border-amber-200 text-amber-900 text-[11px] font-semibold">
                                  <Filter className="w-3 h-3 text-amber-700" />
                                  <span>Pendiente</span>
                                </span>
                              )}

                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                                  liq.estado === 'enviada'
                                    ? 'bg-emerald-100 text-emerald-900'
                                    : liq.estado === 'cerrada'
                                    ? 'bg-teal-100 text-teal-900'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {liq.estado === 'enviada'
                                  ? 'Enviada'
                                  : liq.estado === 'cerrada'
                                  ? 'Cerrada'
                                  : 'Abierta'}
                              </span>
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-stone-600">
                              <span className="font-semibold text-zinc-800">
                                {liq.consultorNombre}
                              </span>
                              <span>· {liq.empresa}</span>
                              <span
                                className={
                                  resolvedCC ? 'font-mono text-teal-700' : 'text-amber-700 italic'
                                }
                              >
                                · C.C.: {resolvedCC || 'Sin asignar'}
                              </span>
                              <span>
                                · {liq.items.length} fact. ({liqDataset.hrExpenseRows.length} líneas Odoo)
                              </span>
                              <span className="font-mono font-bold text-zinc-900">
                                · {formatViaticoAmount(liq.totalLiquidacion, liq.monedaBase, true)}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Per-liquidation quick Odoo export + contabilizado toggle */}
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {permissions.canOperate && onOpenOdooPost && (
                            <button
                              type="button"
                              onClick={() => onOpenOdooPost([liq])}
                              disabled={liqDataset.hrExpenseRows.length === 0}
                              title="Contabilizar esta liquidación directamente en el módulo de Gastos de Odoo (hr.expense)"
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                            >
                              <Server className="w-3.5 h-3.5 text-emerald-200" />
                              <span>
                                {liq.odooSyncStatus === 'contabilizado_api'
                                  ? 'Odoo API ✓'
                                  : 'Contabilizar Odoo'}
                              </span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              void handleExportOdooExcel([liq]);
                            }}
                            disabled={liqDataset.hrExpenseRows.length === 0 || isExportingExcel}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold text-white bg-[#141820] hover:bg-zinc-800 disabled:opacity-45 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                            title="Descargar Excel Odoo (.xlsx) solo de esta liquidación y marcar como Contabilizado"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Excel Odoo</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleExportOdooCsv('gastos', [liq])}
                            disabled={liqDataset.hrExpenseRows.length === 0}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-zinc-800 bg-white hover:bg-teal-50 border border-stone-200 disabled:opacity-45 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                            title="Descargar CSV Hoja 1 Odoo solo de esta liquidación y marcar como Contabilizado"
                          >
                            <Download className="w-3.5 h-3.5 text-teal-700" />
                            <span>CSV Odoo</span>
                          </button>

                          {permissions.canOperate && onMarkLiquidationsContabilizadas && (
                            <button
                              type="button"
                              onClick={() => {
                                onMarkLiquidationsContabilizadas([liq.id], !isContab);
                                onNotify(
                                  isContab ? 'info' : 'success',
                                  isContab
                                    ? `Liquidación "${liq.lineaLiquidacion}" marcada nuevamente como Pendiente.`
                                    : `Liquidación "${liq.lineaLiquidacion}" marcada como Contabilizada.`
                                );
                              }}
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border cursor-pointer whitespace-nowrap shrink-0 ${
                                isContab
                                  ? 'bg-white text-stone-600 hover:text-zinc-900 border-stone-300'
                                  : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border-emerald-200'
                              }`}
                              title={
                                isContab
                                  ? 'Revertir a Pendiente de contabilizar'
                                  : 'Marcar manualmente como Contabilizada'
                              }
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>{isContab ? 'Desmarcar' : 'Marcar contab.'}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Liquidation Expense Lines */}
                      {!isCollapsed && (
                        <StickyHorizontalScrollContainer>
                          <table className="w-full text-left border-collapse text-xs min-w-[2140px]">
                            <thead>
                              <OdooCargaTableHeaderRow />
                            </thead>
                            <tbody className="divide-y divide-stone-100">
                              {liqDataset.hrExpenseRows.length === 0 ? (
                                <tr>
                                  <td colSpan={19} className="py-6 text-center text-stone-400">
                                    Esta liquidación aún no tiene comprobantes registrados.
                                  </td>
                                </tr>
                              ) : (
                                liqDataset.hrExpenseRows.map((row) => (
                                  <OdooCargaExpenseRow
                                    key={row.rowKey}
                                    row={row}
                                    resolvedCatalogs={resolvedCatalogs}
                                    canOperate={
                                      permissions.canOperate && Boolean(onUpdateExpenseItemOdoo)
                                    }
                                    onUpdateExpenseItemOdoo={onUpdateExpenseItemOdoo}
                                  />
                                ))
                              )}
                            </tbody>
                          </table>
                        </StickyHorizontalScrollContainer>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <StickyHorizontalScrollContainer>
              <table className="w-full text-left border-collapse text-xs min-w-[2140px]">
                <thead>
                  <OdooCargaTableHeaderRow />
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {dataset.hrExpenseRows.length === 0 ? (
                    <tr>
                      <td colSpan={19} className="py-12 text-center text-stone-500">
                        No hay líneas de gasto para exportar con los filtros actuales.
                      </td>
                    </tr>
                  ) : (
                    dataset.hrExpenseRows.map((row) => (
                      <OdooCargaExpenseRow
                        key={row.rowKey}
                        row={row}
                        resolvedCatalogs={resolvedCatalogs}
                        canOperate={permissions.canOperate && Boolean(onUpdateExpenseItemOdoo)}
                        onUpdateExpenseItemOdoo={onUpdateExpenseItemOdoo}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </StickyHorizontalScrollContainer>
          )}
        </section>
      )}

      {/* 6A. SUB-TAB 1: CONSOLIDADO DE FACTURAS (TODOS LOS LIQUIDADORES) */}
      {subTab === 'facturas' && (
        <section className="bg-white rounded-2xl border border-stone-200/90 overflow-clip">
          <div className="px-4 sm:px-5 py-3 border-b border-stone-100 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-zinc-900">
              Detalle Consolidado de Gastos (
              {groupByLiquidation
                ? `${filteredLiquidaciones.length} liquidación(es) · ${dataset.expenseRows.length} comprobantes seleccionados`
                : `${dataset.expenseRows.length} comprobantes`}
              )
            </span>
            <button
              type="button"
              onClick={() => setGroupByLiquidation((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-bold rounded-xl border cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
                groupByLiquidation
                  ? 'bg-[#141820] text-white border-[#141820]'
                  : 'bg-white text-zinc-700 border-stone-300 hover:bg-stone-50'
              }`}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>
                {groupByLiquidation ? 'Agrupado por liquidación' : 'Agrupar por liquidación'}
              </span>
            </button>
          </div>

          {groupByLiquidation ? (
            <div className="p-3 sm:p-4 space-y-3 bg-stone-50/70">
              {groupedLiquidations.length === 0 ? (
                <div className="py-12 px-5 text-center text-sm text-stone-500 bg-white rounded-xl border border-stone-200">
                  No hay liquidaciones para mostrar con los filtros actuales.
                </div>
              ) : (
                groupedLiquidations.map(({ liq, resolvedCC, dataset: liqDataset }) => {
                  const isCollapsed = collapsedLiqIds.has(liq.id);
                  const isContab = Boolean(liq.contabilizada);
                  return (
                    <div
                      key={liq.id}
                      className={`rounded-2xl border overflow-clip bg-white ${
                        isContab ? 'border-emerald-300/90' : 'border-stone-200'
                      }`}
                    >
                      <div
                        className={`px-3.5 sm:px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 border-b ${
                          isContab
                            ? 'bg-emerald-50/75 border-emerald-200/80'
                            : 'bg-stone-50/90 border-stone-200/80'
                        }`}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => toggleLiquidationCollapse(liq.id)}
                            aria-label={isCollapsed ? 'Expandir liquidación' : 'Colapsar liquidación'}
                            className="mt-0.5 p-1 rounded-lg text-stone-600 hover:bg-white/80 cursor-pointer shrink-0"
                          >
                            {isCollapsed ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronUp className="w-4 h-4" />
                            )}
                          </button>
                          <div
                            onClick={() => toggleLiquidationCollapse(liq.id)}
                            className="min-w-0 cursor-pointer"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="px-2 py-0.5 rounded-md bg-[#141820] text-white font-mono text-[11px] font-bold">
                                Sem #{liq.semana || '-'}
                              </span>
                              <span className="text-sm font-bold text-zinc-900">
                                {liq.lineaLiquidacion || 'Liquidación de Viáticos'}
                              </span>
                              {isContab ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 border border-emerald-300 text-emerald-900 text-[11px] font-bold">
                                  <BadgeCheck className="w-3.5 h-3.5 text-emerald-700" />
                                  <span>Contabilizado</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100/90 border border-amber-200 text-amber-900 text-[11px] font-semibold">
                                  <span>Pendiente</span>
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-stone-600 flex flex-wrap gap-x-2.5">
                              <span className="font-semibold text-zinc-800">
                                {liq.consultorNombre}
                              </span>
                              <span>· {liq.empresa}</span>
                              <span>· C.C.: {resolvedCC || 'Sin asignar'}</span>
                              <span>· {liqDataset.expenseRows.length} comprobantes</span>
                              <span className="font-mono font-bold text-zinc-900">
                                · {formatViaticoAmount(liq.totalLiquidacion, liq.monedaBase, true)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {permissions.canOperate && onOpenOdooPost && (
                            <button
                              type="button"
                              onClick={() => onOpenOdooPost([liq])}
                              disabled={liqDataset.hrExpenseRows.length === 0}
                              title="Contabilizar esta liquidación en el módulo de Gastos de Odoo"
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                            >
                              <Server className="w-3.5 h-3.5 text-emerald-200" />
                              <span>Contabilizar Odoo</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              void handleExportOdooExcel([liq]);
                            }}
                            disabled={liqDataset.hrExpenseRows.length === 0 || isExportingExcel}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold text-white bg-[#141820] hover:bg-zinc-800 disabled:opacity-45 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Excel Odoo</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportOdooCsv('gastos', [liq])}
                            disabled={liqDataset.hrExpenseRows.length === 0}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-zinc-800 bg-white hover:bg-teal-50 border border-stone-200 disabled:opacity-45 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <Download className="w-3.5 h-3.5 text-teal-700" />
                            <span>CSV Odoo</span>
                          </button>
                        </div>
                      </div>

                      {!isCollapsed && (
                        <StickyHorizontalScrollContainer>
                          <table className="w-full text-left border-collapse text-xs min-w-[1160px]">
                            <thead>
                              <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-bold uppercase tracking-wider text-stone-500">
                                <th className="py-2.5 px-3">Fecha Doc.</th>
                                <th className="py-2.5 px-2.5">Doc / NIT</th>
                                <th className="py-2.5 px-3">Proveedor / Descripción</th>
                                <th className="py-2.5 px-3">Categoría / Cuenta Odoo</th>
                                <th className="py-2.5 px-2.5 text-right">Base Sin Imp.</th>
                                <th className="py-2.5 px-2.5 text-right">IVA / Imp.</th>
                                <th className="py-2.5 px-3 text-right">Total Reintegrar</th>
                                <th className="py-2.5 px-2.5 text-center">Soporte</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-stone-100">
                              {liqDataset.expenseRows.length === 0 ? (
                                <tr>
                                  <td colSpan={8} className="py-6 text-center text-stone-400">
                                    Sin comprobantes registrados en esta liquidación.
                                  </td>
                                </tr>
                              ) : (
                                liqDataset.expenseRows.map((row) => (
                                  <tr key={row.rowKey} className="hover:bg-stone-50/80">
                                    <td className="py-2.5 px-3 font-mono tabular-nums text-zinc-700 whitespace-nowrap">
                                      {row.fechaDoc || '—'}
                                    </td>
                                    <td className="py-2.5 px-2.5 font-mono text-zinc-700 whitespace-nowrap">
                                      <div>{row.documentoCompleto}</div>
                                      {row.nit && (
                                        <div className="text-[10px] text-stone-400">NIT {row.nit}</div>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-3">
                                      <div className="font-medium text-zinc-900 truncate max-w-[220px]">
                                        {row.proveedor}
                                      </div>
                                      {row.descripcionGasto && (
                                        <div className="text-[11px] text-stone-500 truncate max-w-[220px]">
                                          {row.descripcionGasto}
                                        </div>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-3">
                                      <div className="text-zinc-800 font-medium">{row.categoria}</div>
                                      <div className="text-[11px] font-mono text-teal-700">
                                        {row.cuentaGastoCodigo}{' '}
                                        <span className="font-sans text-stone-500">
                                          · {row.cuentaGastoNombre}
                                        </span>
                                      </div>
                                    </td>
                                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-zinc-700 whitespace-nowrap">
                                      {formatViaticoAmount(row.baseReintegrar)}
                                    </td>
                                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                                      {formatViaticoAmount(row.impuestoReintegrar)}
                                    </td>
                                    <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-zinc-900 whitespace-nowrap">
                                      {formatViaticoAmount(row.valorReintegrar, row.monedaBase, true)}
                                    </td>
                                    <td className="py-2.5 px-2.5 text-center whitespace-nowrap">
                                      {row.attachmentId ? (
                                        mediaMap[row.attachmentId] ? (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setReceiptLightbox({
                                                row,
                                                media: mediaMap[row.attachmentId!],
                                              })
                                            }
                                            className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded-lg cursor-pointer"
                                            title="Ver factura escaneada"
                                          >
                                            <Eye className="w-4 h-4" />
                                          </button>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              if (!row.attachmentId || !onLoadReceiptMedia) return;
                                              const loaded = await onLoadReceiptMedia(row.attachmentId);
                                              if (loaded) {
                                                setReceiptLightbox({ row, media: loaded });
                                              } else {
                                                onNotify(
                                                  'info',
                                                  `La factura "${row.attachmentName || row.documentoCompleto}" aún no está sincronizada en la nube.`
                                                );
                                              }
                                            }}
                                            className="p-1.5 text-teal-700 hover:bg-teal-50 rounded-lg cursor-pointer"
                                            title="Cargar factura escaneada"
                                          >
                                            <Eye className="w-4 h-4" />
                                          </button>
                                        )
                                      ) : (
                                        <span className="text-stone-300">—</span>
                                      )}
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </StickyHorizontalScrollContainer>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <>
              {/* Mobile Native Cards (< lg) */}
              <div className="lg:hidden divide-y divide-stone-200">
                {dataset.expenseRows.length === 0 ? (
                  <div className="py-10 px-5 text-center text-sm text-stone-500">
                    Sin facturas con los filtros actuales.
                  </div>
                ) : (
              dataset.expenseRows.map((row) => (
                <div key={row.rowKey} className="p-4 space-y-2.5 bg-white">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="text-[11px] font-mono text-stone-500 flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-teal-700">S{row.semana}</span>
                        <span>·</span>
                        <span>{row.fechaDoc || 'Sin fecha'}</span>
                        <span>·</span>
                        <span>{row.documentoCompleto}</span>
                      </div>
                      <h4 className="text-sm font-bold text-zinc-900 mt-0.5 break-words">
                        {row.proveedor}
                      </h4>
                      <div className="text-xs text-stone-600">
                        {row.consultorNombre} · {row.empresa}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-base font-extrabold font-mono tabular-nums text-zinc-900">
                        {formatViaticoAmount(row.valorReintegrar, row.monedaBase, true)}
                      </div>
                      {row.impuestoReintegrar > 0 && (
                        <div className="text-[11px] font-mono text-teal-700">
                          IVA {formatViaticoAmount(row.impuestoReintegrar)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="text-xs text-zinc-700 bg-stone-50 rounded-xl p-2.5 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-semibold text-zinc-900">
                        {row.categoria} ({row.cuentaGastoCodigo})
                      </span>
                      <span
                        className={`font-semibold ${
                          row.centroCosto ? 'text-zinc-700' : 'text-amber-700 italic'
                        }`}
                      >
                        {row.centroCosto || 'Sin C.C.'}
                      </span>
                    </div>
                    {row.descripcionGasto && (
                      <div className="text-[11px] text-stone-600">{row.descripcionGasto}</div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    {permissions.canOperate && (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingCC({
                            consultorId: row.consultorId,
                            consultorNombre: row.consultorNombre,
                            consultorEmail: row.consultorEmail,
                            empresa: row.empresa,
                            centroCosto: row.centroCosto,
                          })
                        }
                        className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold text-zinc-700 bg-stone-100 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>{row.centroCosto ? 'Editar C.C.' : 'Asignar C.C.'}</span>
                      </button>
                    )}

                    {row.attachmentId ? (
                      mediaMap[row.attachmentId] ? (
                        <button
                          type="button"
                          onClick={() =>
                            setReceiptLightbox({
                              row,
                              media: mediaMap[row.attachmentId!],
                            })
                          }
                          className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Ver Factura</span>
                        </button>
                      ) : loadingMediaIds?.has(row.attachmentId) ? (
                        <span className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs text-teal-700">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Cargando...</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={async () => {
                            if (!row.attachmentId || !onLoadReceiptMedia) return;
                            const loaded = await onLoadReceiptMedia(row.attachmentId);
                            if (loaded) {
                              setReceiptLightbox({ row, media: loaded });
                            } else {
                              onNotify(
                                'info',
                                `La factura "${row.attachmentName || row.documentoCompleto}" aún no está sincronizada en la nube.`
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-bold text-teal-800 bg-teal-50 border border-teal-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Cargar Factura</span>
                        </button>
                      )
                    ) : (
                      <span className="text-xs text-stone-400">Sin imagen</span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <StickyHorizontalScrollContainer className="hidden lg:block">
            <table className="w-full text-left border-collapse text-xs min-w-[1260px]">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-bold uppercase tracking-wider text-stone-500">
                  <th className="py-3 px-3">Consultor / Sociedad</th>
                  <th className="py-3 px-3">Centro de Costo</th>
                  <th className="py-3 px-2.5 text-center">Sem</th>
                  <th className="py-3 px-2.5 text-center">Fecha Doc.</th>
                  <th className="py-3 px-2.5">Doc / NIT</th>
                  <th className="py-3 px-3">Proveedor</th>
                  <th className="py-3 px-3">Categoría / Cuenta Odoo</th>
                  <th className="py-3 px-2.5 text-right">Base Sin Imp.</th>
                  <th className="py-3 px-2.5 text-right">IVA / Imp.</th>
                  <th className="py-3 px-3 text-right">Total Reintegrar</th>
                  <th className="py-3 px-2.5 text-center">Soporte</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {dataset.expenseRows.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-10 text-center text-stone-500">
                      Sin facturas con los filtros actuales.
                    </td>
                  </tr>
                ) : (
                  dataset.expenseRows.map((row) => (
                    <tr key={row.rowKey} className="hover:bg-stone-50/80 transition-colors">
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-zinc-900 truncate max-w-[180px]">
                          {row.consultorNombre}
                        </div>
                        <div className="text-[11px] text-stone-500 truncate max-w-[180px]">
                          {row.empresa}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`font-semibold truncate max-w-[170px] ${
                              row.centroCosto ? 'text-zinc-900' : 'text-amber-700 italic'
                            }`}
                          >
                            {row.centroCosto || 'Sin asignar'}
                          </span>
                          {permissions.canOperate && (
                            <button
                              type="button"
                              onClick={() =>
                                setEditingCC({
                                  consultorId: row.consultorId,
                                  consultorNombre: row.consultorNombre,
                                  consultorEmail: row.consultorEmail,
                                  empresa: row.empresa,
                                  centroCosto: row.centroCosto,
                                })
                              }
                              title="Asignar o editar Centro de Costo de este consultor"
                              className="p-1 text-stone-400 hover:text-teal-700 hover:bg-stone-100 rounded cursor-pointer shrink-0"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5 text-center font-mono font-semibold text-teal-700 tabular-nums whitespace-nowrap">
                        S{row.semana}
                      </td>
                      <td className="py-2.5 px-2.5 text-center font-mono tabular-nums text-zinc-700 whitespace-nowrap">
                        {row.fechaDoc || '—'}
                      </td>
                      <td className="py-2.5 px-2.5 font-mono text-zinc-700 whitespace-nowrap">
                        <div>{row.documentoCompleto}</div>
                        {row.nit && (
                          <div className="text-[10px] text-stone-400">NIT {row.nit}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-zinc-900 truncate max-w-[200px]">
                          {row.proveedor}
                        </div>
                        {row.descripcionGasto && (
                          <div className="text-[11px] text-stone-500 truncate max-w-[200px]">
                            {row.descripcionGasto}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="text-zinc-800 font-medium">{row.categoria}</div>
                        <div className="text-[11px] font-mono text-teal-700">
                          {row.cuentaGastoCodigo}{' '}
                          <span className="font-sans text-stone-500">
                            · {row.cuentaGastoNombre}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-zinc-700 whitespace-nowrap">
                        {formatViaticoAmount(row.baseReintegrar)}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={
                            row.impuestoReintegrar > 0
                              ? 'text-teal-700 font-semibold'
                              : 'text-stone-400'
                          }
                        >
                          {formatViaticoAmount(row.impuestoReintegrar)}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-zinc-900 whitespace-nowrap">
                        {formatViaticoAmount(row.valorReintegrar, row.monedaBase, true)}
                      </td>
                      <td className="py-2.5 px-2.5 text-center whitespace-nowrap">
                        {row.attachmentId ? (
                          mediaMap[row.attachmentId] ? (
                            <button
                              type="button"
                              onClick={() =>
                                setReceiptLightbox({
                                  row,
                                  media: mediaMap[row.attachmentId!],
                                })
                              }
                              title={`Ver factura escaneada: ${mediaMap[row.attachmentId].fileName}`}
                              className="p-1.5 text-emerald-700 hover:bg-emerald-50 rounded-lg transition-colors cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          ) : loadingMediaIds?.has(row.attachmentId) ? (
                            <span
                              title="Descargando factura escaneada..."
                              className="p-1.5 text-teal-700 inline-flex"
                            >
                              <Loader2 className="w-4 h-4 animate-spin" />
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={async () => {
                                if (!row.attachmentId || !onLoadReceiptMedia) return;
                                const loaded = await onLoadReceiptMedia(row.attachmentId);
                                if (loaded) {
                                  setReceiptLightbox({ row, media: loaded });
                                } else {
                                  onNotify(
                                    'info',
                                    `La factura "${row.attachmentName || row.documentoCompleto}" aún no está sincronizada en la nube desde el equipo del liquidador.`
                                  );
                                }
                              }}
                              title={`Cargar y ver factura escaneada: ${row.attachmentName || row.documentoCompleto}`}
                              className="p-1.5 text-teal-700 hover:bg-teal-50 rounded-lg transition-colors cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          )
                        ) : (
                          <span className="text-stone-300">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </StickyHorizontalScrollContainer>
            </>
          )}
        </section>
      )}

      {/* 6C. SUB-TAB 3: RESUMEN POR CENTRO DE COSTO + SELECCIÓN DE LOTE DE LIQUIDACIONES */}
      {subTab === 'centros' && (
        <div className="space-y-5">
          {/* Cost Center Distribution Table */}
          <section className="bg-white rounded-2xl border border-stone-200/90 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-stone-100">
              <h3 className="text-sm font-bold text-zinc-900">
                Distribución Analítica por Centro de Costo
              </h3>
            </div>
            {/* Mobile Cards for Cost Centers (< lg) */}
            <div className="lg:hidden divide-y divide-stone-200">
              {dataset.costCenterSummary.length === 0 ? (
                <div className="py-10 px-5 text-center text-sm text-stone-500">
                  Sin datos para agrupar por Centro de Costo.
                </div>
              ) : (
                dataset.costCenterSummary.map((cc) => (
                  <div key={`${cc.centroCosto}-${cc.monedaBase}`} className="p-4 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div
                          className={`text-sm font-bold ${
                            cc.centroCosto === 'Sin Centro de Costo'
                              ? 'text-amber-700 italic'
                              : 'text-zinc-900'
                          }`}
                        >
                          {cc.centroCosto}
                        </div>
                        <div className="text-xs text-stone-600 mt-0.5">
                          {cc.consultores.join(', ')}
                        </div>
                      </div>
                      <div className="text-right font-mono font-extrabold text-sm text-zinc-900 shrink-0">
                        {formatViaticoAmount(cc.totalReintegrar, cc.monedaBase, true)}
                      </div>
                    </div>
                    <div className="text-[11px] text-stone-500 flex flex-wrap gap-x-3">
                      <span>{cc.liquidacionesCount} liq.</span>
                      <span>{cc.facturasCount} fact.</span>
                      <span>IVA: {formatViaticoAmount(cc.totalImpuesto, cc.monedaBase, true)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-bold uppercase tracking-wider text-stone-500">
                    <th className="py-3 px-4">Centro de Costo</th>
                    <th className="py-3 px-4">Consultores</th>
                    <th className="py-3 px-3 text-center">Liquidaciones</th>
                    <th className="py-3 px-3 text-center">Facturas</th>
                    <th className="py-3 px-4 text-right">Base Sin Impuesto</th>
                    <th className="py-3 px-4 text-right">IVA / Impuesto</th>
                    <th className="py-3 px-4 text-right">Total Contabilizar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {dataset.costCenterSummary.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-stone-500">
                        Sin datos para agrupar por Centro de Costo.
                      </td>
                    </tr>
                  ) : (
                    dataset.costCenterSummary.map((cc) => (
                      <tr
                        key={`${cc.centroCosto}-${cc.monedaBase}`}
                        className="hover:bg-stone-50/80"
                      >
                        <td className="py-3 px-4">
                          <span
                            className={`font-bold ${
                              cc.centroCosto === 'Sin Centro de Costo'
                                ? 'text-amber-700 italic'
                                : 'text-zinc-900'
                            }`}
                          >
                            {cc.centroCosto}
                          </span>
                          <div className="text-[11px] text-stone-500">{cc.monedaBase}</div>
                        </td>
                        <td className="py-3 px-4 text-zinc-700">
                          {cc.consultores.join(', ')}
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums text-zinc-700">
                          {cc.liquidacionesCount}
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums text-zinc-700">
                          {cc.facturasCount}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-zinc-700 whitespace-nowrap">
                          {formatViaticoAmount(cc.baseSinImpuesto, cc.monedaBase, true)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-teal-700 whitespace-nowrap">
                          {formatViaticoAmount(cc.totalImpuesto, cc.monedaBase, true)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold tabular-nums text-zinc-900 whitespace-nowrap">
                          {formatViaticoAmount(cc.totalReintegrar, cc.monedaBase, true)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Liquidation Batch Selector Table */}
          <section className="bg-white rounded-2xl border border-stone-200/90 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-stone-100 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-zinc-900">
                Liquidaciones en Lote ({selectedLiquidaciones.length} de{' '}
                {filteredLiquidaciones.length} seleccionadas)
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={selectAllFiltered}
                  className="px-2.5 py-1 text-xs font-semibold text-teal-700 hover:bg-teal-50 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                >
                  Seleccionar todas
                </button>
                <button
                  type="button"
                  onClick={unselectAllFiltered}
                  className="px-2.5 py-1 text-xs font-semibold text-stone-600 hover:bg-stone-100 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                >
                  Quitar todas
                </button>
              </div>
            </div>

            {/* Mobile Batch Selector Cards (< lg) */}
            <div className="lg:hidden divide-y divide-stone-200">
              {filteredLiquidaciones.map((liq) => {
                const isChecked = !excludedLiqIds.has(liq.id);
                const cc = resolveLiquidationCostCenter(liq, consultores);
                return (
                  <div
                    key={liq.id}
                    className={`p-4 space-y-2.5 ${isChecked ? 'bg-white' : 'bg-stone-50/70 opacity-65'}`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleLiquidationSelection(liq.id)}
                        aria-label={`Incluir liquidación ${liq.lineaLiquidacion}`}
                        className="mt-1 w-5 h-5 rounded border-stone-300 text-teal-700 cursor-pointer shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-bold text-sm text-zinc-900 break-words flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-teal-700">
                                Sem #{liq.semana || '-'}
                              </span>
                              <span>{liq.lineaLiquidacion || 'Sin título'}</span>
                              {liq.contabilizada && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                                  <BadgeCheck className="w-3 h-3 text-emerald-700" />
                                  <span>Contabilizado</span>
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-stone-600">
                              {liq.consultorNombre} · {liq.empresa}
                            </div>
                          </div>
                          <div className="text-right font-mono font-bold text-sm text-zinc-900 shrink-0">
                            {formatViaticoAmount(liq.totalLiquidacion, liq.monedaBase, true)}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                          <span className={cc ? 'text-xs font-semibold text-zinc-900' : 'text-xs text-amber-700 italic'}>
                            C.C.: {cc || 'Sin asignar'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {permissions.canOperate && onOpenOdooPost && (
                              <button
                                type="button"
                                onClick={() => onOpenOdooPost([liq])}
                                disabled={liq.items.length === 0}
                                className="min-h-[38px] px-2.5 py-1 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
                              >
                                Odoo API
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                void handleExportOdooExcel([liq]);
                              }}
                              disabled={liq.items.length === 0 || isExportingExcel}
                              className="min-h-[38px] px-2.5 py-1 text-xs font-semibold text-white bg-[#141820] hover:bg-zinc-800 rounded-lg disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
                            >
                              Excel Odoo
                            </button>
                            {permissions.canOperate && (
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingCC({
                                    consultorId: liq.consultorId,
                                    consultorNombre: liq.consultorNombre,
                                    consultorEmail: liq.consultorEmail,
                                    empresa: liq.empresa,
                                    centroCosto: cc,
                                  })
                                }
                                className="min-h-[38px] px-2.5 py-1 text-xs font-semibold bg-stone-100 text-zinc-700 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                              >
                                C.C.
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onDownloadLiquidationExcel(liq)}
                              disabled={liq.items.length === 0}
                              className="min-h-[38px] px-2.5 py-1 text-xs font-semibold text-emerald-800 bg-emerald-50 rounded-lg disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
                            >
                              Excel
                            </button>
                            {onDownloadLiquidationPdf && (
                              <button
                                type="button"
                                onClick={() => onDownloadLiquidationPdf(liq)}
                                disabled={liq.items.length === 0}
                                className="min-h-[38px] px-2.5 py-1 text-xs font-semibold text-rose-800 bg-rose-50 rounded-lg disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
                              >
                                PDF
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-bold uppercase tracking-wider text-stone-500">
                    <th className="py-3 px-4 w-10 text-center">Incluir</th>
                    <th className="py-3 px-3">Semana / Liquidación</th>
                    <th className="py-3 px-3">Consultor</th>
                    <th className="py-3 px-3">Centro de Costo</th>
                    <th className="py-3 px-3 text-center">Estado</th>
                    <th className="py-3 px-3 text-center">Fact.</th>
                    <th className="py-3 px-3 text-right">Total</th>
                    <th className="py-3 px-4 text-right">Planilla</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {filteredLiquidaciones.map((liq) => {
                    const isChecked = !excludedLiqIds.has(liq.id);
                    const cc = resolveLiquidationCostCenter(liq, consultores);
                    return (
                      <tr
                        key={liq.id}
                        className={`transition-colors ${
                          isChecked ? 'bg-white hover:bg-stone-50/80' : 'bg-stone-50/60 opacity-60'
                        }`}
                      >
                        <td className="py-3 px-4 text-center">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleLiquidationSelection(liq.id)}
                            aria-label={`Incluir liquidación ${liq.lineaLiquidacion}`}
                            className="w-4 h-4 rounded border-stone-300 text-teal-700 cursor-pointer"
                          />
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-bold text-zinc-900">
                            <span className="font-mono text-teal-700 mr-1.5">
                              Sem #{liq.semana || '-'}
                            </span>
                            {liq.lineaLiquidacion || 'Sin título'}
                          </div>
                          <div className="text-[11px] text-stone-500">{liq.empresa}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-semibold text-zinc-800">
                            {liq.consultorNombre}
                          </div>
                          <div className="text-[11px] font-mono text-stone-500">
                            {liq.consultorEmail}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={
                                cc ? 'font-semibold text-zinc-900' : 'text-amber-700 italic'
                              }
                            >
                              {cc || 'Sin asignar'}
                            </span>
                            {permissions.canOperate && (
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingCC({
                                    consultorId: liq.consultorId,
                                    consultorNombre: liq.consultorNombre,
                                    consultorEmail: liq.consultorEmail,
                                    empresa: liq.empresa,
                                    centroCosto: cc,
                                  })
                                }
                                title="Editar Centro de Costo"
                                className="p-1 text-stone-400 hover:text-teal-700 rounded cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <div className="flex flex-col items-center gap-1">
                            <span
                              className={`text-[11px] font-semibold ${
                                liq.estado === 'enviada'
                                  ? 'text-emerald-700'
                                  : liq.estado === 'cerrada'
                                  ? 'text-teal-700'
                                  : 'text-amber-700'
                              }`}
                            >
                              {liq.estado === 'enviada'
                                ? 'Enviada'
                                : liq.estado === 'cerrada'
                                ? 'Cerrada'
                                : 'Abierta'}
                            </span>
                            {liq.contabilizada ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                                <BadgeCheck className="w-3 h-3 text-emerald-700" />
                                <span>Contabilizado</span>
                              </span>
                            ) : (
                              <span className="text-[10px] font-medium text-amber-700">
                                Pendiente contab.
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums text-zinc-700">
                          {liq.items.length}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold tabular-nums text-zinc-900 whitespace-nowrap">
                          {formatViaticoAmount(liq.totalLiquidacion, liq.monedaBase, true)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onPreviewPlanillaPdf(liq)}
                              disabled={liq.items.length === 0}
                              title="Vista PDF / Imprimir Planilla"
                              className="p-1.5 text-teal-700 hover:bg-teal-50 disabled:opacity-40 rounded-lg cursor-pointer"
                            >
                              <Printer className="w-4 h-4" />
                            </button>
                            {permissions.canOperate && onOpenOdooPost && (
                              <button
                                type="button"
                                onClick={() => onOpenOdooPost([liq])}
                                disabled={liq.items.length === 0}
                                title="Contabilizar en módulo de Gastos Odoo (API)"
                                className="p-1.5 text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 rounded-lg cursor-pointer"
                              >
                                <Server className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                void handleExportOdooExcel([liq]);
                              }}
                              disabled={liq.items.length === 0 || isExportingExcel}
                              title="Descargar Excel Odoo (.xlsx) y marcar Contabilizado"
                              className="p-1.5 text-zinc-800 hover:bg-stone-100 disabled:opacity-40 rounded-lg cursor-pointer"
                            >
                              <FileSpreadsheet className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDownloadLiquidationExcel(liq)}
                              disabled={liq.items.length === 0}
                              title="Descargar Planilla Excel individual"
                              className="p-1.5 text-emerald-700 hover:bg-emerald-50 disabled:opacity-40 rounded-lg cursor-pointer"
                            >
                              <Download className="w-4 h-4" />
                            </button>
                            {onDownloadLiquidationPdf && (
                              <button
                                type="button"
                                onClick={() => onDownloadLiquidationPdf(liq)}
                                disabled={liq.items.length === 0}
                                title="Descargar PDF con comprobantes escaneados"
                                className="p-1.5 text-rose-700 hover:bg-rose-50 disabled:opacity-40 rounded-lg cursor-pointer"
                              >
                                <FileText className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Quick Inline Cost Center Assignment Modal */}
      {editingCC && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setEditingCC(null)}
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-2xl border border-stone-200 shadow-2xl max-w-md w-full overflow-hidden pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#141820] text-white flex items-center justify-between">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-teal-300">
                  Centro de Costo Analítico · Odoo
                </div>
                <h3 className="text-sm sm:text-base font-bold mt-0.5">{editingCC.consultorNombre}</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingCC(null)}
                aria-label="Cerrar"
                className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center text-zinc-300 hover:text-white rounded-xl cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveCostCenterEdit} className="p-4 sm:p-5 space-y-4">
              <div className="text-xs text-stone-600">
                Centro de Costo para{' '}
                <strong className="text-zinc-900">{editingCC.consultorNombre}</strong> (
                <span className="font-mono">{editingCC.consultorEmail || editingCC.empresa}</span>
                ).
              </div>

              <div>
                <label className="block text-xs sm:text-[11px] font-bold uppercase tracking-wider text-stone-600 mb-1.5">
                  Centro de Costo *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  list="contabilidad-cost-centers-list"
                  value={editingCC.centroCosto}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    const match = findMatchingCostCenterEntry(
                      nextVal,
                      undefined,
                      resolvedCatalogs.costCenters
                    );
                    setEditingCC({
                      ...editingCC,
                      centroCosto: nextVal,
                      odooAnalyticDistribution:
                        match?.analyticDistribution ||
                        editingCC.odooAnalyticDistribution,
                    });
                  }}
                  placeholder="Ej. GT10000601 CONTABILIDAD"
                  className="w-full min-h-[44px] sm:min-h-0 px-3.5 py-2 text-base sm:text-xs font-semibold rounded-xl border border-stone-300 focus:outline-hidden focus:ring-2 focus:ring-teal-700/25 focus:border-teal-700"
                />
                <datalist id="contabilidad-cost-centers-list">
                  {costCenterSuggestions.map((cc) => (
                    <option key={cc} value={cc} />
                  ))}
                </datalist>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                    Empleado Odoo (employee_id)
                  </label>
                  <input
                    type="text"
                    list="contabilidad-odoo-emp-list"
                    value={editingCC.odooEmployeeName || ''}
                    onChange={(e) =>
                      setEditingCC({
                        ...editingCC,
                        odooEmployeeName: e.target.value,
                      })
                    }
                    placeholder="ELDER YOVANI JUAREZ..."
                    className="w-full px-3 py-2 text-xs uppercase rounded-xl border border-stone-300 focus:outline-hidden focus:border-teal-700"
                  />
                  <datalist id="contabilidad-odoo-emp-list">
                    {resolvedCatalogs.employees
                      .filter((emp) => emp.activo !== false)
                      .map((emp) => (
                        <option key={emp.id} value={emp.nombreCompleto} />
                      ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                    C.C. Interno Odoo (JSON)
                  </label>
                  <input
                    type="text"
                    value={editingCC.odooAnalyticDistribution || ''}
                    onChange={(e) =>
                      setEditingCC({
                        ...editingCC,
                        odooAnalyticDistribution: e.target.value,
                      })
                    }
                    placeholder='{"520": 100.0}'
                    className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-stone-300 focus:outline-hidden focus:border-teal-700"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-stone-100 flex flex-col-reverse sm:flex-row items-stretch sm:items-center sm:justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingCC(null)}
                  className="min-h-[44px] sm:min-h-0 px-3.5 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-100 rounded-xl cursor-pointer whitespace-nowrap shrink-0"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-xl cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Guardar Centro de Costo</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Scanned Invoice Lightbox Viewer (Admin / Contabilidad) */}
      {receiptLightbox && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setReceiptLightbox(null)}
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-2xl border border-stone-200 shadow-2xl max-w-4xl w-full max-h-[92dvh] sm:max-h-[90vh] overflow-hidden flex flex-col pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 sm:px-5 py-3.5 bg-[#141820] text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-bold truncate">
                  {receiptLightbox.row.proveedor} ·{' '}
                  {formatViaticoAmount(
                    receiptLightbox.row.valorReintegrar,
                    receiptLightbox.row.monedaBase,
                    true
                  )}
                </div>
                <div className="text-[11px] text-teal-300 truncate">
                  {receiptLightbox.row.consultorNombre} · Fecha:{' '}
                  {receiptLightbox.row.fechaDoc || '-'} · Doc:{' '}
                  {receiptLightbox.row.documentoCompleto}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href={receiptLightbox.media.dataUrl}
                  download={receiptLightbox.media.fileName || 'factura.jpg'}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-xs font-semibold bg-white/15 hover:bg-white/25 text-white rounded-xl transition-colors whitespace-nowrap shrink-0"
                  title="Descargar factura escaneada"
                >
                  <Download className="w-4 h-4" />
                  <span className="hidden sm:inline">Descargar</span>
                </a>
                <button
                  type="button"
                  onClick={() => setReceiptLightbox(null)}
                  className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 rounded-xl cursor-pointer"
                  aria-label="Cerrar vista previa"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-stone-900/5 overflow-auto flex items-center justify-center p-3 sm:p-4 min-h-[320px] sm:min-h-[420px]">
              {receiptLightbox.media.mimeType === 'application/pdf' ? (
                <>
                  <iframe
                    src={receiptLightbox.media.dataUrl}
                    title={receiptLightbox.media.fileName}
                    className="hidden md:block w-full h-[70vh] rounded-lg border border-stone-200 bg-white"
                  />
                  <div className="md:hidden bg-white rounded-2xl border border-stone-200 p-6 text-center space-y-3 w-full">
                    <FileText className="w-10 h-10 text-rose-700 mx-auto" />
                    <div className="text-sm font-bold text-zinc-900">
                      Comprobante PDF ({receiptLightbox.media.fileName})
                    </div>
                    <a
                      href={receiptLightbox.media.dataUrl}
                      download={receiptLightbox.media.fileName || 'factura.pdf'}
                      className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-xl"
                    >
                      <Download className="w-4 h-4" />
                      <span>Descargar PDF</span>
                    </a>
                  </div>
                </>
              ) : (
                <img
                  src={receiptLightbox.media.dataUrl}
                  alt={receiptLightbox.media.fileName}
                  className="max-h-[72vh] max-w-full object-contain rounded-lg shadow-md"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

interface OdooCargaExpenseRowProps {
  row: OdooExpenseUploadRow;
  resolvedCatalogs: ViaticoOdooCatalogs;
  canOperate: boolean;
  onUpdateExpenseItemOdoo?: (
    liquidationId: string,
    itemId: string,
    patch: Partial<ViaticoExpenseItem>
  ) => void;
}

const OdooCargaExpenseRow: React.FC<OdooCargaExpenseRowProps> = ({
  row,
  resolvedCatalogs,
  canOperate,
  onUpdateExpenseItemOdoo,
}) => {
  const isSubRow = Boolean(row.isGeneratedSubRow);
  const selectedDistOption = useMemo(
    () =>
      row.odooDistributionOptionId
        ? resolvedCatalogs.expenseDistributions.find(
            (d) => d.id === row.odooDistributionOptionId
          )
        : undefined,
    [row.odooDistributionOptionId, resolvedCatalogs.expenseDistributions]
  );

  const activeExtraChargeOptions = useMemo(
    () =>
      resolvedCatalogs.expenseDistributions.filter(
        (d) => d.mode === 'extra_charge' && d.activo !== false
      ),
    [resolvedCatalogs.expenseDistributions]
  );

  const multiCecoOption = useMemo(
    () =>
      resolvedCatalogs.expenseDistributions.find(
        (d) => d.mode === 'multi_ceco' && d.activo !== false
      ) ||
      resolvedCatalogs.expenseDistributions.find((d) => d.mode === 'multi_ceco'),
    [resolvedCatalogs.expenseDistributions]
  );

  const activeExtras = useMemo<ViaticoExtraDistributionSelection[]>(() => {
    if (Array.isArray(row.odooExtraDistributions) && row.odooExtraDistributions.length > 0) {
      return row.odooExtraDistributions;
    }
    if (selectedDistOption?.mode === 'extra_charge') {
      return [
        {
          optionId: selectedDistOption.id,
          value: Number(row.odooDistributionValue) || 0,
        },
      ];
    }
    return [];
  }, [row.odooExtraDistributions, row.odooDistributionValue, selectedDistOption]);

  const distMode = selectedDistOption?.mode || row.odooDistributionMode;
  const isMultiCeco = Boolean(
    row.odooMultiCecoEnabled ||
      distMode === 'multi_ceco' ||
      (row.splitTotal || 1) >= 2 ||
      (row.odooSplitCount || 0) >= 2
  );

  const [localExtraValues, setLocalExtraValues] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    activeExtras.forEach((ex) => {
      map[ex.optionId] = ex.value > 0 ? String(ex.value) : '';
    });
    return map;
  });
  const [localSplitText, setLocalSplitText] = useState<string>(() =>
    row.odooSplitCount && row.odooSplitCount >= 2 ? String(row.odooSplitCount) : '2'
  );
  const [localCecosText, setLocalCecosText] = useState<string>(
    () => row.odooSplitCostCentersText || (row.odooSplitCostCenters || []).join(', ')
  );
  const [localSingleAnalyticText, setLocalSingleAnalyticText] = useState<string>(
    () => row.analytic_distribution || ''
  );
  const [customPopoverCeco, setCustomPopoverCeco] = useState<string>('');
  const [isCecoPickerOpen, setIsCecoPickerOpen] = useState(false);
  const [pickerPos, setPickerPos] = useState<{ top: number; left: number } | null>(null);
  const [isDistPopoverOpen, setIsDistPopoverOpen] = useState(false);
  const [distPopoverPos, setDistPopoverPos] = useState<{ top: number; left: number } | null>(null);

  const focusedExtraIdRef = useRef<string | null>(null);
  const splitFocusedRef = useRef(false);
  const cecosFocusedRef = useRef(false);
  const singleAnalyticFocusedRef = useRef(false);
  const cecoBtnRef = useRef<HTMLButtonElement | null>(null);
  const cecoPopoverRef = useRef<HTMLDivElement | null>(null);
  const distBtnRef = useRef<HTMLButtonElement | null>(null);
  const distPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLocalExtraValues((prev) => {
      const next: Record<string, string> = {};
      activeExtras.forEach((ex) => {
        if (focusedExtraIdRef.current === ex.optionId) {
          next[ex.optionId] = prev[ex.optionId] ?? (ex.value > 0 ? String(ex.value) : '');
        } else {
          next[ex.optionId] = ex.value > 0 ? String(ex.value) : '';
        }
      });
      return next;
    });
  }, [activeExtras]);

  useEffect(() => {
    if (splitFocusedRef.current) return;
    const extSplit =
      row.odooSplitCount && row.odooSplitCount >= 2 ? String(row.odooSplitCount) : '2';
    if (localSplitText !== extSplit && isMultiCeco) {
      setLocalSplitText(extSplit);
    }
  }, [row.odooSplitCount, isMultiCeco]);

  useEffect(() => {
    if (cecosFocusedRef.current || isCecoPickerOpen) return;
    const extText =
      row.odooSplitCostCentersText ?? (row.odooSplitCostCenters || []).join(', ');
    if (extText !== localCecosText) {
      setLocalCecosText(extText);
    }
  }, [row.odooSplitCostCentersText, row.odooSplitCostCenters, isCecoPickerOpen]);

  useEffect(() => {
    if (singleAnalyticFocusedRef.current) return;
    const ext = row.analytic_distribution || '';
    if (ext !== localSingleAnalyticText) {
      setLocalSingleAnalyticText(ext);
    }
  }, [row.analytic_distribution]);

  useEffect(() => {
    if (!isCecoPickerOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (
        cecoPopoverRef.current?.contains(target) ||
        cecoBtnRef.current?.contains(target)
      ) {
        return;
      }
      setIsCecoPickerOpen(false);
    };
    const handleScroll = () => setIsCecoPickerOpen(false);
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', handleScroll);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', handleScroll);
    };
  }, [isCecoPickerOpen]);

  useEffect(() => {
    if (!isDistPopoverOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (
        distPopoverRef.current?.contains(target) ||
        distBtnRef.current?.contains(target)
      ) {
        return;
      }
      setIsDistPopoverOpen(false);
    };
    const handleScroll = () => setIsDistPopoverOpen(false);
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('resize', handleScroll);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('resize', handleScroll);
    };
  }, [isDistPopoverOpen]);

  const activeCostCenters = useMemo(
    () => resolvedCatalogs.costCenters.filter((cc) => cc.activo !== false),
    [resolvedCatalogs.costCenters]
  );

  const selectedCecoCodes = useMemo(() => {
    if (Array.isArray(row.odooSplitCostCenters) && row.odooSplitCostCenters.length > 0) {
      return row.odooSplitCostCenters;
    }
    return String(row.odooSplitCostCentersText || '')
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }, [row.odooSplitCostCenters, row.odooSplitCostCentersText]);

  const isCodeSelected = (ccCode: string, ccAnalytic: string) =>
    selectedCecoCodes.some((tok) => {
      const normTok = tok.trim().toUpperCase();
      return (
        normTok === ccCode.trim().toUpperCase() ||
        normTok === ccAnalytic.trim().toUpperCase()
      );
    });

  const handleToggleCecoCode = (ccCode: string) => {
    if (!onUpdateExpenseItemOdoo) return;
    const exists = selectedCecoCodes.some(
      (t) => t.trim().toUpperCase() === ccCode.trim().toUpperCase()
    );
    const nextList = exists
      ? selectedCecoCodes.filter(
          (t) => t.trim().toUpperCase() !== ccCode.trim().toUpperCase()
        )
      : [...selectedCecoCodes, ccCode];
    const nextText = nextList.join(', ');
    setLocalCecosText(nextText);
    onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
      odooSplitCostCenters: nextList,
      odooSplitCostCentersText: nextText,
      ...(nextList.length >= 2
        ? { odooSplitCount: Math.max(2, Math.min(30, nextList.length)) }
        : {}),
    });
  };

  const handleAddCustomCecoInPopover = () => {
    if (!onUpdateExpenseItemOdoo || !customPopoverCeco.trim()) return;
    const tokens = customPopoverCeco
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;
    const nextList = [...selectedCecoCodes];
    tokens.forEach((tok) => {
      if (!nextList.some((x) => x.trim().toUpperCase() === tok.toUpperCase())) {
        nextList.push(tok);
      }
    });
    const nextText = nextList.join(', ');
    setLocalCecosText(nextText);
    setCustomPopoverCeco('');
    onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
      odooSplitCostCenters: nextList,
      odooSplitCostCentersText: nextText,
      ...(nextList.length >= 2
        ? { odooSplitCount: Math.max(2, Math.min(30, nextList.length)) }
        : {}),
    });
  };

  const openCecoPicker = () => {
    if (isCecoPickerOpen) {
      setIsCecoPickerOpen(false);
      return;
    }
    setIsDistPopoverOpen(false);
    const rect = cecoBtnRef.current?.getBoundingClientRect();
    if (rect) {
      const popoverW = 280;
      const popoverH = 290;
      const left = Math.max(8, Math.min(window.innerWidth - popoverW - 12, rect.right - popoverW));
      const spaceBelow = window.innerHeight - rect.bottom;
      const top =
        spaceBelow >= popoverH + 8
          ? rect.bottom + 4
          : Math.max(8, rect.top - popoverH - 4);
      setPickerPos({ top, left });
    }
    setIsCecoPickerOpen(true);
  };

  const openDistPopover = () => {
    if (isDistPopoverOpen) {
      setIsDistPopoverOpen(false);
      return;
    }
    setIsCecoPickerOpen(false);
    const rect = distBtnRef.current?.getBoundingClientRect();
    if (rect) {
      const popoverW = 300;
      const popoverH = 310;
      const left = Math.max(8, Math.min(window.innerWidth - popoverW - 12, rect.left));
      const spaceBelow = window.innerHeight - rect.bottom;
      const top =
        spaceBelow >= popoverH + 8
          ? rect.bottom + 4
          : Math.max(8, rect.top - popoverH - 4);
      setDistPopoverPos({ top, left });
    }
    setIsDistPopoverOpen(true);
  };

  const origAmount = row.originalTotalAmountCurrency ?? row.total_amount_currency;

  const commitDistributionsUpdate = (
    nextMultiCeco: boolean,
    nextExtras: ViaticoExtraDistributionSelection[],
    nextSplitCount?: number
  ) => {
    if (!onUpdateExpenseItemOdoo) return;
    const multiId = multiCecoOption?.id || 'dist-varios-cecos';
    const resolvedSplit = nextMultiCeco
      ? Math.max(
          2,
          Math.min(
            30,
            nextSplitCount ?? (selectedCecoCodes.length >= 2 ? selectedCecoCodes.length : row.odooSplitCount || 2)
          )
        )
      : undefined;

    if (nextMultiCeco) {
      setLocalSplitText(String(resolvedSplit || 2));
    } else {
      setLocalSplitText('2');
      setLocalCecosText('');
    }

    onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
      odooExtraDistributions: nextExtras,
      odooDistributionValue: nextExtras[0]?.value || 0,
      odooDistributionOptionId: nextMultiCeco
        ? multiId
        : nextExtras[0]?.optionId || '',
      odooSplitCount: resolvedSplit,
      ...(nextMultiCeco
        ? {}
        : {
            odooSplitCostCentersText: '',
            odooSplitCostCenters: [],
          }),
    });
  };

  const handleToggleMultiCeco = () => {
    commitDistributionsUpdate(!isMultiCeco, activeExtras);
  };

  const handleToggleExtraOption = (optionId: string) => {
    const exists = activeExtras.some((e) => e.optionId === optionId);
    const nextExtras = exists
      ? activeExtras.filter((e) => e.optionId !== optionId)
      : [...activeExtras, { optionId, value: 0 }];
    commitDistributionsUpdate(isMultiCeco, nextExtras);
  };

  const handleExtraValueChange = (optionId: string, raw: string) => {
    setLocalExtraValues((prev) => ({ ...prev, [optionId]: raw }));
    if (!onUpdateExpenseItemOdoo) return;
    const parsed = parseFloat(raw);
    const clamped =
      Number.isFinite(parsed) && raw.trim() !== ''
        ? Math.max(0, Math.min(origAmount, Math.round(parsed * 100) / 100))
        : 0;
    const exists = activeExtras.some((e) => e.optionId === optionId);
    const nextExtras = exists
      ? activeExtras.map((e) => (e.optionId === optionId ? { ...e, value: clamped } : e))
      : [...activeExtras, { optionId, value: clamped }];
    onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
      odooExtraDistributions: nextExtras,
      odooDistributionValue: nextExtras[0]?.value || 0,
    });
  };

  const distSummaryLabel = useMemo(() => {
    const parts: string[] = [];
    if (isMultiCeco) {
      parts.push(`${row.splitTotal || row.odooSplitCount || 2} CECOs`);
    }
    activeExtras.forEach((ex) => {
      const opt = resolvedCatalogs.expenseDistributions.find((d) => d.id === ex.optionId);
      parts.push(opt?.nombre || ex.optionId);
    });
    return parts.length > 0 ? parts.join(' + ') : 'Sin distribución';
  }, [isMultiCeco, row.splitTotal, row.odooSplitCount, activeExtras, resolvedCatalogs.expenseDistributions]);

  const hasPositiveExtras = activeExtras.some((e) => e.value > 0);
  const datalistIdSingleCC = `cc-single-${row.rowKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  const stickyCellBg = isSubRow
    ? 'bg-[#f0fdfa] group-hover:bg-[#ccfbf1]'
    : 'bg-white group-hover:bg-[#fafaf9]';

  return (
    <tr
      className={`group ${
        isSubRow
          ? 'bg-teal-50/55 hover:bg-teal-50/90 text-zinc-700'
          : 'hover:bg-stone-50/80'
      }`}
    >
      {/* 1. STICKY: product_id */}
      <td
        className={`py-2 px-3 w-[200px] min-w-[200px] max-w-[200px] sticky left-0 z-10 ${stickyCellBg}`}
      >
        {!isSubRow && canOperate && onUpdateExpenseItemOdoo ? (
          <select
            value={row.product_id}
            onChange={(e) =>
              onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                odooProductId: e.target.value,
              })
            }
            aria-label="product_id"
            className="w-full px-2 py-1 text-[11px] font-medium rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
          >
            {!resolvedCatalogs.expenseCodes.some(
              (c) => c.labelOdoo === row.product_id
            ) && <option value={row.product_id}>{row.product_id}</option>}
            {resolvedCatalogs.expenseCodes
              .filter((c) => c.activo !== false)
              .map((c) => (
                <option key={c.id} value={c.labelOdoo}>
                  {c.labelOdoo}
                </option>
              ))}
          </select>
        ) : (
          <span className="font-mono text-[11px] text-zinc-900 block truncate" title={row.product_id}>
            {row.product_id}
          </span>
        )}
      </td>

      {/* 2. STICKY: total_amount_currency */}
      <td
        className={`py-2 px-2.5 w-[116px] min-w-[116px] max-w-[116px] sticky left-[200px] z-10 text-right font-mono font-bold tabular-nums text-zinc-900 border-r border-stone-200 shadow-[3px_0_8px_-3px_rgba(0,0,0,0.12)] ${stickyCellBg}`}
      >
        <div>{row.total_amount_currency.toFixed(2)}</div>
        {!isSubRow && (hasPositiveExtras || (isMultiCeco && (row.splitTotal || 1) >= 2)) && (
          <div className="text-[10px] font-normal text-stone-400">
            {isMultiCeco && (row.splitTotal || 1) >= 2
              ? `1/${row.splitTotal} de ${origAmount.toFixed(2)}`
              : `de ${origAmount.toFixed(2)}`}
          </div>
        )}
      </td>

      {/* 3. tax_ids (no sticky) */}
      <td className="py-2 px-3 w-[200px] min-w-[200px] max-w-[200px]">
        {!isSubRow && canOperate && onUpdateExpenseItemOdoo ? (
          <select
            value={row.tax_ids}
            onChange={(e) =>
              onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                odooTaxIndicator: e.target.value,
              })
            }
            aria-label="tax_ids"
            className="w-full px-2 py-1 text-[11px] rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
          >
            {!resolvedCatalogs.taxIndicators.some(
              (t) => t.nombreImpuesto === row.tax_ids
            ) && <option value={row.tax_ids}>{row.tax_ids}</option>}
            {resolvedCatalogs.taxIndicators
              .filter((t) => t.activo !== false)
              .map((t) => (
                <option key={t.id} value={t.nombreImpuesto}>
                  {t.nombreImpuesto}
                </option>
              ))}
          </select>
        ) : (
          <span className="text-[11px] block truncate" title={row.tax_ids}>
            {row.tax_ids}
          </span>
        )}
      </td>

      {/* 4. name (Descripción del gasto para rápida identificación) */}
      <td className="py-2 px-3 font-medium text-zinc-900 min-w-[220px] max-w-[260px]">
        {isSubRow && row.generatedReason && (
          <div className="mb-0.5 inline-flex items-center px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 text-[10px] font-bold">
            ↳ {row.generatedReason}
          </div>
        )}
        <div className="truncate" title={row.name}>
          {row.name}
        </div>
      </td>

      {/* 5. Partner_id */}
      <td className="py-2 px-2.5 font-mono whitespace-nowrap">
        {row.Partner_id || '—'}
      </td>

      {/* 6. analytic_distribution (CECO editable o del catálogo) */}
      <td className="py-2 px-3">
        {!isSubRow && canOperate && onUpdateExpenseItemOdoo ? (
          <div className="space-y-0.5">
            <input
              type="text"
              list={datalistIdSingleCC}
              value={localSingleAnalyticText}
              placeholder="Ej. GT10000300 o {}"
              onFocus={() => {
                singleAnalyticFocusedRef.current = true;
              }}
              onChange={(e) => {
                const rawVal = e.target.value;
                setLocalSingleAnalyticText(rawVal);
                const trimmed = rawVal.trim();
                if (!trimmed) {
                  onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                    odooAnalyticDistribution: '',
                    odooCostCenterCode: '',
                  });
                  return;
                }
                const ccEntry = findMatchingCostCenterEntry(
                  trimmed,
                  trimmed,
                  resolvedCatalogs.costCenters
                );
                if (ccEntry) {
                  onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                    odooAnalyticDistribution: ccEntry.analyticDistribution,
                    odooCostCenterCode: ccEntry.cuentaAnalitica,
                  });
                } else {
                  const isNumericOrJson =
                    /^\d+$/.test(trimmed) || (trimmed.startsWith('{') && trimmed.endsWith('}'));
                  onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                    odooCostCenterCode: trimmed,
                    odooAnalyticDistribution: isNumericOrJson
                      ? formatAnalyticDistributionJson(trimmed)
                      : '',
                  });
                }
              }}
              onBlur={() => {
                singleAnalyticFocusedRef.current = false;
              }}
              aria-label="analytic_distribution"
              className="w-44 px-2 py-1 text-[11px] font-mono rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
            />
            <datalist id={datalistIdSingleCC}>
              {activeCostCenters.map((cc) => (
                <option key={cc.id} value={cc.analyticDistribution}>
                  {cc.cuentaAnalitica}
                </option>
              ))}
            </datalist>
            {row.costCenterLabel && (
              <div className="text-[10px] text-stone-400 truncate max-w-[176px]" title={row.costCenterLabel}>
                {row.costCenterLabel}
              </div>
            )}
          </div>
        ) : (
          <span className="font-mono text-[11px] text-teal-700">
            {row.analytic_distribution || 'Sin asignar'}
          </span>
        )}
      </td>

      {/* 7. Cecos (Dividir) */}
      <td className="py-2 px-3">
        {isSubRow ? (
          <span className="font-mono text-[11px] text-stone-500">
            {row.costCenterLabel || '—'}
          </span>
        ) : isMultiCeco ? (
          canOperate && onUpdateExpenseItemOdoo ? (
            <div className="space-y-1 min-w-[235px]">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={localCecosText}
                  placeholder="Digita CECOs separados por coma"
                  onFocus={() => {
                    cecosFocusedRef.current = true;
                  }}
                  onChange={(e) => {
                    const text = e.target.value;
                    setLocalCecosText(text);
                    const tokens = text
                      .split(/[,;\n]+/)
                      .map((s) => s.trim())
                      .filter(Boolean);
                    onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                      odooSplitCostCentersText: text,
                      odooSplitCostCenters: tokens,
                      ...(tokens.length >= 2
                        ? { odooSplitCount: Math.max(2, Math.min(30, tokens.length)) }
                        : {}),
                    });
                  }}
                  onBlur={() => {
                    cecosFocusedRef.current = false;
                  }}
                  aria-label="Cecos separados por coma"
                  className="w-40 px-2 py-1 text-[11px] font-mono rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
                />
                <button
                  ref={cecoBtnRef}
                  type="button"
                  onClick={openCecoPicker}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  title="Seleccionar o digitar centros de costo"
                >
                  <span>{selectedCecoCodes.length || 'Elegir'}</span>
                  <ChevronDown className="w-3 h-3" />
                </button>
              </div>
              {activeExtras.length > 0 && (
                <div className="text-[10px] text-stone-500 truncate max-w-[235px]">
                  +{' '}
                  {activeExtras
                    .map((ex) => {
                      const opt = resolvedCatalogs.expenseDistributions.find(
                        (d) => d.id === ex.optionId
                      );
                      return opt?.nombre || ex.optionId;
                    })
                    .join(', ')}
                </div>
              )}

              {isCecoPickerOpen && pickerPos && (
                <div
                  ref={cecoPopoverRef}
                  style={{ top: pickerPos.top, left: pickerPos.left }}
                  className="fixed z-50 w-[280px] bg-white rounded-xl border border-stone-200 shadow-xl p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between px-0.5 pb-1.5 border-b border-stone-100">
                    <span className="text-[11px] font-bold text-zinc-800">
                      Cecos ({selectedCecoCodes.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsCecoPickerOpen(false)}
                      className="text-[11px] font-bold text-teal-700 hover:underline cursor-pointer"
                    >
                      Listo
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={customPopoverCeco}
                      onChange={(e) => setCustomPopoverCeco(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddCustomCecoInPopover();
                        }
                      }}
                      placeholder="Digitar CECO..."
                      className="flex-1 px-2 py-1 text-[11px] font-mono rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomCecoInPopover}
                      className="px-2 py-1 text-[11px] font-semibold bg-zinc-900 text-white rounded-lg hover:bg-zinc-800 cursor-pointer shrink-0"
                    >
                      +
                    </button>
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
                    {activeCostCenters.map((cc) => {
                      const checked = isCodeSelected(cc.codigo, cc.analyticDistribution);
                      return (
                        <label
                          key={cc.id}
                          className="flex items-center gap-2 px-1.5 py-1 rounded-lg hover:bg-stone-50 cursor-pointer text-[11px]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => handleToggleCecoCode(cc.codigo)}
                            className="rounded border-stone-300 text-teal-700"
                          />
                          <span className="font-mono font-semibold text-zinc-800">
                            {cc.codigo}
                          </span>
                          <span className="text-stone-400 truncate">
                            {cc.analyticDistribution}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <span className="font-mono text-[11px] text-stone-600">
              {row.odooSplitCostCentersText || '—'}
            </span>
          )
        ) : activeExtras.length > 0 ? (
          <div className="max-w-[220px] truncate text-[10px] text-stone-500">
            {activeExtras
              .map((ex) => {
                const opt = resolvedCatalogs.expenseDistributions.find(
                  (d) => d.id === ex.optionId
                );
                return opt?.expenseCodeLabel || opt?.nombre || 'Cuenta original';
              })
              .join(' · ')}
          </div>
        ) : (
          <span className="text-[11px] text-stone-400">—</span>
        )}
      </td>

      {/* 8. employee_id */}
      <td className="py-2 px-3 font-semibold text-zinc-900 whitespace-nowrap">
        <div>{row.employee_id}</div>
        <div className="text-[10px] font-mono text-stone-400">{row.consultorEmail}</div>
      </td>

      {/* 9. date */}
      <td className="py-2 px-2.5 text-center font-mono tabular-nums whitespace-nowrap">
        {row.date}
      </td>

      {/* 10. currency_id */}
      <td className="py-2 px-2.5 text-center font-mono font-bold text-zinc-700">
        {row.currency_id}
      </td>

      {/* 11. Distribuir gastos (Dualidad: Varios cecos + múltiples impuestos) */}
      <td className="py-2 px-3">
        {isSubRow ? (
          <span className="inline-flex items-center px-2 py-0.5 rounded bg-teal-100 text-teal-800 text-[10px] font-bold whitespace-nowrap">
            ↳ Línea adicional
          </span>
        ) : canOperate && onUpdateExpenseItemOdoo ? (
          <>
            <button
              ref={distBtnRef}
              type="button"
              onClick={openDistPopover}
              className={`w-44 inline-flex items-center justify-between gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-lg border text-left cursor-pointer transition-colors ${
                isMultiCeco || activeExtras.length > 0
                  ? 'border-teal-300 bg-teal-50/70 text-teal-900'
                  : 'border-stone-200 bg-white text-zinc-700 hover:bg-stone-50'
              }`}
              title={distSummaryLabel}
            >
              <span className="truncate">{distSummaryLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 shrink-0 text-stone-400" />
            </button>

            {isDistPopoverOpen && distPopoverPos && (
              <div
                ref={distPopoverRef}
                style={{ top: distPopoverPos.top, left: distPopoverPos.left }}
                className="fixed z-50 w-[300px] bg-white rounded-xl border border-stone-200 shadow-xl p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between pb-1.5 border-b border-stone-100">
                  <span className="text-[11px] font-bold text-zinc-900">
                    Distribuir gasto (combinable)
                  </span>
                  <div className="flex items-center gap-2">
                    {(isMultiCeco || activeExtras.length > 0) && (
                      <button
                        type="button"
                        onClick={() => {
                          setLocalExtraValues({});
                          commitDistributionsUpdate(false, []);
                        }}
                        className="text-[11px] font-semibold text-rose-600 hover:underline cursor-pointer"
                      >
                        Limpiar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setIsDistPopoverOpen(false)}
                      className="text-[11px] font-bold text-teal-700 hover:underline cursor-pointer"
                    >
                      Listo
                    </button>
                  </div>
                </div>

                {/* Opción 1: Varios cecos */}
                <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border border-stone-200 bg-stone-50/60 hover:bg-stone-100/70 cursor-pointer">
                  <span className="flex items-center gap-2 text-xs font-semibold text-zinc-800">
                    <input
                      type="checkbox"
                      checked={isMultiCeco}
                      onChange={handleToggleMultiCeco}
                      className="rounded border-stone-300 text-teal-700"
                    />
                    <span>Varios cecos (dividir)</span>
                  </span>
                  <span className="text-[10px] font-mono text-stone-500">
                    {isMultiCeco ? `${row.splitTotal || row.odooSplitCount || 2} lín.` : 'Opcional'}
                  </span>
                </label>

                {/* Opción 2: Impuestos / Cargos adicionales (multi-selección) */}
                <div className="space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500 px-0.5">
                    Otros impuestos / cargos
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
                    {activeExtraChargeOptions.map((opt) => {
                      const activeEntry = activeExtras.find((e) => e.optionId === opt.id);
                      const checked = Boolean(activeEntry);
                      const taxTag = opt.naturaleza === 'bien' ? 'XB' : 'XO';
                      return (
                        <div
                          key={opt.id}
                          className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border ${
                            checked
                              ? 'border-teal-300 bg-teal-50/50'
                              : 'border-stone-200 bg-white hover:bg-stone-50'
                          }`}
                        >
                          <label className="flex items-center gap-2 cursor-pointer min-w-0 flex-1">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleExtraOption(opt.id)}
                              className="rounded border-stone-300 text-teal-700"
                            />
                            <span className="text-[11px] font-semibold text-zinc-800 truncate">
                              {opt.nombre}
                            </span>
                            <span className="text-[10px] font-mono text-stone-400">
                              {taxTag}
                            </span>
                          </label>
                          {checked && (
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              max={origAmount}
                              value={localExtraValues[opt.id] ?? ''}
                              placeholder="0.00"
                              onFocus={() => {
                                focusedExtraIdRef.current = opt.id;
                              }}
                              onChange={(e) => handleExtraValueChange(opt.id, e.target.value)}
                              onBlur={() => {
                                focusedExtraIdRef.current = null;
                              }}
                              className="w-20 px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-right rounded border border-teal-300 bg-white focus:outline-hidden focus:border-teal-700"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <span className="text-[11px] text-stone-600">{distSummaryLabel}</span>
        )}
      </td>

      {/* 12. Dividir cant. / Valor */}
      <td className="py-2 px-3">
        {isSubRow ? (
          <span className="text-[11px] text-stone-400">—</span>
        ) : !isMultiCeco && activeExtras.length === 0 ? (
          <span className="text-[11px] text-stone-400">—</span>
        ) : (
          <div className="space-y-1.5 w-32">
            {isMultiCeco &&
              (canOperate && onUpdateExpenseItemOdoo ? (
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between gap-1 text-[10px] text-stone-500">
                    <span className="font-semibold">CECOs</span>
                    <span className="font-mono">{row.splitTotal || 2} lín.</span>
                  </div>
                  <input
                    type="number"
                    step="1"
                    min="2"
                    max="30"
                    value={localSplitText}
                    placeholder="Cant."
                    onFocus={() => {
                      splitFocusedRef.current = true;
                    }}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setLocalSplitText(raw);
                      const parsed = parseInt(raw, 10);
                      if (Number.isFinite(parsed) && parsed >= 2) {
                        const clamped = Math.min(30, parsed);
                        onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                          odooSplitCount: clamped,
                        });
                      }
                    }}
                    onBlur={() => {
                      splitFocusedRef.current = false;
                      const parsed = parseInt(localSplitText, 10);
                      const clamped = Number.isFinite(parsed)
                        ? Math.max(2, Math.min(30, parsed))
                        : 2;
                      setLocalSplitText(String(clamped));
                      onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                        odooSplitCount: clamped,
                      });
                    }}
                    aria-label="Dividir cantidad"
                    className="w-full px-2 py-1 text-[11px] font-mono tabular-nums text-right rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
                  />
                </div>
              ) : (
                <div className="font-mono text-[11px]">{row.odooSplitCount || 2} líneas</div>
              ))}

            {activeExtras.map((ex) => {
              const opt = resolvedCatalogs.expenseDistributions.find((d) => d.id === ex.optionId);
              const taxTag = opt?.naturaleza === 'bien' ? 'XB' : 'XO';
              const labelName = opt?.nombre || ex.optionId;
              return canOperate && onUpdateExpenseItemOdoo ? (
                <div key={ex.optionId} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-1 text-[10px] text-stone-500">
                    <span className="truncate font-semibold" title={labelName}>
                      {labelName}
                    </span>
                    <span className="font-mono shrink-0">{taxTag}</span>
                  </div>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max={origAmount}
                    value={localExtraValues[ex.optionId] ?? ''}
                    placeholder="Valor"
                    onFocus={() => {
                      focusedExtraIdRef.current = ex.optionId;
                    }}
                    onChange={(e) => handleExtraValueChange(ex.optionId, e.target.value)}
                    onBlur={() => {
                      focusedExtraIdRef.current = null;
                      const parsed = parseFloat(localExtraValues[ex.optionId] || '');
                      if (!Number.isFinite(parsed) || parsed <= 0) {
                        setLocalExtraValues((prev) => ({ ...prev, [ex.optionId]: '' }));
                      } else {
                        const clamped = Math.max(0, Math.min(origAmount, Math.round(parsed * 100) / 100));
                        setLocalExtraValues((prev) => ({ ...prev, [ex.optionId]: String(clamped) }));
                      }
                    }}
                    aria-label={`Valor ${labelName}`}
                    className="w-full px-2 py-1 text-[11px] font-mono tabular-nums text-right rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
                  />
                </div>
              ) : (
                <div key={ex.optionId} className="font-mono text-[11px] tabular-nums">
                  {labelName}: {ex.value.toFixed(2)}
                </div>
              );
            })}
          </div>
        )}
      </td>

      {/* 13. expense_type */}
      <td className="py-2 px-2.5">
        {!isSubRow && canOperate && onUpdateExpenseItemOdoo ? (
          <select
            value={row.expense_type}
            onChange={(e) =>
              onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                odooExpenseType: e.target.value as OdooExpenseType,
              })
            }
            aria-label="expense_type"
            className="px-2 py-1 text-[11px] font-semibold rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
          >
            <option value="Gasto">Gasto</option>
            <option value="Tarjeta">Tarjeta</option>
          </select>
        ) : (
          <span>{row.expense_type}</span>
        )}
      </td>

      {/* 14. Journal */}
      <td className="py-2 px-3 whitespace-nowrap text-zinc-700">{row.Journal}</td>

      {/* 15. vendor_ref */}
      <td className="py-2 px-2.5 font-mono whitespace-nowrap">
        {row.vendor_ref || '—'}
      </td>

      {/* 16. serial_number */}
      <td className="py-2 px-2.5 font-mono whitespace-nowrap">
        {row.serial_number || '—'}
      </td>

      {/* 17. payment_reference */}
      <td className="py-2 px-3 max-w-[200px]">
        <div className="truncate font-mono text-[11px]" title={row.payment_reference}>
          {row.payment_reference}
        </div>
      </td>

      {/* 18. l10n_gt_edi_doc_type */}
      <td className="py-2 px-3">
        {!isSubRow && canOperate && onUpdateExpenseItemOdoo ? (
          <select
            value={row.l10n_gt_edi_doc_type}
            onChange={(e) =>
              onUpdateExpenseItemOdoo(row.liquidationId, row.itemId, {
                odooDocType: e.target.value,
              })
            }
            aria-label="l10n_gt_edi_doc_type"
            className="w-48 px-2 py-1 text-[11px] rounded-lg border border-stone-200 bg-white focus:outline-hidden focus:border-teal-700"
          >
            {!resolvedCatalogs.docTypes.some(
              (d) => d.labelOdoo === row.l10n_gt_edi_doc_type
            ) && (
              <option value={row.l10n_gt_edi_doc_type}>
                {row.l10n_gt_edi_doc_type}
              </option>
            )}
            {resolvedCatalogs.docTypes
              .filter((d) => d.activo !== false)
              .map((d) => (
                <option key={d.id} value={d.labelOdoo}>
                  {d.labelOdoo}
                </option>
              ))}
          </select>
        ) : (
          <span className="text-[11px]">{row.l10n_gt_edi_doc_type}</span>
        )}
      </td>

      {/* 19. Operado por */}
      <td className="py-2 px-3 text-[11px] text-stone-500 whitespace-nowrap">
        {row.registeredByName || row.registeredByEmail || '—'}
      </td>
    </tr>
  );
};

const OdooCargaTableHeaderRow: React.FC = () => (
  <tr className="border-b border-stone-200 bg-[#141820] text-[10px] font-bold uppercase tracking-wider text-white">
    <th className="py-2.5 px-3 w-[200px] min-w-[200px] sticky left-0 z-20 bg-[#141820]">
      product_id
    </th>
    <th className="py-2.5 px-2.5 w-[116px] min-w-[116px] sticky left-[200px] z-20 bg-[#141820] text-right border-r border-white/15 shadow-[3px_0_8px_-3px_rgba(0,0,0,0.35)]">
      total_amount_currency
    </th>
    <th className="py-2.5 px-3 w-[200px] min-w-[200px]">
      tax_ids
    </th>
    <th className="py-2.5 px-3">name</th>
    <th className="py-2.5 px-2.5">Partner_id</th>
    <th className="py-2.5 px-3">analytic_distribution</th>
    <th className="py-2.5 px-3">Cecos (Dividir)</th>
    <th className="py-2.5 px-3">employee_id</th>
    <th className="py-2.5 px-2.5 text-center">date</th>
    <th className="py-2.5 px-2.5 text-center">currency_id</th>
    <th className="py-2.5 px-3">Distribuir gastos</th>
    <th className="py-2.5 px-3">Dividir cant. / Valor</th>
    <th className="py-2.5 px-2.5">expense_type</th>
    <th className="py-2.5 px-3">Journal</th>
    <th className="py-2.5 px-2.5">vendor_ref</th>
    <th className="py-2.5 px-2.5">serial_number</th>
    <th className="py-2.5 px-3">payment_reference</th>
    <th className="py-2.5 px-3">l10n_gt_edi_doc_type</th>
    <th className="py-2.5 px-3">Operado por</th>
  </tr>
);

interface StickyHorizontalScrollContainerProps {
  children: React.ReactNode;
  className?: string;
}

const StickyHorizontalScrollContainer: React.FC<StickyHorizontalScrollContainerProps> = ({
  children,
  className = '',
}) => {
  const topBarRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const syncingSourceRef = useRef<'top' | 'body' | null>(null);
  const [metrics, setMetrics] = useState({
    scrollWidth: 0,
    clientWidth: 0,
    atStart: true,
    atEnd: true,
  });

  const computeMetrics = (bodyEl: HTMLDivElement) => {
    const sw = bodyEl.scrollWidth;
    const cw = bodyEl.clientWidth;
    const maxScroll = Math.max(0, sw - cw);
    const sl = bodyEl.scrollLeft;
    return {
      scrollWidth: sw,
      clientWidth: cw,
      atStart: sl <= 1,
      atEnd: sl >= maxScroll - 1,
    };
  };

  useEffect(() => {
    const bodyEl = bodyRef.current;
    if (!bodyEl) return;

    const updateMetrics = () => {
      const next = computeMetrics(bodyEl);
      setMetrics((prev) =>
        prev.scrollWidth === next.scrollWidth &&
        prev.clientWidth === next.clientWidth &&
        prev.atStart === next.atStart &&
        prev.atEnd === next.atEnd
          ? prev
          : next
      );
    };

    updateMetrics();

    const ro = new ResizeObserver(updateMetrics);
    ro.observe(bodyEl);
    if (bodyEl.firstElementChild) {
      ro.observe(bodyEl.firstElementChild);
    }
    window.addEventListener('resize', updateMetrics);

    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateMetrics);
    };
  }, []);

  const hasOverflow = metrics.scrollWidth > metrics.clientWidth + 2;

  const handleBodyScroll = () => {
    const bodyEl = bodyRef.current;
    const topEl = topBarRef.current;
    if (!bodyEl) return;

    const next = computeMetrics(bodyEl);
    setMetrics((prev) =>
      prev.scrollWidth === next.scrollWidth &&
      prev.clientWidth === next.clientWidth &&
      prev.atStart === next.atStart &&
      prev.atEnd === next.atEnd
        ? prev
        : next
    );

    if (syncingSourceRef.current === 'top') {
      syncingSourceRef.current = null;
      return;
    }

    if (topEl) {
      const topMax = Math.max(1, topEl.scrollWidth - topEl.clientWidth);
      const bodyMax = Math.max(1, bodyEl.scrollWidth - bodyEl.clientWidth);
      syncingSourceRef.current = 'body';
      topEl.scrollLeft = (bodyEl.scrollLeft / bodyMax) * topMax;
      requestAnimationFrame(() => {
        if (syncingSourceRef.current === 'body') {
          syncingSourceRef.current = null;
        }
      });
    }
  };

  const handleTopScroll = () => {
    const bodyEl = bodyRef.current;
    const topEl = topBarRef.current;
    if (!bodyEl || !topEl) return;

    if (syncingSourceRef.current === 'body') {
      syncingSourceRef.current = null;
      return;
    }

    const topMax = Math.max(1, topEl.scrollWidth - topEl.clientWidth);
    const bodyMax = Math.max(1, bodyEl.scrollWidth - bodyEl.clientWidth);
    syncingSourceRef.current = 'top';
    bodyEl.scrollLeft = (topEl.scrollLeft / topMax) * bodyMax;
    const next = computeMetrics(bodyEl);
    setMetrics((prev) =>
      prev.scrollWidth === next.scrollWidth &&
      prev.clientWidth === next.clientWidth &&
      prev.atStart === next.atStart &&
      prev.atEnd === next.atEnd
        ? prev
        : next
    );
    requestAnimationFrame(() => {
      if (syncingSourceRef.current === 'top') {
        syncingSourceRef.current = null;
      }
    });
  };

  const scrollByStep = (delta: number) => {
    const bodyEl = bodyRef.current;
    if (!bodyEl) return;
    bodyEl.scrollBy({ left: delta, behavior: 'smooth' });
  };

  return (
    <div className={className}>
      {hasOverflow && (
        <div className="sticky top-0 z-20 bg-stone-50/95 backdrop-blur-xs border-b border-stone-200 px-3 py-1.5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => scrollByStep(-360)}
            disabled={metrics.atStart}
            title="Desplazar tabla hacia la izquierda"
            className="inline-flex items-center gap-0.5 px-2 py-1 text-[11px] font-bold text-zinc-800 bg-white hover:bg-teal-50 disabled:opacity-40 border border-stone-300 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Izq.</span>
          </button>

          <div
            ref={topBarRef}
            onScroll={handleTopScroll}
            aria-label="Barra superior de desplazamiento horizontal"
            className="flex-1 overflow-x-auto overflow-y-hidden h-4 rounded bg-stone-200/70"
          >
            <div style={{ width: `${Math.max(metrics.scrollWidth, 1)}px`, height: '1px' }} />
          </div>

          <button
            type="button"
            onClick={() => scrollByStep(360)}
            disabled={metrics.atEnd}
            title="Desplazar tabla hacia la derecha"
            className="inline-flex items-center gap-0.5 px-2 py-1 text-[11px] font-bold text-zinc-800 bg-white hover:bg-teal-50 disabled:opacity-40 border border-stone-300 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>Der.</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div ref={bodyRef} onScroll={handleBodyScroll} className="overflow-x-auto touch-scroll-x">
        {children}
      </div>
    </div>
  );
};

