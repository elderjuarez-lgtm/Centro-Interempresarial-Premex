import { activeFirebaseInfo } from './auth';
import {
  DriveUploadedFileItem,
  createDriveFolder,
  ensureGoogleDriveAccessToken,
  listDriveFolders,
  uploadBinaryToDriveFolder,
} from './googleDriveClara';
import {
  AccessControlPolicy,
  ModuleCompaniesMap,
  UserPermissionRecord,
} from '../types';

export const VAULT_ROOT_FOLDER_NAME = 'Premex 360 · Respaldos';
export const FIRESTORE_DOC_LIMIT_BYTES = 1_048_576;

export interface StorageLocationCard {
  id: string;
  layer: 'Firestore Cloud' | 'Navegador (IndexedDB)' | 'Navegador (localStorage)' | 'Servidor (/tmp)' | 'Google Workspace & Drive';
  title: string;
  destination: string;
  details: string;
  capacityNote: string;
}

export interface ModuleStorageUsageRow {
  moduleId: string;
  label: string;
  firestoreCollections: string[];
  bytesUsed: number;
  maxBytesPerDoc: number;
  usagePercent: number;
  keyCount: number;
  note: string;
}

export interface IndexedDbStoreStats {
  dbName: string;
  label: string;
  recordsCount: number;
  approxBinaryBytes: number;
}

export interface SuiteStorageInventory {
  capturedAtIso: string;
  totalLocalStorageBytes: number;
  moduleRows: ModuleStorageUsageRow[];
  indexedDbStores: IndexedDbStoreStats[];
  browserQuotaBytes: number | null;
  browserUsageBytes: number | null;
}

export const buildStorageArchitectureMap = (): StorageLocationCard[] => [
  {
    id: 'firestore-core',
    layer: 'Firestore Cloud',
    title: 'Base de Datos Central en Google Cloud Firestore',
    destination: `Proyecto: ${activeFirebaseInfo.projectId || 'august-ensign-514621-q6'} · BD: ${activeFirebaseInfo.databaseId}`,
    details:
      'Colecciones principales: reconciliations, closed_periods, company_directories (Intercompany); bank_reconciliations (Bancos); viaticos_workspaces y viaticos_receipts (Viáticos); activity_workspaces (Actividades); clara_workspaces y clara_receipts (Clara); user_permissions, app_settings y module_company_directories (Ajustes RBAC).',
    capacityNote:
      'Límite estricto de 1 MiB (1,048,576 bytes) por documento. Los PDFs y facturas se fragmentan automáticamente en bloques de hasta 36 partes (~18 MB por comprobante). En plan Spark gratuito hay cuotas diarias de lectura/escritura; en plan Blaze se expande bajo demanda.',
  },
  {
    id: 'browser-idb',
    layer: 'Navegador (IndexedDB)',
    title: 'Bóveda Local de Comprobantes e Imágenes',
    destination: 'IndexedDB: premex_viaticos_media_v1 y premex_clara_media_v1',
    details:
      'Copia local inmediata de las fotos de facturas, tickets y PDFs de WorkManager/Viáticos en el navegador actual mientras se sincronizan hacia Firestore o se compilan reportes PDF.',
    capacityNote:
      'Depende del espacio libre del disco y cuota del navegador (típicamente varios GB disponibles por origen).',
  },
  {
    id: 'browser-ls',
    layer: 'Navegador (localStorage)',
    title: 'Caché Rápido de Trabajo y Preferencias',
    destination: 'Claves locales por módulo (sin tokens OAuth)',
    details:
      'Respaldo instantáneo de movimientos, bancos, liquidaciones, matrices, catálogos Odoo y notas de trabajo para evitar pérdida de información si ocurre un corte de red o cuota Firestore. Nunca guarda contraseñas ni tokens de acceso Google.',
    capacityNote: 'Cuota estándar del navegador ~5–10 MB por dominio.',
  },
  {
    id: 'server-tmp',
    layer: 'Servidor (/tmp)',
    title: 'Bandeja Temporal de Webhooks n8n',
    destination: '/tmp/premex-n8n-facturas.json y /tmp/premex-clara-n8n-queue.json',
    details:
      'Búfer transitorio en el servidor para recibir facturas enviadas por n8n (máx. 200 facturas en Viáticos y 25 lotes en Clara) antes de que el usuario las importe a Firestore.',
    capacityNote: 'Almacenamiento efímero de tránsito; al importar se consolida en Firestore.',
  },
  {
    id: 'google-drive-vault',
    layer: 'Google Workspace & Drive',
    title: 'Bóveda Ilimitada Corporativa en Google Drive y Sheets',
    destination: `Carpeta raíz "${VAULT_ROOT_FOLDER_NAME}" en tu Google Drive`,
    details:
      'Almacena archivos JSON de respaldo integral de Premex 360, excels exportados y carpetas PDF de Clara/WorkManager directamente sobre la cuota de Google Drive de tu cuenta corporativa.',
    capacityNote:
      'Sin el límite de 1 MiB de Firestore: usa directamente la capacidad total de tu Google Workspace / Google Drive.',
  },
];

