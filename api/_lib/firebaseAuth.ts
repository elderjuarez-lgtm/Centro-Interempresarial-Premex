import fsSync from 'node:fs';
import path from 'node:path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

let cachedFirebaseProjectId: string | null = null;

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
    cachedFirebaseProjectId =
      typeof parsed?.projectId === 'string' ? parsed.projectId.trim() : '';
  } catch {
    cachedFirebaseProjectId = '';
  }
  return cachedFirebaseProjectId;
}

function getFirebaseAdminAuth() {
  const projectId = resolveFirebaseProjectId();
  if (!projectId) return null;
  const app = getApps().length > 0 ? getApps()[0] : initializeApp({ projectId });
  return getAuth(app);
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

  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth) {
    return {
      authorized: false,
      status: 500,
      error: 'Configuración de autenticación Firebase no disponible en el servidor.',
    };
  }

  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    if (!email || decoded.email_verified !== true) {
      return {
        authorized: false,
        status: 403,
        error: 'Tu correo de Google debe estar verificado para operar este servicio.',
      };
    }
    return {
      authorized: true,
      uid: decoded.uid,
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
