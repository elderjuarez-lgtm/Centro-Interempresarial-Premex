import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  activeFirebaseInfo,
  withFirestoreTimeout,
  fetchWithTimeout,
  isRecoverableFirestoreSdkError,
  isFirestoreQuotaExceededError,
  markFirestoreQuotaExceeded,
  isFirestoreQuotaCooldownActive,
  clearFirestoreQuotaCooldown,
  formatFirestoreQuotaErrorMessage,
} from './auth';
import { handleFirestoreError, OperationType } from './reconciliationStore';

export interface StoredClaraMedia {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl: string;
  createdAtIso: string;
  cloudSynced?: boolean;
}

const DB_NAME = 'premex_clara_media_v1';
const STORE_NAME = 'receipts';
const DB_VERSION = 1;
const RECEIPTS_COLLECTION = 'clara_receipts';
const DEFAULT_WORKSPACE_ID = 'premex-clara-principal';
const MAX_FIRESTORE_CHUNK_CHARS = 700_000;
const MAX_CHUNKS_PER_RECEIPT = 36;

const memoryFallback = new Map<string, StoredClaraMedia>();
const inFlightCloudReads = new Map<string, Promise<StoredClaraMedia | null>>();
const inFlightCloudWrites = new Map<
  string,
  Promise<{ cloudSynced: boolean; cloudError?: string }>
>();

