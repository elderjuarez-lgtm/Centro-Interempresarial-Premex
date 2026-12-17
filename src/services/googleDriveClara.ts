import {
  ensureGoogleWorkspaceToken,
  getAccessToken,
  reconnectGoogleWorkspace,
  setAccessToken,
} from './auth';

export interface DriveFolderItem {
  id: string;
  name: string;
  webViewLink: string;
  modifiedTime?: string;
}

export interface DriveUploadedFileItem {
  id: string;
  name: string;
  webViewLink: string;
  mimeType: string;
}

export class DriveAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = 'DriveAuthError';
    this.status = status;
  }
}

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';

export const extractDriveFolderIdFromInput = (raw: string): string => {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const folderUrlMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderUrlMatch) return folderUrlMatch[1];
  const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idParamMatch) return idParamMatch[1];
  if (/^[a-zA-Z0-9_-]{8,120}$/.test(trimmed)) return trimmed;
  return '';
};

const requireToken = async (): Promise<string> => {
  const token =
    (await ensureGoogleWorkspaceToken({ interactive: true })) ||
    (await getAccessToken()) ||
    '';
  if (!token) {
    throw new DriveAuthError(
      'Conecta tu cuenta de Google Drive para consultar carpetas y cargar el archivo Excel.',
      401
    );
  }
  return token;
};

export const ensureGoogleDriveAccessToken = async (): Promise<string> => {
  const fresh = await ensureGoogleWorkspaceToken({ interactive: true });
  if (!fresh) {
    throw new DriveAuthError(
      'No se completó la conexión con Google Drive. Inténtalo nuevamente.',
      401
    );
  }
  return fresh;
};

const driveFetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
  const token = await requireToken();
  const buildHeaders = (tok: string): Record<string, string> => ({
    ...(init.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
      ? (init.headers as Record<string, string>)
      : {}),
    Authorization: `Bearer ${tok}`,
  });

  const res = await fetch(url, { ...init, headers: buildHeaders(token) });
  if (res.status !== 401) {
    return res;
  }

  setAccessToken(null);
  const renewed = await reconnectGoogleWorkspace({ forceConsent: false });
  if (!renewed) {
    return res;
  }
  return fetch(url, { ...init, headers: buildHeaders(renewed) });
};

const handleDriveResponseError = async (res: Response, fallbackMsg: string): Promise<never> => {
  const body = await res.json().catch(() => ({}));
  const msg = body?.error?.message || fallbackMsg || `Error Google Drive HTTP ${res.status}`;
  if (res.status === 401) {
    setAccessToken(null);
    throw new DriveAuthError(
      'Tu sesión de Google Drive expiró. Haz clic en "Conectar Google Drive" para continuar.',
      401
    );
  }
  if (res.status === 403) {
    throw new DriveAuthError(
      `Google Drive rechazó el permiso (${msg}). Verifica permisos de edición sobre la carpeta o reconecta Google Drive.`,
      403
    );
  }
  throw new Error(msg);
};

