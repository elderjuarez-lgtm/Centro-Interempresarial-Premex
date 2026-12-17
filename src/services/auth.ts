import { initializeApp, getApps, getApp, FirebaseOptions } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  reauthenticateWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  signOut,
  User
} from 'firebase/auth';
import {
  Firestore,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
} from 'firebase/firestore';
import defaultFirebaseConfig from '../../firebase-applet-config.json';

const cleanEnvVal = (val?: string): string => {
  const trimmed = (val || '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (['n/a', 'na', 'none', 'null', 'undefined', 'ninguno', 'vacio'].includes(lower)) {
    return '';
  }
  return trimmed;
};

const sanitizeDatabaseId = (val?: string): string => {
  const cleaned = cleanEnvVal(val);
  if (!cleaned) return '';
  if (cleaned === '(default)' || cleaned.toLowerCase() === 'default') return '';
  // Firestore database IDs cannot contain '/' or spaces
  if (!/^[a-zA-Z0-9_-]+$/.test(cleaned)) return '';
  return cleaned;
};

const envApiKey = cleanEnvVal(import.meta.env.VITE_FIREBASE_API_KEY);
const envProjectId = cleanEnvVal(import.meta.env.VITE_FIREBASE_PROJECT_ID);
const hasCustomEnvConfig = Boolean(envApiKey && envProjectId);

const isSameDefaultProject =
  !hasCustomEnvConfig || envProjectId === defaultFirebaseConfig.projectId;

const firebaseConfig: FirebaseOptions = hasCustomEnvConfig
  ? {
      apiKey: envApiKey,
      authDomain:
        cleanEnvVal(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) ||
        (isSameDefaultProject ? defaultFirebaseConfig.authDomain : undefined),
      projectId: envProjectId,
      storageBucket:
        cleanEnvVal(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET) ||
        (isSameDefaultProject ? defaultFirebaseConfig.storageBucket : undefined),
      messagingSenderId:
        cleanEnvVal(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID) ||
        (isSameDefaultProject ? defaultFirebaseConfig.messagingSenderId : undefined),
      appId:
        cleanEnvVal(import.meta.env.VITE_FIREBASE_APP_ID) ||
        (isSameDefaultProject ? defaultFirebaseConfig.appId : undefined),
    }
  : defaultFirebaseConfig;

const defaultFirestoreDbId = (
  defaultFirebaseConfig as FirebaseOptions & { firestoreDatabaseId?: string }
).firestoreDatabaseId;
const envDatabaseId = sanitizeDatabaseId(import.meta.env.VITE_FIREBASE_DATABASE_ID);
const activeDatabaseId = hasCustomEnvConfig
  ? envDatabaseId || (isSameDefaultProject ? defaultFirestoreDbId : '')
  : sanitizeDatabaseId(defaultFirestoreDbId);

export const activeFirebaseInfo = {
  projectId: String(firebaseConfig.projectId || ''),
  apiKey: String(firebaseConfig.apiKey || ''),
  authDomain: String(firebaseConfig.authDomain || ''),
  databaseId: activeDatabaseId || '(default)',
  configSource: hasCustomEnvConfig ? 'env' : 'applet-config',
};

// Initialize Firebase only once
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Explicit in-memory cache (memoryLocalCache) avoids Firestore 13.3.0 IndexedDB/Target ID
// INTERNAL ASSERTION FAILED crashes in production, combined with long-polling for proxies.
export const db: Firestore = (() => {
  try {
    return initializeFirestore(
      app,
      {
        localCache: memoryLocalCache(),
        experimentalForceLongPolling: true,
        ignoreUndefinedProperties: true,
      },
      activeDatabaseId || undefined
    );
  } catch {
    return activeDatabaseId
      ? getFirestore(app, activeDatabaseId)
      : getFirestore(app);
  }
})();

// --- Central Active Firestore Listener Registry ---
// Guarantees every active onSnapshot is unsubscribed cleanly on unmount AND BEFORE signOut(),
// preventing Firestore 13.3.0 "Target ID already exists" and "INTERNAL ASSERTION FAILED".
const activeFirestoreUnsubscribers = new Set<() => void>();

export const registerFirestoreListener = (unsubscribe: () => void): (() => void) => {
  let disposed = false;
  const safeUnsubscribe = () => {
    if (disposed) return;
    disposed = true;
    activeFirestoreUnsubscribers.delete(safeUnsubscribe);
    try {
      unsubscribe();
    } catch {
      // Ignore cleanup errors when Firestore stream was already torn down
    }
  };
  activeFirestoreUnsubscribers.add(safeUnsubscribe);
  return safeUnsubscribe;
};

export const unsubscribeAllFirestoreListeners = (): void => {
  const snapshot = Array.from(activeFirestoreUnsubscribers);
  activeFirestoreUnsubscribers.clear();
  snapshot.forEach((unsub) => {
    try {
      unsub();
    } catch {
      // Ignore individual teardown errors
    }
  });
};

