import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'http';
import os from 'node:os';
import path from 'node:path';
import { getHeaderValue, verifyCallerFirebaseAuth } from '../_lib/firebaseAuth.ts';

export interface StagedClaraN8nBatch {
  batchId: string;
  receivedAtIso: string;
  source: string;
  stage: 'workmanager' | 'clara' | 'mixed';
  counts: {
    transactions: number;
    workManagerInvoices: number;
    wmResults: number;
    vendors: number;
    pdfs: number;
  };
  payload: unknown;
}

const QUEUE_FILE_PATH = path.join(os.tmpdir(), 'premex-clara-n8n-queue.json');
const MAX_QUEUED_BATCHES = 25;
const MAX_NORMAL_STRING_CHARS = 16_000;
const MAX_PDF_BASE64_CHARS = 13_500_000; // ~10 MB binary
const PDF_FIELD_KEYS = new Set([
  'pdfbase64',
  'pdf_base64',
  'archivobase64',
  'archivo_base64',
  'pdfdataurl',
  'pdf_data_url',
  'archivodataurl',
  'archivo_data_url',
  'attachmentbase64',
  'attachment_base64',
  'filebase64',
  'file_base64',
  'dataurl',
  'data_url',
  'pdf',
  'binarybase64',
]);

let memoryQueue: StagedClaraN8nBatch[] | null = null;

function constantTimeSecretMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeJsonValue(value: unknown, depth = 0, parentKey = ''): unknown {
  if (depth > 10) return null;
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    const keyLower = parentKey.toLowerCase();
    const limit = PDF_FIELD_KEYS.has(keyLower) ? MAX_PDF_BASE64_CHARS : MAX_NORMAL_STRING_CHARS;
    return value.length > limit ? value.slice(0, limit) : value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 2500).map((item) => sanitizeJsonValue(item, depth + 1, parentKey));
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      clean[k] = sanitizeJsonValue(v, depth + 1, k);
    }
    return clean;
  }
  return undefined;
}

function hasPdfAttachmentField(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const obj = entry as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (PDF_FIELD_KEYS.has(k.toLowerCase()) && typeof v === 'string' && v.trim().length > 32) {
      return true;
    }
  }
  return false;
}