const MODULE_KEY_PREFIXES: {
  moduleId: string;
  label: string;
  firestoreCollections: string[];
  prefixes: string[];
  note: string;
}[] = [
  {
    moduleId: 'intercompany',
    label: 'Conciliación Intercompany',
    firestoreCollections: ['reconciliations', 'closed_periods', 'company_directories'],
    prefixes: ['centro_interempresarial_', 'premex_intercompany_'],
    note: 'Movimientos CXC/CXP, comentarios, meses cerrados y directorios de sociedades.',
  },
  {
    moduleId: 'bancos',
    label: 'Conciliación Bancaria',
    firestoreCollections: ['bank_reconciliations'],
    prefixes: ['premex_bank_'],
    note: 'Extractos, auxiliares SAP 00/01/02, partidas FBL3N y cierres mensuales.',
  },
  {
    moduleId: 'viaticos',
    label: 'Liquidación de Viáticos',
    firestoreCollections: ['viaticos_workspaces', 'viaticos_receipts'],
    prefixes: ['premex_viaticos_'],
    note: 'Liquidaciones, catálogos Odoo, consultores y cola n8n (los binarios pesados van a IndexedDB/receipts).',
  },
  {
    moduleId: 'actividades',
    label: 'Panel de Actividades',
    firestoreCollections: ['activity_workspaces'],
    prefixes: ['premex_activities_'],
    note: 'Actividades de cierre, responsables, ejecuciones y bitácoras de Gmail/Tasks.',
  },
  {
    moduleId: 'clara',
    label: 'Gestión TC Clara',
    firestoreCollections: ['clara_workspaces', 'clara_receipts'],
    prefixes: ['premex_clara_'],
    note: 'Transacciones Clara, facturas WorkManager, terceros, reglas y lotes.',
  },
  {
    moduleId: 'ajustes_rbac',
    label: 'Ajustes, Permisos y Catálogos',
    firestoreCollections: ['user_permissions', 'app_settings', 'module_company_directories'],
    prefixes: ['premex_rbac_', 'premex_module_companies_', 'premex360_'],
    note: 'Reglas por correo electrónico, política estricta y BD de sociedades por módulo.',
  },
];

function getUtf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return str.length * 2;
}

