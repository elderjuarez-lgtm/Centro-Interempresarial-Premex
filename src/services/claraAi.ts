import { auth } from './auth';
import {
  ensureDataUrlWithinLimit,
  optimizePdfDataUrlForUpload,
  prepareFileForExtraction,
  readFileAsDataUrl,
  splitPdfIntoPageChunks,
} from './viaticosInvoiceAi';

export interface ClaraExtractedInvoiceData {
  numeroFactura: string;
  serieDoc: string;
  cufe: string;
  fechaFactura: string;
  nitEmisor: string;
  razonSocialEmisor: string;
  moneda: string;
  subtotal: number;
  porcentajeImpuesto: number;
  impuesto: number;
  total: number;
  indicadorImpuestoSap: string;
  cuentaMayorSugerida: string;
  centroCostoSugerido: string;
  consultorTitular: string;
  descripcionSugerida: string;
  confianza: 'alta' | 'media' | 'baja';
  notasExtraccion: string;
  modelUsed?: string;
}

export interface ServerConnectivityProbeResult {
  target: 'clara' | 'workmanager';
  url: string;
  reachable: boolean;
  httpStatus: number | null;
  latencyMs: number;
  diagnosis: string;
}

export interface LocalAgentHealthResponse {
  ok: boolean;
  agent: string;
  runtime?: string;
  version: string;
  browserActive: boolean;
  claraUrl: string;
  workManagerUrl: string;
  wmMode?: string;
  timestamp: string;
}

export interface LocalAgentWmCheckItemResult {
  txId: string;
  numeroFactura: string;
  estado: 'radicada' | 'no_radicada' | 'inconsistencia' | 'pendiente';
  radicacionFecha?: string;
  mensaje: string;
}

function parseNum(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export async function extractClaraInvoiceFile(params: {
  file: File;
  expectedCurrency?: string;
  expectedAmount?: number;
  expectedMerchant?: string;
}): Promise<ClaraExtractedInvoiceData> {
  const rawUrl = await readFileAsDataUrl(params.file);
  const prepared = await prepareFileForExtraction(params.file, rawUrl);
  const safeMedia = await ensureDataUrlWithinLimit(prepared.dataUrl, prepared.mimeType);

  let uploadDataUrl = safeMedia.dataUrl;
  if (safeMedia.mimeType === 'application/pdf') {
    uploadDataUrl = await optimizePdfDataUrlForUpload(uploadDataUrl);
  }

  const postClaraRequest = async (dataUrlToSend: string, nameToSend: string) => {
    const authHeaders = await getBearerAuthHeaders();
    if (!authHeaders.Authorization) {
      throw new Error(
        'Inicia sesión con tu cuenta de Google para usar la lectura automática de facturas Clara.'
      );
    }
    const maxAttempts = 3;
    let lastRes: Response | null = null;
    let lastPayload: any = {};

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, attempt === 1 ? 1800 : 3200));
      }
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 55_000) : null;
      try {
        const res = await fetch('/api/clara/extract-invoice', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
          },
          signal: controller?.signal,
          body: JSON.stringify({
            base64Data: dataUrlToSend,
            mimeType: safeMedia.mimeType,
            fileName: nameToSend,
            expectedCurrency: params.expectedCurrency,
            expectedAmount: params.expectedAmount,
            expectedMerchant: params.expectedMerchant,
          }),
        });
        const payload = await res.json().catch(() => ({}));
        lastRes = res;
        lastPayload = payload;
        if (res.ok) return { res, payload };
        const isTransient = res.status === 502 || res.status === 503 || res.status === 504;
        if (!isTransient || attempt >= maxAttempts - 1) {
          return { res, payload };
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return { res: lastRes!, payload: lastPayload };
  };

  try {
    let { res, payload } = await postClaraRequest(uploadDataUrl, params.file.name);

    if (res.status === 413 && safeMedia.mimeType === 'application/pdf') {
      const split = await splitPdfIntoPageChunks(uploadDataUrl, 3_600_000, 2);
      if (split && split.chunks.length > 1) {
        const maxChunks = Math.min(split.chunks.length, 3);
        for (let i = 0; i < maxChunks; i++) {
          const chunk = split.chunks[i];
          if (chunk.dataUrl.length > 5_200_000) continue;
          const chunkAttempt = await postClaraRequest(
            chunk.dataUrl,
            `${params.file.name} (págs. ${chunk.fromPage}-${chunk.toPage})`
          );
          if (chunkAttempt.res.ok) {
            res = chunkAttempt.res;
            payload = chunkAttempt.payload;
            if (
              Number(payload?.extracted?.total || 0) > 0 ||
              String(payload?.extracted?.razonSocialEmisor || '').trim()
            ) {
              break;
            }
          }
        }
      }
    }

    if (!res.ok) {
      if (res.status === 413) {
        throw new Error(
          'El PDF supera el límite de transferencia de este servidor (~4.5 MB en Vercel para una sola página). Puedes comprimirlo o usar una versión multipágina.'
        );
      }
      throw new Error(payload?.error || `Error de extracción IA (HTTP ${res.status}).`);
    }

    const raw = payload?.extracted || {};
    const confRaw = String(raw.confianza || '').toLowerCase();
    const confianza: 'alta' | 'media' | 'baja' =
      confRaw === 'alta' || confRaw === 'baja' ? confRaw : 'media';

    const total = Math.max(0, parseNum(raw.total));
    const impuesto = Math.max(0, parseNum(raw.impuesto));
    const subtotalRaw = Math.max(0, parseNum(raw.subtotal));
    const subtotal = subtotalRaw > 0 ? subtotalRaw : Math.max(0, Math.round((total - impuesto) * 100) / 100);

    return {
      numeroFactura: String(raw.numeroFactura || '').trim(),
      serieDoc: String(raw.serieDoc || '').trim(),
      cufe: String(raw.cufe || '').trim(),
      fechaFactura: String(raw.fechaFactura || '').trim(),
      nitEmisor: String(raw.nitEmisor || '').trim(),
      razonSocialEmisor: String(raw.razonSocialEmisor || '').trim(),
      moneda: String(raw.moneda || 'COP').trim().toUpperCase(),
      subtotal,
      porcentajeImpuesto: Math.max(0, parseNum(raw.porcentajeImpuesto)),
      impuesto,
      total,
      indicadorImpuestoSap: String(raw.indicadorImpuestoSap || '').trim().toUpperCase(),
      cuentaMayorSugerida: String(raw.cuentaMayorSugerida || '').trim(),
      centroCostoSugerido: String(raw.centroCostoSugerido || '').trim(),
      consultorTitular: String(raw.consultorTitular || '').trim(),
      descripcionSugerida: String(raw.descripcionSugerida || '').trim(),
      confianza,
      notasExtraccion: String(raw.notasExtraccion || '').trim(),
      modelUsed: typeof payload?.modelUsed === 'string' ? payload.modelUsed : undefined,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('La extracción IA de la factura Clara excedió el tiempo de espera.');
    }
    throw err;
  }
}