function summarizeRawN8nPayload(raw: unknown): {
  source: string;
  stage: 'workmanager' | 'clara' | 'mixed';
  counts: StagedClaraN8nBatch['counts'];
  totalItems: number;
} {
  let root: unknown = raw;

  if (typeof root === 'string') {
    const trimmed = root
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      root = JSON.parse(trimmed);
    } catch {
      root = {};
    }
  }

  for (let i = 0; i < 3; i += 1) {
    if (root && typeof root === 'object' && !Array.isArray(root)) {
      const obj = root as Record<string, unknown>;
      if (typeof obj.output === 'string') {
        try {
          root = JSON.parse(
            obj.output
              .trim()
              .replace(/^```(?:json)?\s*/i, '')
              .replace(/\s*```$/i, '')
          );
          continue;
        } catch {
          // keep as-is
        }
      } else if (obj.output && typeof obj.output === 'object') {
        root = obj.output;
        continue;
      } else if (
        obj.payload &&
        typeof obj.payload === 'object' &&
        !('transactions' in obj) &&
        !('workManagerInvoices' in obj) &&
        !('facturasWm' in obj)
      ) {
        root = obj.payload;
        continue;
      } else if (
        obj.data &&
        typeof obj.data === 'object' &&
        !('transactions' in obj) &&
        !('workManagerInvoices' in obj) &&
        !('facturasWm' in obj)
      ) {
        root = obj.data;
        continue;
      }
    }
    break;
  }

  let txCount = 0;
  let wmInvCount = 0;
  let wmResCount = 0;
  let vendorCount = 0;
  let pdfCount = 0;
  let source = 'n8n-agent';

  if (Array.isArray(root)) {
    const unwrapped = root.map((el) =>
      el && typeof el === 'object' && 'json' in (el as Record<string, unknown>)
        ? (el as Record<string, unknown>).json
        : el
    );
    const hasContainer = unwrapped.some(
      (el) =>
        el &&
        typeof el === 'object' &&
        ('transactions' in (el as Record<string, unknown>) ||
          'workManagerInvoices' in (el as Record<string, unknown>) ||
          'wmInvoices' in (el as Record<string, unknown>) ||
          'facturasWm' in (el as Record<string, unknown>) ||
          'wmResults' in (el as Record<string, unknown>))
    );
    if (hasContainer) {
      unwrapped.forEach((el) => {
        if (!el || typeof el !== 'object') return;
        const c = el as Record<string, unknown>;
        if (typeof c.source === 'string' && c.source.trim()) source = c.source.trim();
        const txs = Array.isArray(c.transactions)
          ? c.transactions
          : Array.isArray(c.items)
          ? c.items
          : [];
        const wms = Array.isArray(c.workManagerInvoices)
          ? c.workManagerInvoices
          : Array.isArray(c.wmInvoices)
          ? c.wmInvoices
          : Array.isArray(c.facturasWm)
          ? c.facturasWm
          : [];
        const res = Array.isArray(c.wmResults)
          ? c.wmResults
          : Array.isArray(c.results)
          ? c.results
          : [];
        const vnds = Array.isArray(c.vendors) ? c.vendors : [];
        txCount += txs.length;
        wmInvCount += wms.length;
        wmResCount += res.length;
        vendorCount += vnds.length;
        txs.forEach((item) => {
          if (hasPdfAttachmentField(item)) pdfCount += 1;
        });
        wms.forEach((item) => {
          if (hasPdfAttachmentField(item)) pdfCount += 1;
        });
      });
    } else {
      txCount = unwrapped.length;
      unwrapped.forEach((item) => {
        if (hasPdfAttachmentField(item)) pdfCount += 1;
      });
    }
  } else {
    const obj = root && typeof root === 'object' ? (root as Record<string, unknown>) : {};
    if (typeof obj.source === 'string' && obj.source.trim()) {
      source = obj.source.trim();
    }
    const txArr = Array.isArray(obj.transactions)
      ? obj.transactions
      : Array.isArray(obj.gastos)
      ? obj.gastos
      : Array.isArray(obj.movimientos)
      ? obj.movimientos
      : Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.rows)
      ? obj.rows
      : [];
    const wmInvArr = Array.isArray(obj.workManagerInvoices)
      ? obj.workManagerInvoices
      : Array.isArray(obj.wmInvoices)
      ? obj.wmInvoices
      : Array.isArray(obj.facturasWm)
      ? obj.facturasWm
      : Array.isArray(obj.facturas_wm)
      ? obj.facturas_wm
      : [];
    const wmResArr = Array.isArray(obj.wmResults)
      ? obj.wmResults
      : Array.isArray(obj.results)
      ? obj.results
      : Array.isArray(obj.validacionesWm)
      ? obj.validacionesWm
      : [];
    const vendorsArr = Array.isArray(obj.vendors)
      ? obj.vendors
      : Array.isArray(obj.terceros)
      ? obj.terceros
      : [];

    txCount = txArr.length;
    wmInvCount = wmInvArr.length;
    wmResCount = wmResArr.length;
    vendorCount = vendorsArr.length;
    txArr.forEach((item) => {
      if (hasPdfAttachmentField(item)) pdfCount += 1;
    });
    wmInvArr.forEach((item) => {
      if (hasPdfAttachmentField(item)) pdfCount += 1;
    });
  }

  const hasWm = wmInvCount > 0 || wmResCount > 0;
  const hasClara = txCount > 0;
  const stage: 'workmanager' | 'clara' | 'mixed' =
    hasWm && !hasClara ? 'workmanager' : hasClara && !hasWm ? 'clara' : 'mixed';

  return {
    source,
    stage,
    counts: {
      transactions: txCount,
      workManagerInvoices: wmInvCount,
      wmResults: wmResCount,
      vendors: vendorCount,
      pdfs: pdfCount,
    },
    totalItems: txCount + wmInvCount + wmResCount + vendorCount,
  };
}

