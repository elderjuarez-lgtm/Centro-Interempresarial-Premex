import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';

const FALLBACK_FIREBASE_PROJECT_ID = 'ai-studio-centrointerempre-9979189b-0990-4938-a420-c66791dd46a0';
const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedFirebaseProjectId: string | null = null;
let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

export function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === target) {
      if (Array.isArray(v)) return String(v[0] || '').trim();
      return String(v || '').trim();
    }
  }
  return '';
}

function resolveFirebaseProjectId(): string {
  if (cachedFirebaseProjectId !== null) return cachedFirebaseProjectId;
  const fromEnv = String(
    process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || ''
  ).trim();
  if (fromEnv) {
    cachedFirebaseProjectId = fromEnv;
    return cachedFirebaseProjectId;
  }
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const raw = fsSync.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: unknown };
    if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
      cachedFirebaseProjectId = parsed.projectId.trim();
      return cachedFirebaseProjectId;
    }
  } catch {
    // Fallback to configured project ID below
  }
  cachedFirebaseProjectId = FALLBACK_FIREBASE_PROJECT_ID;
  return cachedFirebaseProjectId;
}

function decodeBase64UrlJson(segment: string): Record<string, any> {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const json = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(json) as Record<string, any>;
}

function decodeBase64UrlBuffer(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && now < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }
  const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL);
  if (!resp.ok) {
    throw new Error(`No se pudieron obtener certificados de Firebase (${resp.status}).`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  cachedCerts = {
    certs,
    expiresAt: now + ttlSec * 1000,
  };
  return certs;
}

export async function verifyCallerFirebaseAuth(
  headers: Record<string, string | string[] | undefined>
): Promise<{ authorized: boolean; status?: number; uid?: string; email?: string; error?: string }> {
  const rawAuth = getHeaderValue(headers, 'authorization');
  if (!rawAuth.toLowerCase().startsWith('bearer ')) {
    return {
      authorized: false,
      status: 401,
      error: 'Se requiere sesión autenticada (Authorization: Bearer <token>).',
    };
  }
  const idToken = rawAuth.slice(7).trim();
  if (!idToken) {
    return {
      authorized: false,
      status: 401,
      error: 'Token de autenticación vacío.',
    };
  }

  const projectId = resolveFirebaseProjectId();
  if (!projectId) {
    return {
      authorized: false,
      status: 500,
      error: 'Configuración de autenticación Firebase no disponible en el servidor.',
    };
  }

  try {
    const parts = idToken.split('.');
    if (parts.length !== 3) {
      throw new Error('Malformed JWT');
    }
    const [headerB64, payloadB64, sigB64] = parts;
    const header = decodeBase64UrlJson(headerB64);
    const payload = decodeBase64UrlJson(payloadB64);

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      throw new Error('Invalid JWT algorithm or kid');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) {
      throw new Error('Token expired');
    }
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
      throw new Error('Invalid iat');
    }
    if (payload.aud !== projectId) {
      throw new Error('Invalid audience');
    }
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
      throw new Error('Invalid issuer');
    }
    if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 128) {
      throw new Error('Invalid sub');
    }

    const certs = await fetchGooglePublicCerts();
    const pemCert = certs[header.kid];
    if (!pemCert) {
      cachedCerts = null;
      const freshCerts = await fetchGooglePublicCerts();
      const retryCert = freshCerts[header.kid];
      if (!retryCert) throw new Error('Unknown kid');
      const okRetry = crypto
        .createVerify('RSA-SHA256')
        .update(`${headerB64}.${payloadB64}`)
        .verify(retryCert, decodeBase64UrlBuffer(sigB64));
      if (!okRetry) throw new Error('Invalid signature');
    } else {
      const ok = crypto
        .createVerify('RSA-SHA256')
        .update(`${headerB64}.${payloadB64}`)
        .verify(pemCert, decodeBase64UrlBuffer(sigB64));
      if (!ok) throw new Error('Invalid signature');
    }

    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!email || payload.email_verified !== true) {
      return {
        authorized: false,
        status: 403,
        error: 'Tu correo de Google debe estar verificado para operar este servicio.',
      };
    }

    return {
      authorized: true,
      uid: payload.sub,
      email,
    };
  } catch {
    return {
      authorized: false,
      status: 401,
      error: 'Sesión inválida o expirada. Vuelve a iniciar sesión en la aplicación.',
    };
  }
}