export const listDriveFolders = async (options?: {
  searchQuery?: string;
  pageSize?: number;
}): Promise<DriveFolderItem[]> => {
  const safeQuery = String(options?.searchQuery || '')
    .replace(/['\\]/g, '')
    .trim();
  const qParts = [
    "mimeType = 'application/vnd.google-apps.folder'",
    'trashed = false',
  ];
  if (safeQuery) {
    qParts.push(`name contains '${safeQuery}'`);
  }
  const params = new URLSearchParams({
    q: qParts.join(' and '),
    fields: 'files(id,name,webViewLink,modifiedTime)',
    orderBy: 'modifiedTime desc',
    pageSize: String(Math.min(100, Math.max(10, options?.pageSize || 50))),
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const res = await driveFetch(`${DRIVE_API_BASE}?${params.toString()}`);
  if (!res.ok) {
    await handleDriveResponseError(res, 'No se pudieron listar las carpetas de Google Drive.');
  }
  const data = await res.json();
  return Array.isArray(data.files)
    ? data.files.map((f: any) => ({
        id: String(f.id),
        name: String(f.name || 'Carpeta sin nombre'),
        webViewLink: String(f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`),
        modifiedTime: f.modifiedTime ? String(f.modifiedTime) : undefined,
      }))
    : [];
};

export const getDriveFolderMetadata = async (
  rawInput: string
): Promise<DriveFolderItem> => {
  const folderId = extractDriveFolderIdFromInput(rawInput);
  if (!folderId) {
    throw new Error('Ingresa un enlace válido de carpeta de Google Drive o su ID.');
  }
  const params = new URLSearchParams({
    fields: 'id,name,mimeType,webViewLink,trashed',
    supportsAllDrives: 'true',
  });
  const res = await driveFetch(
    `${DRIVE_API_BASE}/${encodeURIComponent(folderId)}?${params.toString()}`
  );
  if (!res.ok) {
    await handleDriveResponseError(res, 'No se encontró la carpeta indicada en Google Drive.');
  }
  const data = await res.json();
  if (data.trashed) {
    throw new Error('La carpeta seleccionada se encuentra en la papelera de Google Drive.');
  }
  if (data.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('El enlace o ID ingresado corresponde a un archivo, no a una carpeta.');
  }
  return {
    id: String(data.id),
    name: String(data.name || 'Carpeta Google Drive'),
    webViewLink: String(
      data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`
    ),
  };
};

export const createDriveFolder = async (
  name: string,
  parentFolderId?: string
): Promise<DriveFolderItem> => {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('Ingresa un nombre válido para la nueva carpeta en Google Drive.');
  }
  const metadata: Record<string, unknown> = {
    name: cleanName,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentFolderId?.trim()) {
    metadata.parents = [parentFolderId.trim()];
  }

  const params = new URLSearchParams({
    fields: 'id,name,webViewLink',
    supportsAllDrives: 'true',
  });
  const res = await driveFetch(`${DRIVE_API_BASE}?${params.toString()}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(metadata),
  });
  if (!res.ok) {
    await handleDriveResponseError(res, 'No se pudo crear la carpeta en Google Drive.');
  }
  const data = await res.json();
  return {
    id: String(data.id),
    name: String(data.name || cleanName),
    webViewLink: String(
      data.webViewLink || `https://drive.google.com/drive/folders/${data.id}`
    ),
  };
};

export const findExistingDriveFilesByName = async (
  folderId: string,
  fileName: string
): Promise<DriveUploadedFileItem[]> => {
  const safeName = fileName.replace(/['\\]/g, '').trim();
  const safeFolder = folderId.replace(/['\\]/g, '').trim();
  const q = `name = '${safeName}' and '${safeFolder}' in parents and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,webViewLink,mimeType)',
    pageSize: '10',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const res = await driveFetch(`${DRIVE_API_BASE}?${params.toString()}`);
  if (!res.ok) {
    await handleDriveResponseError(res, 'No se pudo validar archivos existentes en la carpeta.');
  }
  const data = await res.json();
  return Array.isArray(data.files)
    ? data.files.map((f: any) => ({
        id: String(f.id),
        name: String(f.name || fileName),
        webViewLink: String(
          f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`
        ),
        mimeType: String(f.mimeType || ''),
      }))
    : [];
};

export const findOrCreateChildFolder = async (
  parentFolderId: string,
  childName: string
): Promise<DriveFolderItem> => {
  const safeName = childName.replace(/['\\]/g, '').trim();
  const safeParent = parentFolderId.replace(/['\\]/g, '').trim();
  const q = `name = '${safeName}' and '${safeParent}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,webViewLink)',
    pageSize: '5',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const res = await driveFetch(`${DRIVE_API_BASE}?${params.toString()}`);
  if (res.ok) {
    const data = await res.json();
    if (Array.isArray(data.files) && data.files.length > 0) {
      const f = data.files[0];
      return {
        id: String(f.id),
        name: String(f.name || childName),
        webViewLink: String(
          f.webViewLink || `https://drive.google.com/drive/folders/${f.id}`
        ),
      };
    }
  }
  return createDriveFolder(childName, parentFolderId);
};

export const uploadBinaryToDriveFolder = async (params: {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  folderId: string;
  existingFileIdToOverwrite?: string;
}): Promise<DriveUploadedFileItem> => {
  const isOverwrite = Boolean(params.existingFileIdToOverwrite);

  const metadata: Record<string, unknown> = isOverwrite
    ? { name: params.fileName }
    : { name: params.fileName, parents: [params.folderId] };

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json; charset=UTF-8' })
  );
  const copyBuf = new Uint8Array(params.bytes.byteLength);
  copyBuf.set(params.bytes);
  form.append(
    'file',
    new Blob([copyBuf.buffer], { type: params.mimeType }),
    params.fileName
  );

  const queryParams = new URLSearchParams({
    uploadType: 'multipart',
    supportsAllDrives: 'true',
    fields: 'id,name,webViewLink,mimeType',
  });

  const targetUrl = isOverwrite
    ? `${DRIVE_UPLOAD_BASE}/${encodeURIComponent(
        params.existingFileIdToOverwrite!
      )}?${queryParams.toString()}`
    : `${DRIVE_UPLOAD_BASE}?${queryParams.toString()}`;

  const res = await driveFetch(targetUrl, {
    method: isOverwrite ? 'PATCH' : 'POST',
    body: form,
  });

  if (!res.ok) {
    await handleDriveResponseError(
      res,
      `No se pudo cargar "${params.fileName}" a Google Drive.`
    );
  }

  const data = await res.json();
  return {
    id: String(data.id),
    name: String(data.name || params.fileName),
    webViewLink: String(
      data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`
    ),
    mimeType: String(data.mimeType || params.mimeType),
  };
};

export const dataUrlToUint8Array = (
  dataUrl: string
): { bytes: Uint8Array; mimeType: string } | null => {
  try {
    if (!dataUrl || !dataUrl.startsWith('data:')) return null;
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const meta = dataUrl.slice(5, commaIdx);
    const base64 = dataUrl.slice(commaIdx + 1);
    const mimeMatch = meta.match(/^([^;]+)/);
    const mimeType = mimeMatch ? mimeMatch[1] : 'application/pdf';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { bytes, mimeType };
  } catch {
    return null;
  }
};