export async function probeCorporatePortalsFromServer(
  target: 'all' | 'clara' | 'workmanager' = 'all'
): Promise<{ checkedAtIso: string; results: ServerConnectivityProbeResult[] }> {
  const authHeaders = await getBearerAuthHeaders();
  if (!authHeaders.Authorization) {
    throw new Error('Inicia sesión con tu cuenta de Google para probar conectividad de portales.');
  }
  const res = await fetch('/api/clara/probe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify({ target }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Error probando conectividad (HTTP ${res.status}).`);
  }
  return {
    checkedAtIso: String(payload.checkedAtIso || new Date().toISOString()),
    results: Array.isArray(payload.results) ? payload.results : [],
  };
}

function normalizeAgentUrl(rawUrl: string): string {
  const clean = String(rawUrl || 'http://127.0.0.1:4780').trim().replace(/\/+$/, '');
  return clean || 'http://127.0.0.1:4780';
}

export async function pingLocalAgent(
  agentUrl: string,
  bearerToken: string
): Promise<LocalAgentHealthResponse> {
  if (!bearerToken.trim()) {
    throw new Error('Ingresa el Token del Agente Puente (.env AGENT_TOKEN) antes de conectar.');
  }
  const base = normalizeAgentUrl(agentUrl);
  const res = await fetch(`${base}/health`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${bearerToken.trim()}`,
    },
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `El agente local respondió HTTP ${res.status}.`);
  }
  return payload as LocalAgentHealthResponse;
}

export async function openLocalAgentSession(
  agentUrl: string,
  bearerToken: string,
  target: 'clara' | 'workmanager'
): Promise<{ ok: boolean; openedUrl: string; message: string }> {
  const base = normalizeAgentUrl(agentUrl);
  const res = await fetch(`${base}/session/open`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken.trim()}`,
    },
    body: JSON.stringify({ target }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `No se pudo abrir sesión ${target} (HTTP ${res.status}).`);
  }
  return payload;
}