// --- Resilience Helpers (Prevent hung SDK promises / frozen "Publicando...") ---
export const withFirestoreTimeout = async <T>(
  promise: Promise<T>,
  ms = 8500,
  label = 'operación en Firestore'
): Promise<T> => {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<T>([
      promise,
      new Promise<T>((_, reject) => {
        timerId = setTimeout(() => {
          reject(new Error(`Timeout Firestore SDK (${ms}ms) en ${label}`));
        }, ms);
      }),
    ]);
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }
};

export const fetchWithTimeout = async (
  input: RequestInfo | URL,
  init: RequestInit = {},
  ms = 12000
): Promise<Response> => {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error(`Tiempo de espera agotado (${Math.round(ms / 1000)}s) al conectar con Firestore.`);
    }
    throw err;
  } finally {
    clearTimeout(timerId);
  }
};

export const isRecoverableFirestoreSdkError = (err: unknown): boolean => {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('client is offline') ||
    msg.includes('unavailable') ||
    msg.includes('network') ||
    msg.includes('failed to get document') ||
    msg.includes('timeout firestore sdk') ||
    msg.includes('internal assertion failed') ||
    msg.includes('target id already exists') ||
    msg.includes('unexpected state')
  );
};

// --- Firestore Daily Quota Circuit Breaker & Friendly Diagnostics ---
const FIRESTORE_QUOTA_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes backoff for automatic background writes
let firestoreQuotaBlockedUntilMs = 0;

export const isFirestoreQuotaExceededError = (err: unknown): boolean => {
  const raw = err instanceof Error ? `${err.name} ${err.message}` : String(err || '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('quota limit exceeded') ||
    lower.includes('quota exceeded') ||
    lower.includes('resource-exhausted') ||
    lower.includes('resource_exhausted') ||
    lower.includes('free daily write units') ||
    lower.includes('free_tier') ||
    lower.includes('error http 429')
  );
};

export const markFirestoreQuotaExceeded = (durationMs = FIRESTORE_QUOTA_COOLDOWN_MS): void => {
  firestoreQuotaBlockedUntilMs = Math.max(firestoreQuotaBlockedUntilMs, Date.now() + durationMs);
};

export const clearFirestoreQuotaCooldown = (): void => {
  firestoreQuotaBlockedUntilMs = 0;
};

export const isFirestoreQuotaCooldownActive = (): boolean =>
  Date.now() < firestoreQuotaBlockedUntilMs;

export const getFirestoreQuotaRemainingMinutes = (): number => {
  const rem = firestoreQuotaBlockedUntilMs - Date.now();
  return rem > 0 ? Math.max(1, Math.ceil(rem / 60000)) : 0;
};

export const formatFirestoreQuotaErrorMessage = (err?: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (raw && !isFirestoreQuotaExceededError(raw)) {
    return raw;
  }
  return (
    'Cuota diaria gratuita de escrituras en Firestore alcanzada (se restablece automáticamente mañana). ' +
    'Tus cambios están guardados localmente en este navegador sin pérdida de datos; usa "Guardar*" más adelante para respaldar en la nube.'
  );
};

export const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/tasks',
];

type GooglePromptMode = 'select_account' | 'silent_hint' | 'consent';

const buildGoogleProvider = (
  mode: GooglePromptMode,
  loginHint?: string | null
): GoogleAuthProvider => {
  const nextProvider = new GoogleAuthProvider();
  SCOPES.forEach((scope) => nextProvider.addScope(scope));
  const customParams: Record<string, string> = {
    include_granted_scopes: 'true',
  };
  if (mode === 'consent') {
    customParams.prompt = 'consent';
  } else if (mode === 'select_account') {
    customParams.prompt = 'select_account';
  }
  if (loginHint && loginHint.includes('@')) {
    customParams.login_hint = loginHint;
  }
  nextProvider.setCustomParameters(customParams);
  return nextProvider;
};

// Primary provider requests Google profile + Workspace scopes once; Google remembers prior grants without forcing consent again
const provider = buildGoogleProvider('select_account');

// Strictly in-memory OAuth access token cache (never stored in localStorage/sessionStorage)
const ACCESS_TOKEN_SOFT_TTL_MS = 53 * 60 * 1000;
let cachedAccessToken: string | null = null;
let cachedAccessTokenIssuedAtMs = 0;
let isSigningInFlag = false;
let inFlightReconnectPromise: Promise<string | null> | null = null;
const accessTokenListeners = new Set<(token: string | null) => void>();

const notifyAccessTokenListeners = (token: string | null): void => {
  accessTokenListeners.forEach((listener) => {
    try {
      listener(token);
    } catch {
      // Ignore subscriber errors
    }
  });
};

export const onAccessTokenChange = (
  listener: (token: string | null) => void
): (() => void) => {
  accessTokenListeners.add(listener);
  return () => {
    accessTokenListeners.delete(listener);
  };
};