async function readQueue(): Promise<StagedClaraN8nBatch[]> {
  if (memoryQueue) return memoryQueue;
  try {
    const raw = await fs.readFile(QUEUE_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    memoryQueue = Array.isArray(parsed) ? parsed : [];
  } catch {
    memoryQueue = [];
  }
  return memoryQueue;
}

async function writeQueue(next: StagedClaraN8nBatch[]): Promise<void> {
  const bounded = next.slice(0, MAX_QUEUED_BATCHES);
  memoryQueue = bounded;
  try {
    await fs.writeFile(QUEUE_FILE_PATH, JSON.stringify(bounded), 'utf8');
  } catch {
    // Non-fatal in read-only serverless fs
  }
}

export function getWebhookSecretStatus(): { configured: boolean } {
  return {
    configured: Boolean(String(process.env.CLARA_N8N_WEBHOOK_SECRET || '').trim()),
  };
}

export function verifyN8nWebhookAuth(headers: Record<string, string | string[] | undefined>): {
  authorized: boolean;
  secretConfigured: boolean;
} {
  const expected = String(process.env.CLARA_N8N_WEBHOOK_SECRET || '').trim();
  if (!expected) {
    return { authorized: false, secretConfigured: false };
  }

  const authHeader = getHeaderValue(headers, 'authorization');
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const customSecret =
    getHeaderValue(headers, 'x-n8n-secret') || getHeaderValue(headers, 'x-api-key');
  const candidate = bearerToken || customSecret;

  return {
    authorized: constantTimeSecretMatch(candidate, expected),
    secretConfigured: true,
  };
}

export async function processN8nIngestGet(params: {
  headers: Record<string, string | string[] | undefined>;
}): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const caller = await verifyCallerFirebaseAuth(params.headers);
  if (!caller.authorized) {
    return {
      status: 401,
      body: { ok: false, error: caller.error || 'No autorizado.' },
    };
  }

  const queue = await readQueue();
  const { configured } = getWebhookSecretStatus();
  return {
    status: 200,
    body: {
      ok: true,
      schemaVersion: 'premex-clara-n8n-v1',
      secretConfigured: configured,
      pendingCount: queue.length,
      batches: queue,
    },
  };
}