export async function runLocalAgentClaraExtract(
  agentUrl: string,
  bearerToken: string,
  period?: string
): Promise<{
  ok: boolean;
  engine?: string;
  extractedAtIso: string;
  rawTableRowsCount: number;
  rows: string[][];
  transactions?: Record<string, unknown>[];
}> {
  const base = normalizeAgentUrl(agentUrl);
  const res = await fetch(`${base}/clara/extract`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken.trim()}`,
    },
    body: JSON.stringify({ period }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Error extrayendo desde Clara (HTTP ${res.status}).`);
  }
  return payload;
}

export async function runLocalAgentWmCheck(
  agentUrl: string,
  bearerToken: string,
  invoices: Array<{
    txId: string;
    numeroFactura: string;
    nitEmisor?: string;
    total?: number;
    fecha?: string;
  }>
): Promise<{ ok: boolean; checkedAtIso: string; results: LocalAgentWmCheckItemResult[] }> {
  const base = normalizeAgentUrl(agentUrl);
  const res = await fetch(`${base}/wm/check-radicacion`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken.trim()}`,
    },
    body: JSON.stringify({ invoices }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Error verificando Work Manager (HTTP ${res.status}).`);
  }
  return payload;
}

export async function dispatchSapPackageToLocalAgent(
  agentUrl: string,
  bearerToken: string,
  packageData: unknown
): Promise<{ ok: boolean; savedFile: string; fullPath: string; itemsCount: number; message?: string }> {
  const base = normalizeAgentUrl(agentUrl);
  const res = await fetch(`${base}/sap/dispatch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken.trim()}`,
    },
    body: JSON.stringify({ packageData }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Error enviando paquete SAP al Agente (HTTP ${res.status}).`);
  }
  return payload;
}

export interface StagedN8nIngestBatch {
  batchId: string;
  receivedAtIso: string;
  source: string;
  stage?: 'workmanager' | 'clara' | 'mixed';
  counts: {
    transactions: number;
    workManagerInvoices: number;
    wmResults: number;
    vendors: number;
    pdfs?: number;
  };
  payload: unknown;
}

async function getBearerAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) return {};
  const idToken = await user.getIdToken().catch(() => '');
  return idToken ? { Authorization: `Bearer ${idToken}` } : {};
}

export async function fetchN8nQueuedBatches(): Promise<{
  ok: boolean;
  secretConfigured: boolean;
  pendingCount: number;
  batches: StagedN8nIngestBatch[];
}> {
  const authHeaders = await getBearerAuthHeaders();
  if (!authHeaders.Authorization) {
    return {
      ok: false,
      secretConfigured: false,
      pendingCount: 0,
      batches: [],
    };
  }
  const res = await fetch('/api/clara/n8n-ingest', {
    method: 'GET',
    headers: authHeaders,
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Error consultando cola n8n (HTTP ${res.status}).`);
  }
  return {
    ok: Boolean(payload.ok),
    secretConfigured: Boolean(payload.secretConfigured),
    pendingCount: Number(payload.pendingCount || 0),
    batches: Array.isArray(payload.batches) ? payload.batches : [],
  };
}

export async function ackN8nQueuedBatch(batchId?: string, clearAll = false): Promise<void> {
  const authHeaders = await getBearerAuthHeaders();
  if (!authHeaders.Authorization) {
    throw new Error('Inicia sesión para confirmar lotes recibidos desde n8n.');
  }
  const qs = clearAll
    ? '?all=1'
    : batchId
    ? `?batchId=${encodeURIComponent(batchId)}`
    : '';
  const res = await fetch(`/api/clara/n8n-ingest${qs}`, {
    method: 'DELETE',
    headers: authHeaders,
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => ({}));
    throw new Error(payload?.error || `Error confirmando lote n8n (HTTP ${res.status}).`);
  }
}

export async function dispatchClaraModelToRoute(params: {
  targetUrl: string;
  fileName: string;
  xlsxBase64: string;
  rows: unknown[];
  summary?: Record<string, unknown>;
  routeToken?: string;
}): Promise<{
  ok: boolean;
  upstreamStatus?: number;
  fileName: string;
  rowsCount: number;
  targetHost?: string;
  message: string;
}> {
  const authHeaders = await getBearerAuthHeaders();
  if (!authHeaders.Authorization) {
    throw new Error('Inicia sesión con tu cuenta Premex para enviar el archivo modelo a una ruta.');
  }
  const res = await fetch('/api/clara/dispatch-route', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(params),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Error enviando archivo modelo (HTTP ${res.status}).`);
  }
  return payload;
}


