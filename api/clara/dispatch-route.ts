import dns from 'node:dns/promises';
import net from 'node:net';
import type { IncomingMessage, ServerResponse } from 'http';
import { verifyCallerFirebaseAuth } from '../_lib/firebaseAuth.ts';

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function isPrivateOrBlockedIpv6(ip: string): boolean {
  const low = ip.toLowerCase();
  if (low === '::' || low === '::1') return true;
  if (low.startsWith('::ffff:')) {
    const mappedV4 = low.slice(7);
    if (net.isIPv4(mappedV4)) return isPrivateOrBlockedIpv4(mappedV4);
  }
  if (low.startsWith('fc') || low.startsWith('fd')) return true; // ULA fc00::/7
  if (low.startsWith('fe80:')) return true; // link-local fe80::/10
  if (low.startsWith('ff')) return true; // multicast
  return false;
}

function isBlockedIpAddress(ip: string): boolean {
  const clean = ip.replace(/%.*$/, '').trim();
  const ver = net.isIP(clean);
  if (ver === 4) return isPrivateOrBlockedIpv4(clean);
  if (ver === 6) return isPrivateOrBlockedIpv6(clean);
  return true;
}

function matchesAllowedHost(hostname: string, allowedListRaw: string): boolean {
  const entries = allowedListRaw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return true;
  const hostLow = hostname.toLowerCase();
  return entries.some((pattern) => hostLow === pattern || hostLow.endsWith(`.${pattern}`));
}

export async function validateSafeExportTargetUrl(rawUrl: unknown): Promise<{
  valid: boolean;
  parsed?: URL;
  error?: string;
}> {
  const str = String(rawUrl || '').trim();
  if (!str) {
    return { valid: false, error: 'Indica la URL destino (https://...) para cargar el archivo modelo.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(str);
  } catch {
    return { valid: false, error: 'La URL destino no es válida.' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      error: 'Por seguridad, la ruta de destino externa debe usar protocolo HTTPS (https://...).',
    };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'La URL no debe contener credenciales incrustadas.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { valid: false, error: 'No se permiten direcciones locales o internas en esta ruta.' };
  }

  const allowedHostsEnv = String(process.env.CLARA_ROUTE_ALLOWED_HOSTS || '').trim();
  if (allowedHostsEnv && !matchesAllowedHost(host, allowedHostsEnv)) {
    return {
      valid: false,
      error: `El dominio ${host} no está autorizado en CLARA_ROUTE_ALLOWED_HOSTS.`,
    };
  }

  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      return { valid: false, error: 'No se permiten direcciones IP privadas, loopback o de metadatos.' };
    }
    return { valid: true, parsed };
  }

  try {
    const resolved = await dns.lookup(host, { all: true });
    if (!resolved || resolved.length === 0) {
      return { valid: false, error: `No se pudo resolver el host ${host}.` };
    }
    for (const addr of resolved) {
      if (isBlockedIpAddress(addr.address)) {
        return {
          valid: false,
          error: 'El destino resuelve a una IP privada o reservada no permitida.',
        };
      }
    }
  } catch {
    return { valid: false, error: `No se pudo validar la resolución DNS del host ${host}.` };
  }

  return { valid: true, parsed };
}

export async function processDispatchRoutePost(params: {
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const caller = await verifyCallerFirebaseAuth(params.headers);
  if (!caller.authorized) {
    return {
      status: 401,
      body: { ok: false, error: caller.error || 'No autorizado.' },
    };
  }

  const payload =
    params.body && typeof params.body === 'object' ? (params.body as Record<string, unknown>) : {};

  const targetCheck = await validateSafeExportTargetUrl(payload.targetUrl);
  if (!targetCheck.valid || !targetCheck.parsed) {
    return {
      status: 400,
      body: { ok: false, error: targetCheck.error || 'URL de ruta destino inválida.' },
    };
  }

  const fileName = String(payload.fileName || 'Archivo_Bot_SAP_Clara.xlsx').trim().slice(0, 180);
  const xlsxBase64 = typeof payload.xlsxBase64 === 'string' ? payload.xlsxBase64.trim() : '';
  const rows = Array.isArray(payload.rows) ? payload.rows.slice(0, 2500) : [];

  if (!xlsxBase64 && rows.length === 0) {
    return {
      status: 400,
      body: { ok: false, error: 'No hay registros ni archivo modelo para enviar a la ruta.' },
    };
  }

  const token =
    (typeof payload.routeToken === 'string' ? payload.routeToken.trim() : '') ||
    String(process.env.CLARA_ROUTE_DISPATCH_TOKEN || '').trim();

  const headersOut: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': 'Premex-Suite-Clara-Dispatcher/1.0',
  };
  if (token) {
    headersOut['Authorization'] = `Bearer ${token}`;
  }

  const outboundBody = {
    schemaVersion: 'premex-clara-modelo-v1',
    generatedAtIso: new Date().toISOString(),
    sentByEmail: caller.email || '',
    fileName,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xlsxBase64,
    rowsCount: rows.length,
    rows,
    summary: payload.summary && typeof payload.summary === 'object' ? payload.summary : undefined,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  try {
    const response = await fetch(targetCheck.parsed.toString(), {
      method: 'POST',
      headers: headersOut,
      body: JSON.stringify(outboundBody),
      redirect: 'error',
      signal: controller.signal,
    });

    const text = await response.text().catch(() => '');
    if (!response.ok) {
      return {
        status: 502,
        body: {
          ok: false,
          upstreamStatus: response.status,
          error: `La ruta destino respondió HTTP ${response.status}${text ? `: ${text.slice(0, 220)}` : ''}.`,
        },
      };
    }

    return {
      status: 200,
      body: {
        ok: true,
        upstreamStatus: response.status,
        fileName,
        rowsCount: rows.length,
        targetHost: targetCheck.parsed.host,
        message: `Archivo modelo (${fileName}, ${rows.length} filas) cargado correctamente en ${targetCheck.parsed.host} (HTTP ${response.status}).`,
      },
    };
  } catch (err: any) {
    const msg =
      err?.name === 'AbortError'
        ? 'Tiempo de espera agotado conectando con la ruta destino.'
        : err?.message || 'Error de red enviando el archivo modelo a la ruta.';
    return {
      status: 502,
      body: { ok: false, error: msg },
    };
  } finally {
    clearTimeout(timer);
  }
}

type VercelLikeReq = IncomingMessage & { body?: unknown };
type VercelLikeRes = ServerResponse & {
  status?: (code: number) => VercelLikeRes;
  json?: (data: unknown) => void;
};

async function readJsonBody(req: VercelLikeReq): Promise<unknown> {
  if (req.body !== undefined) {
    if (typeof req.body === 'string' && req.body.trim()) return JSON.parse(req.body);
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
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Método no permitido.' });
    return;
  }
  try {
    const body = await readJsonBody(req);
    const result = await processDispatchRoutePost({
      body,
      headers: req.headers as Record<string, string | string[] | undefined>,
    });
    sendJson(res, result.status, result.body);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido.' });
  }
}