export async function processN8nIngestPost(params: {
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
  dryRun?: boolean;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const authCheck = verifyN8nWebhookAuth(params.headers);
  if (!authCheck.secretConfigured) {
    return {
      status: 503,
      body: {
        ok: false,
        error:
          'El secreto CLARA_N8N_WEBHOOK_SECRET no está configurado en las variables de entorno del servidor.',
      },
    };
  }
  if (!authCheck.authorized) {
    return {
      status: 401,
      body: {
        ok: false,
        error:
          'No autorizado. Verifica el token Authorization: Bearer <CLARA_N8N_WEBHOOK_SECRET> o cabecera X-N8N-Secret.',
      },
    };
  }

  const sanitized = sanitizeJsonValue(params.body);
  const summary = summarizeRawN8nPayload(sanitized);

  if (summary.totalItems === 0) {
    return {
      status: 400,
      body: {
        ok: false,
        error:
          'El JSON recibido no contiene movimientos (transactions[]), facturas WM (workManagerInvoices[]), resultados (wmResults[]) ni terceros (vendors[]).',
        expectedSchemaVersion: 'premex-clara-n8n-v1',
      },
    };
  }

  if (params.dryRun) {
    return {
      status: 200,
      body: {
        ok: true,
        dryRun: true,
        schemaVersion: 'premex-clara-n8n-v1',
        secretConfigured: authCheck.secretConfigured,
        stage: summary.stage,
        counts: summary.counts,
        message: 'Payload válido y compatible con Automatización Clara.',
      },
    };
  }

  const batch: StagedClaraN8nBatch = {
    batchId: `n8n-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    receivedAtIso: new Date().toISOString(),
    source: summary.source,
    stage: summary.stage,
    counts: summary.counts,
    payload: sanitized,
  };

  const queue = await readQueue();
  await writeQueue([batch, ...queue]);

  return {
    status: 200,
    body: {
      ok: true,
      batchId: batch.batchId,
      receivedAtIso: batch.receivedAtIso,
      schemaVersion: 'premex-clara-n8n-v1',
      secretConfigured: authCheck.secretConfigured,
      stage: batch.stage,
      counts: batch.counts,
      message: `Lote ${batch.batchId} (${batch.stage}) recibido y encolado (${summary.counts.transactions} Clara, ${summary.counts.workManagerInvoices} WM, ${summary.counts.pdfs} PDFs).`,
    },
  };
}

export async function processN8nIngestDelete(params: {
  headers: Record<string, string | string[] | undefined>;
  batchId?: string;
  clearAll?: boolean;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const caller = await verifyCallerFirebaseAuth(params.headers);
  if (!caller.authorized) {
    return {
      status: 401,
      body: { ok: false, error: caller.error || 'No autorizado.' },
    };
  }

  const queue = await readQueue();
  if (params.clearAll) {
    await writeQueue([]);
    return {
      status: 200,
      body: { ok: true, clearedCount: queue.length, pendingCount: 0 },
    };
  }

  const targetId = String(params.batchId || '').trim();
  if (!targetId) {
    return {
      status: 400,
      body: { ok: false, error: 'Indica batchId o all=1 para confirmar consumo del lote.' },
    };
  }

  const next = queue.filter((b) => b.batchId !== targetId);
  await writeQueue(next);
  return {
    status: 200,
    body: {
      ok: true,
      removed: queue.length - next.length,
      pendingCount: next.length,
    },
  };
}

type VercelLikeReq = IncomingMessage & {
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
};
type VercelLikeRes = ServerResponse & {
  status?: (code: number) => VercelLikeRes;
  json?: (data: unknown) => void;
};

async function readJsonBody(req: VercelLikeReq): Promise<unknown> {
  if (req.body !== undefined) {
    if (typeof req.body === 'string' && req.body.trim()) {
      return JSON.parse(req.body);
    }
    return req.body;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res: VercelLikeRes, status: number, payload: Record<string, unknown>) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (typeof res.status === 'function') {
    const sRes = res.status(status);
    if (typeof sRes.json === 'function') {
      sRes.json(payload);
      return;
    }
  }
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

export default async function handler(req: VercelLikeReq, res: VercelLikeRes) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const urlObj = new URL(req.url || '/api/clara/n8n-ingest', 'http://localhost');
  const headers = req.headers as Record<string, string | string[] | undefined>;

  try {
    if (req.method === 'GET') {
      const result = await processN8nIngestGet({ headers });
      sendJson(res, result.status, result.body);
      return;
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const dryRun = urlObj.searchParams.get('mode') === 'validate';
      const result = await processN8nIngestPost({
        body,
        headers,
        dryRun,
      });
      sendJson(res, result.status, result.body);
      return;
    }

    if (req.method === 'DELETE') {
      const batchId = urlObj.searchParams.get('batchId') || undefined;
      const clearAll = urlObj.searchParams.get('all') === '1';
      const result = await processN8nIngestDelete({ headers, batchId, clearAll });
      sendJson(res, result.status, result.body);
      return;
    }

    sendJson(res, 405, { ok: false, error: 'Método no permitido.' });
  } catch {
    sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido.' });
  }
}