export const initAuth = (
  onAuthChange?: (user: User | null, token: string | null) => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (!user) {
      cachedAccessToken = null;
      cachedAccessTokenIssuedAtMs = 0;
      notifyAccessTokenListeners(null);
    } else if (!cachedAccessToken && !isSigningInFlag) {
      cachedAccessToken = null;
      cachedAccessTokenIssuedAtMs = 0;
    }
    if (onAuthChange) {
      onAuthChange(user, user ? cachedAccessToken : null);
    }
  });
};

export const googleSignIn = async (options?: {
  forceConsent?: boolean;
  loginHint?: string | null;
}): Promise<{ user: User; accessToken: string } | null> => {
  try {
    isSigningInFlag = true;
    const mode: GooglePromptMode = options?.forceConsent
      ? 'consent'
      : options?.loginHint
      ? 'silent_hint'
      : 'select_account';
    const activeProvider =
      options?.forceConsent || options?.loginHint
        ? buildGoogleProvider(mode, options?.loginHint)
        : provider;

    const result = await signInWithPopup(auth, activeProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken || '';
    if (token) {
      cachedAccessToken = token;
      cachedAccessTokenIssuedAtMs = Date.now();
      notifyAccessTokenListeners(token);
    }
    return {
      user: result.user,
      accessToken: token,
    };
  } catch (error: any) {
    if (
      error?.code === 'auth/popup-closed-by-user' ||
      error?.code === 'auth/cancelled-popup-request'
    ) {
      return null;
    }
    console.error('Error al iniciar sesión con Google:', error);
    throw error;
  } finally {
    isSigningInFlag = false;
  }
};

export const reconnectGoogleWorkspace = async (options?: {
  forceConsent?: boolean;
}): Promise<string | null> => {
  if (inFlightReconnectPromise) {
    return inFlightReconnectPromise;
  }

  const runReconnect = async (): Promise<string | null> => {
    const activeUser = auth.currentUser;
    const hint = activeUser?.email || null;
    const mode: GooglePromptMode = options?.forceConsent
      ? 'consent'
      : hint
      ? 'silent_hint'
      : 'select_account';

    if (activeUser) {
      try {
        isSigningInFlag = true;
        const result = await reauthenticateWithPopup(
          activeUser,
          buildGoogleProvider(mode, hint)
        );
        const credential = GoogleAuthProvider.credentialFromResult(result);
        const token = credential?.accessToken || '';
        if (token) {
          cachedAccessToken = token;
          cachedAccessTokenIssuedAtMs = Date.now();
          notifyAccessTokenListeners(token);
        }
        return token || null;
      } catch (error: any) {
        if (
          error?.code === 'auth/popup-closed-by-user' ||
          error?.code === 'auth/cancelled-popup-request'
        ) {
          return null;
        }
        // Fallback to signInWithPopup only if reauthenticateWithPopup could not reuse the session
        if (
          error?.code !== 'auth/user-mismatch' &&
          error?.code !== 'auth/operation-not-allowed'
        ) {
          console.error('Error al renovar autorización de Google Workspace:', error);
          throw error;
        }
      } finally {
        isSigningInFlag = false;
      }
    }

    const res = await googleSignIn({
      forceConsent: Boolean(options?.forceConsent),
      loginHint: hint,
    });
    return res?.accessToken || null;
  };

  inFlightReconnectPromise = runReconnect().finally(() => {
    inFlightReconnectPromise = null;
  });
  return inFlightReconnectPromise;
};

export const ensureGoogleWorkspaceToken = async (options?: {
  interactive?: boolean;
  forceRefresh?: boolean;
  forceConsent?: boolean;
}): Promise<string | null> => {
  const tokenAgeMs = cachedAccessTokenIssuedAtMs > 0 ? Date.now() - cachedAccessTokenIssuedAtMs : 0;
  const isTokenFresh =
    Boolean(cachedAccessToken) &&
    (cachedAccessTokenIssuedAtMs === 0 || tokenAgeMs < ACCESS_TOKEN_SOFT_TTL_MS);

  if (!options?.forceRefresh && !options?.forceConsent && isTokenFresh && cachedAccessToken) {
    return cachedAccessToken;
  }

  if (!options?.interactive) {
    return isTokenFresh ? cachedAccessToken : null;
  }

  return reconnectGoogleWorkspace({ forceConsent: Boolean(options?.forceConsent) });
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const setAccessToken = (token: string | null) => {
  cachedAccessToken = token;
  cachedAccessTokenIssuedAtMs = token ? Date.now() : 0;
  notifyAccessTokenListeners(token);
};

export const logout = async () => {
  // Strictly detach all active Firestore onSnapshot listeners BEFORE revoking auth state
  unsubscribeAllFirestoreListeners();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await signOut(auth);
  cachedAccessToken = null;
  cachedAccessTokenIssuedAtMs = 0;
  notifyAccessTokenListeners(null);
};