async function inspectIndexedDbStore(
  dbName: string,
  label: string
): Promise<IndexedDbStoreStats> {
  if (typeof indexedDB === 'undefined') {
    return { dbName, label, recordsCount: 0, approxBinaryBytes: 0 };
  }
  return new Promise((resolve) => {
    try {
      const openReq = indexedDB.open(dbName, 1);
      openReq.onupgradeneeded = () => {
        const database = openReq.result;
        if (!database.objectStoreNames.contains('receipts')) {
          database.createObjectStore('receipts', { keyPath: 'id' });
        }
      };
      openReq.onsuccess = () => {
        const database = openReq.result;
        if (!database.objectStoreNames.contains('receipts')) {
          database.close();
          resolve({ dbName, label, recordsCount: 0, approxBinaryBytes: 0 });
          return;
        }
        try {
          const tx = database.transaction('receipts', 'readonly');
          const store = tx.objectStore('receipts');
          const allReq = store.getAll();
          allReq.onsuccess = () => {
            const rows = Array.isArray(allReq.result) ? allReq.result : [];
            const approxBinaryBytes = rows.reduce((sum, item: any) => {
              const declared = Number(item?.size || 0);
              const dataUrlLen =
                typeof item?.dataUrl === 'string'
                  ? Math.round(item.dataUrl.length * 0.75)
                  : 0;
              return sum + Math.max(declared, dataUrlLen);
            }, 0);
            database.close();
            resolve({
              dbName,
              label,
              recordsCount: rows.length,
              approxBinaryBytes,
            });
          };
          allReq.onerror = () => {
            database.close();
            resolve({ dbName, label, recordsCount: 0, approxBinaryBytes: 0 });
          };
        } catch {
          database.close();
          resolve({ dbName, label, recordsCount: 0, approxBinaryBytes: 0 });
        }
      };
      openReq.onerror = () =>
        resolve({ dbName, label, recordsCount: 0, approxBinaryBytes: 0 });
    } catch {
      resolve({ dbName, label, recordsCount: 0, approxBinaryBytes: 0 });
    }
  });
}

export async function computeSuiteStorageInventory(): Promise<SuiteStorageInventory> {
  const bytesByModule = new Map<string, { bytes: number; keys: number }>();
  MODULE_KEY_PREFIXES.forEach((m) => bytesByModule.set(m.moduleId, { bytes: 0, keys: 0 }));

  let totalLocalStorageBytes = 0;

  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      const val = window.localStorage.getItem(key) || '';
      const entryBytes = getUtf8ByteLength(val);
      totalLocalStorageBytes += entryBytes;

      const matched = MODULE_KEY_PREFIXES.find((def) =>
        def.prefixes.some((prefix) => key.startsWith(prefix))
      );
      if (matched) {
        const cur = bytesByModule.get(matched.moduleId)!;
        cur.bytes += entryBytes;
        cur.keys += 1;
      }
    }
  }

  const moduleRows: ModuleStorageUsageRow[] = MODULE_KEY_PREFIXES.map((def) => {
    const stat = bytesByModule.get(def.moduleId) || { bytes: 0, keys: 0 };
    const usagePercent = Math.min(
      100,
      Math.round((stat.bytes / FIRESTORE_DOC_LIMIT_BYTES) * 1000) / 10
    );
    return {
      moduleId: def.moduleId,
      label: def.label,
      firestoreCollections: def.firestoreCollections,
      bytesUsed: stat.bytes,
      maxBytesPerDoc: FIRESTORE_DOC_LIMIT_BYTES,
      usagePercent,
      keyCount: stat.keys,
      note: def.note,
    };
  });

  const indexedDbStores = await Promise.all([
    inspectIndexedDbStore('premex_viaticos_media_v1', 'Comprobantes de Viáticos'),
    inspectIndexedDbStore('premex_clara_media_v1', 'Comprobantes y PDFs Clara'),
  ]);

  let browserQuotaBytes: number | null = null;
  let browserUsageBytes: number | null = null;
  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.estimate === 'function'
  ) {
    try {
      const estimate = await navigator.storage.estimate();
      browserQuotaBytes = typeof estimate.quota === 'number' ? estimate.quota : null;
      browserUsageBytes = typeof estimate.usage === 'number' ? estimate.usage : null;
    } catch {
      // Optional telemetry
    }
  }

  return {
    capturedAtIso: new Date().toISOString(),
    totalLocalStorageBytes,
    moduleRows,
    indexedDbStores,
    browserQuotaBytes,
    browserUsageBytes,
  };
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export interface SuiteVaultBackupContext {
  exportedByEmail: string;
  exportedByName: string;
  permissionRecords: UserPermissionRecord[];
  accessPolicy: AccessControlPolicy;
  moduleCompanyDatabases: ModuleCompaniesMap;
}

