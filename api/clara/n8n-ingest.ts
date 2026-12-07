import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'http';
import os from 'node:os';
import path from 'node:path';

export interface StagedClaraN8nBatch {
  batchId: string;
  receivedAtIso: string;
  source: string;
  counts: {
    transactions: number;
    workManagerInvoices: number;
    wmResults: number;
    vendors: number;
  };
  payload: unknown;
}

const QUEUE_FILE_PATH = path.join(os.tmpdir(), 'premex-clara-n8n-queue.json');
const MAX_QUEUED_BATCHES = 25;
let memoryQueue: StagedClaraN8nBatch[] | null = null;

function constantTimeSecretMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 10) return null;
  if (value === null || value === undefined) return value;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 2500).map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      clean[k] = sanitizeJsonValue(v, depth + 1);
    }
    return clean;
  }
  return undefined;
}

function summarizeRawN8nPayload(raw: unknown): {
  source: string;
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
      } else if (obj.payload && typeof obj.payload === 'object' && !('transactions' in obj)) {
        root = obj.payload;
        continue;
      } else if (obj.data && typeof obj.data === 'object' && !('transactions' in obj)) {
        root = obj.data;
        continue;
      }
    }
    break;
  }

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
          'wmResults' in (el as Record<string, unknown>))
    );
    if (hasContainer) {
      let txCount = 0;
      let wmInvCount = 0;
      let wmResCount = 0;
      let vendorCount = 0;
      unwrapped.forEach((el) => {
        if (!el || typeof el !== 'object') return;
        const c = el as Record<string, unknown>;
        if (Array.isArray(c.transactions)) txCount += c.transactions.length;
        if (Array.isArray(c.items)) txCount += c.items.length;
        if (Array.isArray(c.workManagerInvoices)) wmInvCount += c.workManagerInvoices.length;
        if (Array.isArray(c.wmInvoices)) wmInvCount += c.wmInvoices.length;
        if (Array.isArray(c.wmResults)) wmResCount += c.wmResults.length;
        if (Array.isArray(c.results)) wmResCount += c.results.length;
        if (Array.isArray(c.vendors)) vendorCount += c.vendors.length;
      });
      return {
        source: 'n8n-agent',
        counts: {
          transactions: txCount,
          workManagerInvoices: wmInvCount,
          wmResults: wmResCount,
          vendors: vendorCount,
        },
        totalItems: txCount + wmInvCount + wmResCount + vendorCount,
      };
    }

    return {
      source: 'n8n-agent',
      counts: {
        transactions: unwrapped.length,
        workManagerInvoices: 0,
        wmResults: 0,
        vendors: 0,
      },
      totalItems: unwrapped.length,
    };
  }

  const obj = root && typeof root === 'object' ? (root as Record<string, unknown>) : {};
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

  return {
    source: typeof obj.source === 'string' && obj.source.trim() ? obj.source.trim() : 'n8n-agent',
    counts: {
      transactions: txArr.length,
      workManagerInvoices: wmInvArr.length,
      wmResults: wmResArr.length,
      vendors: vendorsArr.length,
    },
    totalItems: txArr.length + wmInvArr.length + wmResArr.length + vendorsArr.length,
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
    // Non-fatal in read-only serverless fs; memoryQueue still preserves staged data for warm instance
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
    return { authorized: true, secretConfigured: false };
  }

  const authHeader = String(headers['authorization'] || headers['Authorization'] || '').trim();
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const customSecret = String(headers['x-n8n-secret'] || headers['X-N8N-Secret'] || '').trim();
  const candidate = bearerToken || customSecret;

  return {
    authorized: constantTimeSecretMatch(candidate, expected),
    secretConfigured: true,
  };
}

export async function processN8nIngestGet(): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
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
  if (!authCheck.authorized) {
    return {
      status: 401,
      body: {
        ok: false,
        error: 'No autorizado. Verifica el token Authorization: Bearer <CLARA_N8N_WEBHOOK_SECRET> o cabecera X-N8N-Secret.',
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
        counts: summary.counts,
        message: 'Payload válido y compatible con Clara WM.',
      },
    };
  }

  const batch: StagedClaraN8nBatch = {
    batchId: `n8n-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    receivedAtIso: new Date().toISOString(),
    source: summary.source,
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
      counts: batch.counts,
      message: `Lote ${batch.batchId} recibido y encolado para conciliación en Clara WM (${summary.counts.transactions} gastos, ${summary.counts.workManagerInvoices} facturas WM, ${summary.counts.wmResults} validaciones WM).`,
    },
  };
}

export async function processN8nIngestDelete(params: {
  batchId?: string;
  clearAll?: boolean;
}): Promise<{ status: number; body: Record<string, unknown> }> {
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

  try {
    if (req.method === 'GET') {
      const result = await processN8nIngestGet();
      sendJson(res, result.status, result.body);
      return;
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const dryRun = urlObj.searchParams.get('mode') === 'validate';
      const result = await processN8nIngestPost({
        body,
        headers: req.headers as Record<string, string | string[] | undefined>,
        dryRun,
      });
      sendJson(res, result.status, result.body);
      return;
    }

    if (req.method === 'DELETE') {
      const batchId = urlObj.searchParams.get('batchId') || undefined;
      const clearAll = urlObj.searchParams.get('all') === '1';
      const result = await processN8nIngestDelete({ batchId, clearAll });
      sendJson(res, result.status, result.body);
      return;
    }

    sendJson(res, 405, { ok: false, error: 'Método no permitido.' });
  } catch {
    sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido.' });
  }
}
