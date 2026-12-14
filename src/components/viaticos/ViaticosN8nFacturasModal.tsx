import React, { useMemo, useState } from 'react';
import {
  Webhook,
  RefreshCw,
  CheckCircle2,
  Plus,
  Trash2,
  X,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Loader2,
  FileCheck2,
} from 'lucide-react';
import { N8nReceivedFactura, ViaticoLiquidation } from '../../types';
import { formatViaticoAmount } from '../../utils/viaticos';

interface ViaticosN8nFacturasModalProps {
  isOpen: boolean;
  onClose: () => void;
  facturas: N8nReceivedFactura[];
  activeLiquidation: ViaticoLiquidation | null;
  canOperate: boolean;
  isSyncing: boolean;
  tokenConfigured: boolean | null;
  lastSyncError: string | null;
  onRefreshFromServer: () => Promise<void>;
  onImportOne: (factura: N8nReceivedFactura) => void;
  onImportAllPending: () => void;
  onDeleteFactura: (id: string) => void;
  onClearImported: () => void;
}

export const ViaticosN8nFacturasModal: React.FC<ViaticosN8nFacturasModalProps> = ({
  isOpen,
  onClose,
  facturas,
  activeLiquidation,
  canOperate,
  isSyncing,
  tokenConfigured,
  lastSyncError,
  onRefreshFromServer,
  onImportOne,
  onImportAllPending,
  onDeleteFactura,
  onClearImported,
}) => {
  const [filterMode, setFilterMode] = useState<'all' | 'pendiente' | 'importada'>('all');
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const pendingCount = useMemo(
    () => facturas.filter((f) => f.estado === 'pendiente').length,
    [facturas]
  );
  const importedCount = useMemo(
    () => facturas.filter((f) => f.estado === 'importada').length,
    [facturas]
  );

  const filteredFacturas = useMemo(() => {
    if (filterMode === 'pendiente') return facturas.filter((f) => f.estado === 'pendiente');
    if (filterMode === 'importada') return facturas.filter((f) => f.estado === 'importada');
    return facturas;
  }, [facturas, filterMode]);

  const webhookUrl = useMemo(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return `${window.location.origin}/api/facturas`;
    }
    return '/api/facturas';
  }, []);

  const sampleJson = useMemo(
    () =>
      JSON.stringify(
        {
          fecha: '2026-12-14',
          serie: 'FD0887E5',
          numero: '3564651523',
          nit: '28155106',
          proveedor: 'La Paneria, S.A.',
          moneda: 'GTQ',
          impuesto: 23.25,
          total: 217.0,
          categoria: 'Alimentación',
          descripcion: 'Desayuno visita cliente',
        },
        null,
        2
      ),
    []
  );

  const handleCopy = (key: string, value: string) => {
    try {
      void navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  if (!isOpen) return null;

  const canImportIntoActive =
    canOperate && Boolean(activeLiquidation) && activeLiquidation?.estado === 'borrador';

  return (
    <div
      className="fixed inset-0 z-50 bg-zinc-950/50 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Facturas recibidas desde n8n"
    >
      <div className="bg-white rounded-2xl border border-stone-200 shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-stone-200 flex items-center justify-between gap-3 bg-stone-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0">
              <Webhook className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-zinc-900 truncate">
                Facturas recibidas (n8n)
              </h2>
              <p className="text-xs text-stone-500 truncate">
                {activeLiquidation
                  ? `Liquidación activa: ${activeLiquidation.lineaLiquidacion} · Sem #${activeLiquidation.semana}`
                  : 'Selecciona o abre una liquidación para importar facturas'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void onRefreshFromServer()}
              disabled={isSyncing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
            >
              {isSyncing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">Buscar nuevas</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar ventana"
              className="w-9 h-9 inline-flex items-center justify-center text-stone-500 hover:text-zinc-900 hover:bg-stone-200/60 rounded-xl transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filter & Bulk Action Toolbar */}
        <div className="px-4 sm:px-6 py-3 border-b border-stone-100 flex flex-wrap items-center justify-between gap-2.5 bg-white">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`px-3 py-1 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                filterMode === 'all'
                  ? 'bg-zinc-900 text-white'
                  : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
              }`}
            >
              Todas ({facturas.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('pendiente')}
              className={`px-3 py-1 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                filterMode === 'pendiente'
                  ? 'bg-teal-700 text-white'
                  : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
              }`}
            >
              Pendientes ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('importada')}
              className={`px-3 py-1 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                filterMode === 'importada'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
              }`}
            >
              Importadas ({importedCount})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSetupGuide((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-zinc-700 bg-stone-100 hover:bg-stone-200 rounded-lg transition-colors cursor-pointer"
            >
              <span>Conexión n8n</span>
              {showSetupGuide ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

            {canOperate && importedCount > 0 && (
              <button
                type="button"
                onClick={onClearImported}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-stone-600 hover:text-rose-700 bg-stone-100 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Limpiar importadas</span>
              </button>
            )}

            {canImportIntoActive && pendingCount > 0 && (
              <button
                type="button"
                onClick={onImportAllPending}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-xl transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Importar pendientes ({pendingCount})</span>
              </button>
            )}
          </div>
        </div>

        {/* Alerts */}
        {tokenConfigured === false && (
          <div className="mx-4 sm:mx-6 mt-3 px-3.5 py-2.5 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <div>
              Falta configurar <strong className="font-bold">N8N_FACTURAS_TOKEN</strong> en
              las variables de entorno / Secrets del servidor para aceptar envíos desde n8n.
            </div>
          </div>
        )}

        {lastSyncError && (
          <div className="mx-4 sm:mx-6 mt-3 px-3.5 py-2.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-900 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-700" />
            <span>{lastSyncError}</span>
          </div>
        )}

        {/* Collapsible n8n Webhook Setup Guide */}
        {showSetupGuide && (
          <div className="mx-4 sm:mx-6 mt-3 p-4 rounded-xl border border-stone-200 bg-stone-50/80 space-y-3 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1">
                <span className="font-bold text-zinc-700 block">Endpoint HTTP (POST)</span>
                <div className="flex items-center gap-1.5 bg-white border border-stone-200 rounded-lg px-2.5 py-1.5">
                  <code className="text-[11px] text-zinc-800 truncate flex-1">{webhookUrl}</code>
                  <button
                    type="button"
                    onClick={() => handleCopy('url', webhookUrl)}
                    className="p-1 text-stone-500 hover:text-teal-700 cursor-pointer shrink-0"
                    title="Copiar URL"
                  >
                    {copiedKey === 'url' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <span className="font-bold text-zinc-700 block">
                  Encabezado de seguridad requerido
                </span>
                <div className="flex items-center gap-1.5 bg-white border border-stone-200 rounded-lg px-2.5 py-1.5">
                  <code className="text-[11px] text-zinc-800 truncate flex-1">
                    Authorization: Bearer &lt;N8N_FACTURAS_TOKEN&gt;
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopy('hdr', 'Authorization: Bearer ')}
                    className="p-1 text-stone-500 hover:text-teal-700 cursor-pointer shrink-0"
                    title="Copiar encabezado"
                  >
                    {copiedKey === 'hdr' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                <p className="text-[11px] text-stone-500">
                  También acepta la cabecera <code className="font-mono">X-Facturas-Token</code>.
                </p>
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold text-zinc-700">
                  Ejemplo JSON aceptado (objeto único o arreglo)
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy('json', sampleJson)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 hover:text-teal-800 cursor-pointer"
                >
                  {copiedKey === 'json' ? (
                    <>
                      <Check className="w-3 h-3" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copiar ejemplo</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="bg-zinc-900 text-zinc-100 rounded-lg p-3 text-[11px] overflow-x-auto leading-relaxed">
                {sampleJson}
              </pre>
            </div>
          </div>
        )}

        {/* Body List / Table */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {filteredFacturas.length === 0 ? (
            <div className="py-12 px-4 text-center border-2 border-dashed border-stone-200 rounded-2xl bg-stone-50/50 space-y-2">
              <Webhook className="w-8 h-8 text-stone-400 mx-auto" />
              <p className="text-sm font-bold text-zinc-800">
                No hay facturas en esta vista
              </p>
              <p className="text-xs text-stone-500 max-w-md mx-auto">
                Cuando tu flujo de n8n envíe un JSON a <code className="font-mono">/api/facturas</code>,
                aparecerán aquí automáticamente para revisarlas e importarlas.
              </p>
              <button
                type="button"
                onClick={() => setShowSetupGuide(true)}
                className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-xl cursor-pointer"
              >
                <span>Ver datos de conexión n8n</span>
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredFacturas.map((fac) => {
                const isImported = fac.estado === 'importada';
                const extraEntries = fac.extraFields ? Object.entries(fac.extraFields) : [];
                return (
                  <div
                    key={fac.id}
                    className={`rounded-xl border p-3.5 transition-colors ${
                      isImported
                        ? 'border-emerald-200/80 bg-emerald-50/30'
                        : 'border-stone-200 bg-white hover:border-teal-700/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold rounded-md ${
                              isImported
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {isImported ? (
                              <>
                                <FileCheck2 className="w-3 h-3" />
                                <span>Importada</span>
                              </>
                            ) : (
                              <span>Pendiente</span>
                            )}
                          </span>

                          <span className="text-sm font-extrabold text-zinc-900 truncate">
                            {fac.proveedor || 'Proveedor sin nombre'}
                          </span>

                          {fac.nit && (
                            <span className="text-xs font-mono text-stone-500">
                              NIT {fac.nit}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600">
                          <span>
                            <strong className="text-zinc-800">Fecha:</strong>{' '}
                            {fac.fechaDoc || '—'}
                          </span>
                          <span>
                            <strong className="text-zinc-800">Doc:</strong>{' '}
                            {[fac.serieDoc, fac.noDoc].filter(Boolean).join('-') || '—'}
                          </span>
                          <span>
                            <strong className="text-zinc-800">Categoría:</strong> {fac.categoria}
                          </span>
                          {fac.sociedad && (
                            <span>
                              <strong className="text-zinc-800">Sociedad:</strong> {fac.sociedad}
                            </span>
                          )}
                          {fac.centroCosto && (
                            <span>
                              <strong className="text-zinc-800">C.C.:</strong> {fac.centroCosto}
                            </span>
                          )}
                        </div>

                        {fac.descripcionGasto && (
                          <p className="text-xs text-zinc-700 pt-0.5">{fac.descripcionGasto}</p>
                        )}

                        {extraEntries.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {extraEntries.map(([k, v]) => (
                              <span
                                key={k}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-stone-100 border border-stone-200 text-[11px] text-stone-700"
                              >
                                <span className="font-semibold text-zinc-800">{k}:</span>
                                <span className="truncate max-w-[180px]">{v}</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-col items-end gap-2 shrink-0">
                        <div className="text-right">
                          <div className="text-sm font-extrabold text-zinc-900 tabular-nums">
                            {formatViaticoAmount(fac.valorFactura, fac.moneda, true)}
                          </div>
                          <div className="text-[11px] text-stone-500 tabular-nums">
                            {fac.aplicaImpuestos
                              ? `IVA ${fac.porcentajeImpuesto}%: ${formatViaticoAmount(
                                  fac.montoImpuesto,
                                  fac.moneda,
                                  true
                                )}`
                              : 'Sin impuesto'}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          {canImportIntoActive && !isImported && (
                            <button
                              type="button"
                              onClick={() => onImportOne(fac)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Agregar a liquidación</span>
                            </button>
                          )}

                          {isImported && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 px-2 py-1">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>En liquidación</span>
                            </span>
                          )}

                          {canOperate && (
                            <button
                              type="button"
                              onClick={() => onDeleteFactura(fac.id)}
                              title="Eliminar factura recibida"
                              className="p-1.5 text-stone-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