const isValidReceiptDocId = (id: string): boolean =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveLocalClaraMedia(media: StoredClaraMedia): Promise<void> {
  memoryFallback.set(media.id, media);
  const database = await openMediaDb();
  if (!database) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = database.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(media);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function getLocalClaraMedia(id: string): Promise<StoredClaraMedia | null> {
  if (!id) return null;
  const cached = memoryFallback.get(id);
  if (cached) return cached;

  const database = await openMediaDb();
  if (!database) return null;

  return new Promise((resolve) => {
    try {
      const tx = database.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => {
        const result = (req.result as StoredClaraMedia | undefined) || null;
        if (result) memoryFallback.set(id, result);
        resolve(result);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function deleteLocalClaraMedia(id: string): Promise<void> {
  if (!id) return;
  memoryFallback.delete(id);
  const database = await openMediaDb();
  if (!database) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = database.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

const getRestBaseUrl = () => {
  const { projectId, databaseId } = activeFirebaseInfo;
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}`;
};

const toFirestoreValue = (val: unknown): unknown => {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  return { stringValue: String(val) };
};

const fromFirestoreValue = (val: Record<string, any> | undefined): any => {
  if (!val || typeof val !== 'object') return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  return undefined;
};

interface ReceiptDocData {
  id: string;
  parentReceiptId: string;
  chunkIndex: number;
  chunkCount: number;
  workspaceId: string;
  ownerId: string;
  ownerName?: string;
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl: string;
  createdAtIso: string;
}

async function fetchReceiptDocViaRest(docId: string): Promise<ReceiptDocData | null> {
  const user = auth.currentUser;
  if (!user || !isValidReceiptDocId(docId)) return null;
  const idToken = await user.getIdToken();
  const url = `${getRestBaseUrl()}/documents/${RECEIPTS_COLLECTION}/${encodeURIComponent(
    docId
  )}?key=${encodeURIComponent(activeFirebaseInfo.apiKey)}`;
  const res = await fetchWithTimeout(
    url,
    { headers: { Authorization: `Bearer ${idToken}` } },
    12000
  );
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error?.message || `Error HTTP ${res.status}`);
  }
  const raw = await res.json();
  const fields: Record<string, any> = {};
  Object.entries(raw.fields || {}).forEach(([k, v]) => {
    fields[k] = fromFirestoreValue(v as Record<string, any>);
  });
  if (!fields.dataUrl) return null;
  return {
    id: String(fields.id || docId),
    parentReceiptId: String(fields.parentReceiptId || docId),
    chunkIndex: Number(fields.chunkIndex || 0),
    chunkCount: Math.max(1, Number(fields.chunkCount || 1)),
    workspaceId: String(fields.workspaceId || DEFAULT_WORKSPACE_ID),
    ownerId: String(fields.ownerId || ''),
    ownerName: fields.ownerName ? String(fields.ownerName) : undefined,
    fileName: String(fields.fileName || 'factura.pdf'),
    mimeType: String(fields.mimeType || 'application/pdf'),
    size: Number(fields.size || 0),
    dataUrl: String(fields.dataUrl || ''),
    createdAtIso: String(fields.createdAtIso || new Date().toISOString()),
  };
}

async function fetchSingleReceiptDoc(docId: string): Promise<ReceiptDocData | null> {
  if (!isValidReceiptDocId(docId)) return null;
  const path = `${RECEIPTS_COLLECTION}/${docId}`;
  try {
    const ref = doc(db, RECEIPTS_COLLECTION, docId);
    const snap = await withFirestoreTimeout(getDoc(ref), 9000, path);
    if (!snap.exists()) return null;
    const d = snap.data();
    if (!d?.dataUrl) return null;
    return {
      id: String(d.id || docId),
      parentReceiptId: String(d.parentReceiptId || docId),
      chunkIndex: Number(d.chunkIndex || 0),
      chunkCount: Math.max(1, Number(d.chunkCount || 1)),
      workspaceId: String(d.workspaceId || DEFAULT_WORKSPACE_ID),
      ownerId: String(d.ownerId || ''),
      ownerName: d.ownerName ? String(d.ownerName) : undefined,
      fileName: String(d.fileName || 'factura.pdf'),
      mimeType: String(d.mimeType || 'application/pdf'),
      size: Number(d.size || 0),
      dataUrl: String(d.dataUrl || ''),
      createdAtIso: String(d.createdAtIso || new Date().toISOString()),
    };
  } catch (error) {
    if (isRecoverableFirestoreSdkError(error)) {
      return await fetchReceiptDocViaRest(docId);
    }
    handleFirestoreError(error, OperationType.GET, path);
    return null;
  }
}

async function writeSingleReceiptDoc(params: {
  docId: string;
  parentReceiptId: string;
  chunkIndex: number;
  chunkCount: number;
  workspaceId: string;
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl: string;
  createdAtIso: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sesión no iniciada para sincronizar PDF/soporte.');
  }
  if (!isValidReceiptDocId(params.docId) || !isValidReceiptDocId(params.parentReceiptId)) {
    throw new Error('Identificador de documento inválido.');
  }

  const path = `${RECEIPTS_COLLECTION}/${params.docId}`;
  const ownerName = String(user.displayName || user.email || 'Usuario').slice(0, 120);
  const safeFileName = String(params.fileName || 'factura.pdf').slice(0, 200);
  const safeMime = String(params.mimeType || 'application/pdf').slice(0, 80);
  const safeSize = Math.max(0, Math.min(20_000_000, Math.round(Number(params.size) || 0)));
  const safeCreatedIso = String(params.createdAtIso || new Date().toISOString()).slice(0, 60);
  const safeWorkspaceId = isValidReceiptDocId(params.workspaceId)
    ? params.workspaceId
    : DEFAULT_WORKSPACE_ID;

  const mutableFields = {
    ownerName,
    fileName: safeFileName,
    mimeType: safeMime,
    size: safeSize,
    chunkIndex: params.chunkIndex,
    chunkCount: params.chunkCount,
    workspaceId: safeWorkspaceId,
    dataUrl: params.dataUrl,
  };

  try {
    const ref = doc(db, RECEIPTS_COLLECTION, params.docId);
    const snap = await withFirestoreTimeout(getDoc(ref), 8500, path);
    if (snap.exists()) {
      await withFirestoreTimeout(
        updateDoc(ref, {
          ...mutableFields,
          updatedAt: serverTimestamp(),
        }),
        12000,
        path
      );
    } else {
      await withFirestoreTimeout(
        setDoc(ref, {
          id: params.docId,
          parentReceiptId: params.parentReceiptId,
          ownerId: user.uid,
          createdAtIso: safeCreatedIso,
          ...mutableFields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
        12000,
        path
      );
    }
  } catch (error) {
    if (isRecoverableFirestoreSdkError(error)) {
      const existing = await fetchReceiptDocViaRest(params.docId).catch(() => null);
      const isUpdate = Boolean(existing);
      const idToken = await user.getIdToken();
      const rawFields: Record<string, unknown> = isUpdate
        ? mutableFields
        : {
            id: params.docId,
            parentReceiptId: params.parentReceiptId,
            ownerId: user.uid,
            createdAtIso: safeCreatedIso,
            ...mutableFields,
          };

      const firestoreFields: Record<string, unknown> = {};
      Object.entries(rawFields).forEach(([k, v]) => {
        firestoreFields[k] = toFirestoreValue(v);
      });

      const { projectId, databaseId } = activeFirebaseInfo;
      const docName = `projects/${projectId}/databases/${databaseId}/documents/${RECEIPTS_COLLECTION}/${params.docId}`;
      const writeOp: Record<string, unknown> = {
        update: { name: docName, fields: firestoreFields },
        updateTransforms: isUpdate
          ? [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }]
          : [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
        currentDocument: { exists: isUpdate },
      };
      if (isUpdate) {
        writeOp.updateMask = {
          fieldPaths: [
            'ownerName',
            'fileName',
            'mimeType',
            'size',
            'chunkIndex',
            'chunkCount',
            'workspaceId',
            'dataUrl',
          ],
        };
      }

      const res = await fetchWithTimeout(
        `${getRestBaseUrl()}/documents:commit?key=${encodeURIComponent(activeFirebaseInfo.apiKey)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ writes: [writeOp] }),
        },
        15000
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const rawMsg = body?.error?.message || `Error HTTP ${res.status} en ${path}`;
        if (res.status === 429 || isFirestoreQuotaExceededError(rawMsg)) {
          markFirestoreQuotaExceeded();
          throw new Error(formatFirestoreQuotaErrorMessage(rawMsg));
        }
        throw new Error(rawMsg);
      }
      clearFirestoreQuotaCooldown();
    } else if (isFirestoreQuotaExceededError(error)) {
      markFirestoreQuotaExceeded();
      throw new Error(formatFirestoreQuotaErrorMessage(error));
    } else {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }
}

export async function uploadClaraMediaToCloud(
  media: StoredClaraMedia,
  workspaceId = DEFAULT_WORKSPACE_ID
): Promise<{ cloudSynced: boolean; cloudError?: string; media: StoredClaraMedia }> {
  if (!auth.currentUser || !isValidReceiptDocId(media.id)) {
    return { cloudSynced: false, media };
  }
  if (isFirestoreQuotaCooldownActive()) {
    return {
      cloudSynced: false,
      cloudError: formatFirestoreQuotaErrorMessage(),
      media,
    };
  }

  const existingWrite = inFlightCloudWrites.get(media.id);
  if (existingWrite) {
    const res = await existingWrite;
    return { ...res, media: memoryFallback.get(media.id) || media };
  }

  const task = (async (): Promise<{ cloudSynced: boolean; cloudError?: string }> => {
    try {
      const fullDataUrl = media.dataUrl;
      const chunks: string[] = [];
      for (let offset = 0; offset < fullDataUrl.length; offset += MAX_FIRESTORE_CHUNK_CHARS) {
        chunks.push(fullDataUrl.slice(offset, offset + MAX_FIRESTORE_CHUNK_CHARS));
      }
      if (chunks.length === 0) {
        return { cloudSynced: false, cloudError: 'El archivo PDF/soporte está vacío.' };
      }
      if (chunks.length > MAX_CHUNKS_PER_RECEIPT) {
        return {
          cloudSynced: false,
          cloudError:
            'El PDF excede el límite máximo de respaldo en la nube (~18 MB).',
        };
      }

      for (let i = 0; i < chunks.length; i++) {
        const chunkDocId = i === 0 ? media.id : `${media.id}__c${i}`;
        await writeSingleReceiptDoc({
          docId: chunkDocId,
          parentReceiptId: media.id,
          chunkIndex: i,
          chunkCount: chunks.length,
          workspaceId,
          fileName: media.fileName,
          mimeType: media.mimeType,
          size: media.size,
          dataUrl: chunks[i],
          createdAtIso: media.createdAtIso,
        });
      }

      const syncedRecord: StoredClaraMedia = {
        ...media,
        cloudSynced: true,
      };
      await saveLocalClaraMedia(syncedRecord);
      return { cloudSynced: true };
    } catch (err: any) {
      if (isFirestoreQuotaExceededError(err)) {
        markFirestoreQuotaExceeded();
        return { cloudSynced: false, cloudError: formatFirestoreQuotaErrorMessage(err) };
      }
      const message =
        err instanceof Error ? err.message : 'No se pudo respaldar el PDF en la nube.';
      return { cloudSynced: false, cloudError: message };
    } finally {
      inFlightCloudWrites.delete(media.id);
    }
  })();

  inFlightCloudWrites.set(media.id, task);
  const res = await task;
  return { ...res, media: memoryFallback.get(media.id) || media };
}

export async function fetchClaraMediaFromCloud(
  id: string
): Promise<StoredClaraMedia | null> {
  if (!id || !isValidReceiptDocId(id) || !auth.currentUser) return null;

  const existingRead = inFlightCloudReads.get(id);
  if (existingRead) return existingRead;

  const task = (async (): Promise<StoredClaraMedia | null> => {
    try {
      const head = await fetchSingleReceiptDoc(id);
      if (!head) return null;

      let fullDataUrl = head.dataUrl;
      if (head.chunkCount > 1) {
        const chunkPromises: Promise<ReceiptDocData | null>[] = [];
        for (let i = 1; i < head.chunkCount; i++) {
          chunkPromises.push(fetchSingleReceiptDoc(`${id}__c${i}`));
        }
        const chunkDocs = await Promise.all(chunkPromises);
        if (chunkDocs.some((c) => !c || !c.dataUrl)) {
          return null;
        }
        fullDataUrl = [head.dataUrl, ...chunkDocs.map((c) => c!.dataUrl)].join('');
      }

      const hydrated: StoredClaraMedia = {
        id: head.parentReceiptId || id,
        fileName: head.fileName,
        mimeType: head.mimeType,
        size: head.size,
        dataUrl: fullDataUrl,
        createdAtIso: head.createdAtIso,
        cloudSynced: true,
      };
      await saveLocalClaraMedia(hydrated);
      return hydrated;
    } catch (err) {
      console.warn('No se pudo descargar PDF Clara/WM desde Firestore:', err);
      return null;
    } finally {
      inFlightCloudReads.delete(id);
    }
  })();

  inFlightCloudReads.set(id, task);
  return task;
}

export async function saveClaraMedia(
  media: StoredClaraMedia,
  options?: { syncToCloud?: boolean; workspaceId?: string }
): Promise<{ cloudSynced: boolean; cloudError?: string; media: StoredClaraMedia }> {
  await saveLocalClaraMedia(media);
  if (options?.syncToCloud === false || !auth.currentUser) {
    return { cloudSynced: Boolean(media.cloudSynced), media };
  }
  return uploadClaraMediaToCloud(media, options?.workspaceId || DEFAULT_WORKSPACE_ID);
}

export async function getClaraMedia(
  id: string,
  options?: { skipCloud?: boolean }
): Promise<StoredClaraMedia | null> {
  if (!id) return null;
  const local = await getLocalClaraMedia(id);
  if (local) return local;
  if (options?.skipCloud || !auth.currentUser) return null;
  return fetchClaraMediaFromCloud(id);
}

export async function getClaraMediaBatch(
  ids: string[]
): Promise<Record<string, StoredClaraMedia>> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  const out: Record<string, StoredClaraMedia> = {};
  const missingIds: string[] = [];

  await Promise.all(
    uniqueIds.map(async (id) => {
      const local = await getLocalClaraMedia(id);
      if (local) {
        out[id] = local;
      } else {
        missingIds.push(id);
      }
    })
  );

  if (missingIds.length > 0 && auth.currentUser) {
    const CONCURRENCY = 5;
    for (let i = 0; i < missingIds.length; i += CONCURRENCY) {
      const slice = missingIds.slice(i, i + CONCURRENCY);
      const fetched = await Promise.all(slice.map((id) => fetchClaraMediaFromCloud(id)));
      fetched.forEach((item, idx) => {
        if (item) out[slice[idx]] = item;
      });
    }
  }

  return out;
}

export async function syncLocalClaraMediaToCloud(ids: string[]): Promise<number> {
  if (!auth.currentUser || ids.length === 0 || isFirestoreQuotaCooldownActive()) return 0;
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  let uploadedCount = 0;

  for (const id of uniqueIds) {
    if (isFirestoreQuotaCooldownActive()) break;
    const local = await getLocalClaraMedia(id);
    if (local && !local.cloudSynced) {
      const res = await uploadClaraMediaToCloud(local);
      if (res.cloudSynced) uploadedCount += 1;
    }
  }
  return uploadedCount;
}

export async function deleteClaraMedia(id: string): Promise<void> {
  if (!id) return;
  await deleteLocalClaraMedia(id);

  if (!auth.currentUser || !isValidReceiptDocId(id)) return;
  const path = `${RECEIPTS_COLLECTION}/${id}`;
  try {
    const headRef = doc(db, RECEIPTS_COLLECTION, id);
    const snap = await withFirestoreTimeout(getDoc(headRef), 6000, path).catch(() => null);
    const chunkCount = snap?.exists() ? Math.max(1, Number(snap.data()?.chunkCount || 1)) : 1;
    await deleteDoc(headRef).catch(() => {});
    for (let i = 1; i < chunkCount; i++) {
      await deleteDoc(doc(db, RECEIPTS_COLLECTION, `${id}__c${i}`)).catch(() => {});
    }
  } catch {
    // Non-fatal
  }
}

export function dataUrlToBlobUrl(dataUrl: string, fallbackMime = 'application/pdf'): string | null {
  try {
    if (!dataUrl || typeof dataUrl !== 'string') return null;
    if (!dataUrl.startsWith('data:')) {
      return null;
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const meta = dataUrl.slice(5, commaIdx);
    const base64 = dataUrl.slice(commaIdx + 1);
    const mimeMatch = meta.match(/^([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : fallbackMime;
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mime });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}