const isSafeBackupStorageKey = (key: string): boolean => {
  const lower = key.toLowerCase();
  if (
    lower.includes('token') ||
    lower.includes('secret') ||
    lower.includes('firebase:authuser')
  ) {
    return false;
  }
  return (
    key.startsWith('premex_') ||
    key.startsWith('premex360_') ||
    key.startsWith('centro_interempresarial_')
  );
};

export async function buildFullSuiteJsonArchive(
  ctx: SuiteVaultBackupContext
): Promise<{
  fileName: string;
  jsonString: string;
  bytesCount: number;
  keysCount: number;
}> {
  const workspaceStorage: Record<string, unknown> = {};
  let keysCount = 0;

  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !isSafeBackupStorageKey(key)) continue;
      const raw = window.localStorage.getItem(key);
      if (raw === null) continue;
      try {
        workspaceStorage[key] = JSON.parse(raw);
      } catch {
        workspaceStorage[key] = raw;
      }
      keysCount += 1;
    }
  }

  const inventory = await computeSuiteStorageInventory();
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `Premex_360_Backup_${stamp}.json`;

  const payload = {
    schema: 'premex-360-vault-v1',
    exportedAtIso: now.toISOString(),
    exportedBy: {
      email: ctx.exportedByEmail,
      name: ctx.exportedByName,
    },
    firebaseProject: {
      projectId: activeFirebaseInfo.projectId,
      databaseId: activeFirebaseInfo.databaseId,
    },
    settingsSnapshot: {
      accessPolicy: ctx.accessPolicy,
      permissionRecordsCount: ctx.permissionRecords.length,
      permissionRecords: ctx.permissionRecords,
      moduleCompanyDatabases: ctx.moduleCompanyDatabases,
    },
    storageInventory: inventory,
    workspaceStorage,
  };

  const jsonString = JSON.stringify(payload, null, 2);
  return {
    fileName,
    jsonString,
    bytesCount: getUtf8ByteLength(jsonString),
    keysCount,
  };
}

export function downloadJsonBackupFile(fileName: string, jsonString: string): void {
  const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function findOrCreateVaultRootFolder(): Promise<{
  id: string;
  name: string;
  webViewLink: string;
}> {
  const existing = await listDriveFolders({
    searchQuery: VAULT_ROOT_FOLDER_NAME,
    pageSize: 20,
  });
  const exact = existing.find(
    (f) => f.name.trim().toLowerCase() === VAULT_ROOT_FOLDER_NAME.toLowerCase()
  );
  if (exact) return exact;
  return createDriveFolder(VAULT_ROOT_FOLDER_NAME);
}

export async function uploadSuiteBackupToGoogleDrive(
  ctx: SuiteVaultBackupContext
): Promise<{
  file: DriveUploadedFileItem;
  folderName: string;
  folderWebViewLink: string;
  bytesCount: number;
  keysCount: number;
}> {
  await ensureGoogleDriveAccessToken();
  const folder = await findOrCreateVaultRootFolder();
  const archive = await buildFullSuiteJsonArchive(ctx);
  const bytes = new TextEncoder().encode(archive.jsonString);

  const uploaded = await uploadBinaryToDriveFolder({
    fileName: archive.fileName,
    mimeType: 'application/json',
    bytes,
    folderId: folder.id,
  });

  return {
    file: uploaded,
    folderName: folder.name,
    folderWebViewLink: folder.webViewLink,
    bytesCount: archive.bytesCount,
    keysCount: archive.keysCount,
  };
}
