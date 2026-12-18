import { PDFDocument } from 'pdf-lib';
import { ViaticoCategory, ViaticoCurrency } from '../types';
import { auth } from './auth';
import {
  buildPdfFromRasterPages,
  compressHeavyPdfDataUrl,
  decodeDataUrlBytes,
  encodePdfBytesToDataUrl,
  getPdfPageCountSafely,
  RasterizedPdfPage,
  renderPdfPagesToJpegs,
} from './pdfRasterizer';
import {
  normalizeExtractedCategory,
  normalizeExtractedCurrency,
  roundMoney,
} from '../utils/viaticos';

export interface ExtractedInvoiceData {
  fechaDoc: string;
  serieDoc: string;
  noDoc: string;
  nit: string;
  proveedor: string;
  moneda: ViaticoCurrency;
  valorFactura: number;
  tipoCambioSugerido: number;
  aplicaImpuestos: boolean;
  porcentajeImpuesto: number;
  montoImpuesto: number;
  categoriaSugerida: ViaticoCategory;
  descripcionSugerida: string;
  confianza: 'alta' | 'media' | 'baja';
  notasExtraccion: string;
  tipoDocumentoSugerido?: string;
  indicadorImpuestoSugerido?: string;
  codigoGastoSugerido?: string;
  centroCostoDetectado?: string;
  modelUsed?: string;
  pageStart?: number;
  pageEnd?: number;
  extractedPdfDataUrl?: string;
  extractedPdfFileName?: string;
  extractedPdfSize?: number;
}

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i;
// Fast mobile upload budget (~650 KB JPEG <= 880k base64 chars) — crisp for OCR & single-doc Firestore sync
const MAX_SAFE_IMAGE_DATAURL_CHARS = 880_000;
// Threshold (~1.8 MB binary = 2.4M base64 chars) above which PDFs rasterize cleanly to crisp JPEGs for fast reliable OCR
const SAFE_DIRECT_PDF_CHARS = 2_400_000;
// Threshold (~10 MB binary = 13.5M base64 chars) for compacting single-invoice attached PDFs cleanly
const MAX_SINGLE_ATTACHMENT_PDF_CHARS = 13_500_000;
const MAX_CLOUD_SYNC_PDF_CHARS = 24_000_000;

export function detectInvoiceFileKind(file: File): {
  kind: 'pdf' | 'image' | 'unsupported';
  mimeType: string;
} {
  const rawMime = (file.type || '').trim().toLowerCase();
  const lowerName = (file.name || '').trim().toLowerCase();

  if (rawMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return { kind: 'pdf', mimeType: 'application/pdf' };
  }

  if (rawMime.startsWith('image/')) {
    return {
      kind: 'image',
      mimeType: rawMime === 'image/jpg' ? 'image/jpeg' : rawMime,
    };
  }

  if (IMAGE_EXT_REGEX.test(lowerName)) {
    if (lowerName.endsWith('.png')) return { kind: 'image', mimeType: 'image/png' };
    if (lowerName.endsWith('.webp')) return { kind: 'image', mimeType: 'image/webp' };
    if (lowerName.endsWith('.heic')) return { kind: 'image', mimeType: 'image/heic' };
    if (lowerName.endsWith('.heif')) return { kind: 'image', mimeType: 'image/heif' };
    return { kind: 'image', mimeType: 'image/jpeg' };
  }

  return { kind: 'unsupported', mimeType: rawMime || 'application/octet-stream' };
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Pure TypeScript JPEG APP1/EXIF Orientation reader (values 1..8).
 * Returns 1 when not present or not a JPEG.
 */
export function readJpegExifOrientation(bytes: Uint8Array): number {
  if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return 1;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;

  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset, false);
    offset += 2;
    if (marker === 0xffda || marker === 0xffd9) break;
    if (offset + 2 > view.byteLength) break;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2) break;

    if (marker === 0xffe1 && offset + segLen <= view.byteLength) {
      if (
        offset + 10 <= view.byteLength &&
        view.getUint32(offset + 2, false) === 0x45786966 &&
        view.getUint16(offset + 6, false) === 0x0000
      ) {
        const tiffStart = offset + 8;
        if (tiffStart + 8 <= view.byteLength) {
          const endianTag = view.getUint16(tiffStart, false);
          const little = endianTag === 0x4949;
          if (little || endianTag === 0x4d4d) {
            const firstIfdRel = view.getUint32(tiffStart + 4, little);
            const ifdStart = tiffStart + firstIfdRel;
            if (ifdStart + 2 <= view.byteLength) {
              const entries = view.getUint16(ifdStart, little);
              for (let i = 0; i < entries; i++) {
                const entryOff = ifdStart + 2 + i * 12;
                if (entryOff + 12 > view.byteLength) break;
                const tag = view.getUint16(entryOff, little);
                if (tag === 0x0112) {
                  const val = view.getUint16(entryOff + 8, little);
                  return val >= 1 && val <= 8 ? val : 1;
                }
              }
            }
          }
        }
      }
    }

    offset += segLen;
  }
  return 1;
}

function drawOrientedSourceToCanvas(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  orientation: number,
  maxDim: number,
  quality: number
): string | null {
  const swapsAxes = orientation >= 5 && orientation <= 8;
  const targetNaturalW = swapsAxes ? srcH : srcW;
  const targetNaturalH = swapsAxes ? srcW : srcH;

  let drawTotalW = targetNaturalW;
  let drawTotalH = targetNaturalH;
  if (drawTotalW > maxDim || drawTotalH > maxDim) {
    const ratio = Math.min(maxDim / drawTotalW, maxDim / drawTotalH);
    drawTotalW = Math.max(1, Math.round(drawTotalW * ratio));
    drawTotalH = Math.max(1, Math.round(drawTotalH * ratio));
  }

  const boxW = swapsAxes ? drawTotalH : drawTotalW;
  const boxH = swapsAxes ? drawTotalW : drawTotalH;

  const canvas = document.createElement('canvas');
  canvas.width = drawTotalW;
  canvas.height = drawTotalH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, drawTotalW, drawTotalH);

  switch (orientation) {
    case 2:
      ctx.transform(-1, 0, 0, 1, drawTotalW, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, drawTotalW, drawTotalH);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, drawTotalH);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, drawTotalW, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, drawTotalW, drawTotalH);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, drawTotalH);
      break;
    default:
      break;
  }

  ctx.drawImage(source, 0, 0, boxW, boxH);
  return canvas.toDataURL('image/jpeg', quality);
}

function encodeSourceToAdaptiveJpeg(
  source: CanvasImageSource,
  naturalWidth: number,
  naturalHeight: number,
  exifOrientation = 1
): string | null {
  const attempts: { maxDim: number; quality: number }[] = [
    { maxDim: 1650, quality: 0.82 },
    { maxDim: 1450, quality: 0.78 },
    { maxDim: 1280, quality: 0.72 },
    { maxDim: 1080, quality: 0.64 },
  ];

  let lastDataUrl: string | null = null;
  for (const step of attempts) {
    const encoded = drawOrientedSourceToCanvas(
      source,
      naturalWidth,
      naturalHeight,
      exifOrientation,
      step.maxDim,
      step.quality
    );
    if (!encoded) return lastDataUrl;
    lastDataUrl = encoded;
    if (encoded.length <= MAX_SAFE_IMAGE_DATAURL_CHARS) {
      return encoded;
    }
  }
  return lastDataUrl;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('IMAGE_DECODE_FAILED'));
    img.src = src;
  });
}

/**
 * Normalizes mobile camera photos, heavy screenshots, and oversized single PDFs:
 * - Explicitly reads EXIF Orientation and bakes upright vertical pixels without double-rotation
 * - Progressively compresses heavy images into sharp JPEGs optimized for crisp OCR
 * - Compacts oversized single PDFs (>10 MB) cleanly so heavy attachments preview & sync safely
 */
export async function prepareFileForExtraction(
  file: File,
  originalDataUrl: string
): Promise<{ dataUrl: string; mimeType: string }> {
  const detected = detectInvoiceFileKind(file);
  if (detected.kind === 'pdf') {
    if (originalDataUrl.length > MAX_SINGLE_ATTACHMENT_PDF_CHARS) {
      try {
        const compacted = await compressHeavyPdfDataUrl(originalDataUrl, {
          maxPages: 12,
          maxDim: 1500,
          quality: 0.74,
          maxCharsPerPage: 550_000,
        });
        if (compacted.dataUrl) {
          return { dataUrl: compacted.dataUrl, mimeType: 'application/pdf' };
        }
      } catch {
        // Keep original PDF dataUrl if raster compression fails
      }
    }
    return { dataUrl: originalDataUrl, mimeType: 'application/pdf' };
  }

  let exifOrientation = 1;
  try {
    const headerSlice = await file.slice(0, 128 * 1024).arrayBuffer();
    exifOrientation = readJpegExifOrientation(new Uint8Array(headerSlice));
  } catch {
    exifOrientation = 1;
  }

  if (typeof createImageBitmap === 'function') {
    try {
      const rawBitmap = await createImageBitmap(file, {
        imageOrientation: 'none',
      } as ImageBitmapOptions);
      try {
        const compressed = encodeSourceToAdaptiveJpeg(
          rawBitmap,
          rawBitmap.width,
          rawBitmap.height,
          exifOrientation
        );
        if (compressed) {
          return { dataUrl: compressed, mimeType: 'image/jpeg' };
        }
      } finally {
        rawBitmap.close?.();
      }
    } catch {
      try {
        const autoBitmap = await createImageBitmap(file, {
          imageOrientation: 'from-image',
        } as ImageBitmapOptions);
        try {
          const compressed = encodeSourceToAdaptiveJpeg(
            autoBitmap,
            autoBitmap.width,
            autoBitmap.height,
            1
          );
          if (compressed) {
            return { dataUrl: compressed, mimeType: 'image/jpeg' };
          }
        } finally {
          autoBitmap.close?.();
        }
      } catch {
        // Fall through to HTMLImageElement decoding
      }
    }
  }

  try {
    const img = await loadImageElement(originalDataUrl);
    const compressed = encodeSourceToAdaptiveJpeg(
      img,
      img.naturalWidth || img.width,
      img.naturalHeight || img.height,
      1
    );
    if (compressed) {
      return { dataUrl: compressed, mimeType: 'image/jpeg' };
    }
  } catch {
    // Fallback below if browser cannot decode
  }

  const fallbackMime =
    detected.kind === 'image' ? detected.mimeType : 'image/jpeg';
  return { dataUrl: originalDataUrl, mimeType: fallbackMime };
}

export async function ensureDataUrlWithinLimit(
  dataUrl: string,
  mimeType: string
): Promise<{ dataUrl: string; mimeType: string }> {
  const cleanMime = (mimeType || 'image/jpeg').toLowerCase();
  if (cleanMime === 'application/pdf') {
    return { dataUrl, mimeType: 'application/pdf' };
  }
  if (
    dataUrl.length <= MAX_SAFE_IMAGE_DATAURL_CHARS &&
    (cleanMime === 'image/jpeg' || cleanMime === 'image/png' || cleanMime === 'image/webp')
  ) {
    return { dataUrl, mimeType: cleanMime };
  }
  try {
    const img = await loadImageElement(dataUrl);
    const compressed = encodeSourceToAdaptiveJpeg(
      img,
      img.naturalWidth || img.width,
      img.naturalHeight || img.height,
      1
    );
    if (compressed) {
      return { dataUrl: compressed, mimeType: 'image/jpeg' };
    }
  } catch {
    // Keep original if image cannot be re-encoded
  }
  return { dataUrl, mimeType: cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime };
}

export async function rotateImageDataUrl90(
  dataUrl: string
): Promise<{ dataUrl: string; mimeType: string }> {
  const img = await loadImageElement(dataUrl);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;

  const maxDim = 1650;
  let drawW = srcW;
  let drawH = srcH;
  if (drawW > maxDim || drawH > maxDim) {
    const ratio = Math.min(maxDim / drawW, maxDim / drawH);
    drawW = Math.max(1, Math.round(drawW * ratio));
    drawH = Math.max(1, Math.round(drawH * ratio));
  }

  const canvas = document.createElement('canvas');
  canvas.width = drawH;
  canvas.height = drawW;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo rotar la imagen en este navegador.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);

  let rotated = canvas.toDataURL('image/jpeg', 0.84);
  if (rotated.length > MAX_SAFE_IMAGE_DATAURL_CHARS) {
    rotated = canvas.toDataURL('image/jpeg', 0.72);
  }
  return { dataUrl: rotated, mimeType: 'image/jpeg' };
}

function parseSafeNumber(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const str = String(val ?? '').trim().replace(/[^\d.,-]/g, '');
  if (!str) return 0;
  const normalized =
    str.includes(',') && str.includes('.')
      ? str.lastIndexOf(',') > str.lastIndexOf('.')
        ? str.replace(/\./g, '').replace(',', '.')
        : str.replace(/,/g, '')
      : str.includes(',') && !str.includes('.')
      ? /,\d{1,2}$/.test(str)
        ? str.replace(',', '.')
        : str.replace(/,/g, '')
      : str;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : 0;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function optimizePdfDataUrlForUpload(dataUrl: string): Promise<string> {
  if (!dataUrl || dataUrl.length <= SAFE_DIRECT_PDF_CHARS) {
    return dataUrl;
  }
  try {
    const pdfBytes = decodeDataUrlBytes(dataUrl);
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const repackedBytes = await doc.save({ useObjectStreams: true });
    const repackedUrl = encodePdfBytesToDataUrl(repackedBytes);
    if (repackedUrl && repackedUrl.length < dataUrl.length) {
      return repackedUrl;
    }
  } catch {
    // Keep original PDF data URL if repacking fails
  }
  return dataUrl;
}

export async function splitPdfIntoPageChunks(
  dataUrl: string,
  maxChunkChars = SAFE_DIRECT_PDF_CHARS,
  maxPagesPerChunk = 2
): Promise<{ chunks: { dataUrl: string; fromPage: number; toPage: number }[]; totalPages: number } | null> {
  try {
    const pdfBytes = decodeDataUrlBytes(dataUrl);
    const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const totalPages = Math.max(1, srcDoc.getPageCount());
    if (totalPages <= 1) {
      return { chunks: [{ dataUrl, fromPage: 1, toPage: 1 }], totalPages: 1 };
    }

    const chunks: { dataUrl: string; fromPage: number; toPage: number }[] = [];
    let pageCursor = 0;
    while (pageCursor < totalPages) {
      let span = Math.min(maxPagesPerChunk, totalPages - pageCursor);
      let builtDataUrl = '';
      while (span >= 1) {
        const chunkDoc = await PDFDocument.create();
        const indices = Array.from({ length: span }, (_, k) => pageCursor + k);
        const copiedPages = await chunkDoc.copyPages(srcDoc, indices);
        copiedPages.forEach((p) => chunkDoc.addPage(p));
        const bytes = await chunkDoc.save({ useObjectStreams: true });
        const candidateUrl = encodePdfBytesToDataUrl(bytes);
        if (candidateUrl.length <= maxChunkChars || span === 1) {
          builtDataUrl = candidateUrl;
          break;
        }
        span -= 1;
      }
      chunks.push({
        dataUrl: builtDataUrl,
        fromPage: pageCursor + 1,
        toPage: pageCursor + span,
      });
      pageCursor += span;
    }
    return { chunks, totalPages };
  } catch {
    return null;
  }
}

async function postExtractionApiRequest(params: {
  bodyPayload: Record<string, unknown>;
  timeoutMs?: number;
  maxAttempts?: number;
}): Promise<{ status: number; payload: any; errorMessage?: string }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error(
      'Inicia sesión con tu cuenta de Google para usar la lectura automática de facturas.'
    );
  }
  const idToken = await user.getIdToken();
  const requestBody = JSON.stringify(params.bodyPayload);
  const maxAttempts = params.maxAttempts ?? 2;
  const timeoutMs = params.timeoutMs ?? 52_000;

  let response: Response | null = null;
  let payload: any = {};

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await waitMs(1200);
    }

    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

    try {
      response = await fetch('/api/viaticos/extract-invoice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: requestBody,
        signal: controller?.signal,
      });
    } catch (err: any) {
      if (timeoutId) clearTimeout(timeoutId);
      if (attempt < maxAttempts - 1) continue;
      if (err?.name === 'AbortError') {
        return {
          status: 504,
          payload: {},
          errorMessage:
            'La lectura tardó más de lo esperado. Presiona "Reintentar lectura IA".',
        };
      }
      return {
        status: 502,
        payload: {},
        errorMessage:
          'No se pudo conectar con el servidor de lectura IA. Verifica tu conexión y presiona "Reintentar lectura IA".',
      };
    }

    if (timeoutId) clearTimeout(timeoutId);
    const rawBodyText = await response.text().catch(() => '');
    try {
      payload = rawBodyText ? JSON.parse(rawBodyText) : {};
    } catch {
      payload = {};
    }

    if (response.ok) {
      return { status: response.status, payload };
    }

    const hasJsonError = typeof payload?.error === 'string' && payload.error.trim().length > 0;
    const isTransient =
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504 ||
      (response.status === 500 && !hasJsonError);
    if (isTransient && attempt < maxAttempts - 1) {
      continue;
    }

    return {
      status: response.status,
      payload,
      errorMessage: hasJsonError ? payload.error.trim() : undefined,
    };
  }

  return {
    status: response?.status || 500,
    payload,
    errorMessage: typeof payload?.error === 'string' ? payload.error : undefined,
  };
}

function hasUsableInvoiceFields(raw: any): boolean {
  if (!raw || typeof raw !== 'object') return false;
  return Boolean(
    String(raw.proveedor || '').trim() ||
      Number(raw.valorFactura || 0) > 0 ||
      String(raw.noDoc || '').trim()
  );
}

/**
 * Extracts a single invoice (or 1 multi-page invoice) from an image or PDF.
 * Automatically converts heavy (>1.8 MB) or problematic PDFs into lightweight crisp JPEGs
 * via pdfjs-dist so scanned / (pdfio) / heavy files NEVER trigger 413/500 payload crashes.
 */
export async function extractInvoiceViaServer(params: {
  dataUrl: string;
  mimeType: string;
  fileName: string;
  baseCurrency: ViaticoCurrency;
  availableCostCenters?: string[];
}): Promise<ExtractedInvoiceData> {
  const safeMedia = await ensureDataUrlWithinLimit(params.dataUrl, params.mimeType);

  let uploadDataUrl = safeMedia.dataUrl;
  let status = 500;
  let payload: any = {};
  let lastErrorMessage: string | undefined;

  if (safeMedia.mimeType !== 'application/pdf') {
    const res = await postExtractionApiRequest({
      bodyPayload: {
        base64Data: uploadDataUrl,
        mimeType: safeMedia.mimeType,
        fileName: params.fileName,
        baseCurrency: params.baseCurrency,
        ...(params.availableCostCenters?.length
          ? { availableCostCenters: params.availableCostCenters }
          : {}),
      },
      maxAttempts: 2,
    });
    status = res.status;
    payload = res.payload;
    lastErrorMessage = res.errorMessage;
  } else {
    if (uploadDataUrl.length > SAFE_DIRECT_PDF_CHARS) {
      uploadDataUrl = await optimizePdfDataUrlForUpload(uploadDataUrl);
    }

    // Fast path ONLY for lightweight native PDFs (<= 1.8 MB)
    if (uploadDataUrl.length <= SAFE_DIRECT_PDF_CHARS) {
      const directRes = await postExtractionApiRequest({
        bodyPayload: {
          base64Data: uploadDataUrl,
          mimeType: 'application/pdf',
          fileName: params.fileName,
          baseCurrency: params.baseCurrency,
          ...(params.availableCostCenters?.length
            ? { availableCostCenters: params.availableCostCenters }
            : {}),
        },
        maxAttempts: 1,
      });
      status = directRes.status;
      payload = directRes.payload;
      lastErrorMessage = directRes.errorMessage;
    }

    // Automatic high-clarity JPEG rasterization path for heavy PDFs OR any PDF failure (400/413/500/502/503/504)
    if (status < 200 || status >= 300) {
      try {
        const rendered = await renderPdfPagesToJpegs(uploadDataUrl, {
          fromPage: 1,
          toPage: 4,
          maxDim: 1750,
          quality: 0.82,
          maxCharsPerPage: 720_000,
        });

        if (rendered.pages.length > 0) {
          const imagesPayload = rendered.pages.map((p) => ({
            base64Data: p.dataUrl,
            mimeType: p.mimeType,
            pageNumber: p.pageNumber,
          }));

          const rasterRes = await postExtractionApiRequest({
            bodyPayload:
              imagesPayload.length === 1
                ? {
                    base64Data: imagesPayload[0].base64Data,
                    mimeType: imagesPayload[0].mimeType,
                    fileName: params.fileName,
                    baseCurrency: params.baseCurrency,
                    ...(params.availableCostCenters?.length
                      ? { availableCostCenters: params.availableCostCenters }
                      : {}),
                  }
                : {
                    images: imagesPayload,
                    fileName: params.fileName,
                    baseCurrency: params.baseCurrency,
                    ...(params.availableCostCenters?.length
                      ? { availableCostCenters: params.availableCostCenters }
                      : {}),
                  },
            maxAttempts: 2,
          });
          status = rasterRes.status;
          payload = rasterRes.payload;
          lastErrorMessage = rasterRes.errorMessage || lastErrorMessage;

          // If a 2-4 page single-invoice batch failed, isolate Page 1 crisp JPEG
          if (
            (status < 200 || status >= 300) &&
            rendered.pages.length > 1
          ) {
            const page1Res = await postExtractionApiRequest({
              bodyPayload: {
                base64Data: rendered.pages[0].dataUrl,
                mimeType: rendered.pages[0].mimeType,
                fileName: `${params.fileName} (pág. 1)`,
                baseCurrency: params.baseCurrency,
                ...(params.availableCostCenters?.length
                  ? { availableCostCenters: params.availableCostCenters }
                  : {}),
              },
              maxAttempts: 2,
            });
            if (page1Res.status >= 200 && page1Res.status < 300) {
              status = page1Res.status;
              payload = page1Res.payload;
              lastErrorMessage = undefined;
            }
          }
        }
      } catch (rasterErr) {
        console.warn('PDF raster fallback warning:', rasterErr);
      }
    }
  }

  if (status < 200 || status >= 300) {
    if (status === 413) {
      throw new Error(
        'El archivo excede el tamaño máximo de transferencia del servidor. Tu comprobante quedó adjunto: puedes dividirlo o ingresar los datos manualmente.'
      );
    }
    if (status === 404 && !payload?.error) {
      throw new Error(
        'El servicio de lectura IA (/api/viaticos/extract-invoice) no está publicado en este despliegue (HTTP 404). Vuelve a desplegar la aplicación con la carpeta api/ y la variable GEMINI_API_KEY.'
      );
    }
    throw new Error(
      payload?.error ||
        lastErrorMessage ||
        `No se pudo extraer los datos de la factura (HTTP ${status}). Tu comprobante quedó adjunto: presiona "Reintentar lectura IA".`
    );
  }

  const raw = payload?.extracted || {};
  return normalizeSingleExtractedInvoice(
    raw,
    params.baseCurrency,
    typeof payload?.modelUsed === 'string' ? payload.modelUsed : undefined
  );
}

function normalizeSingleExtractedInvoice(
  raw: Record<string, any>,
  baseCurrency: ViaticoCurrency,
  modelUsed?: string
): ExtractedInvoiceData {
  const moneda = normalizeExtractedCurrency(raw.moneda);
  const valorFactura = roundMoney(Math.max(0, parseSafeNumber(raw.valorFactura)));
  const tipoCambioRaw = parseSafeNumber(raw.tipoCambioSugerido);
  const tipoCambioSugerido =
    moneda === baseCurrency
      ? 1
      : tipoCambioRaw > 0
      ? roundMoney(tipoCambioRaw)
      : 1;

  const aplicaImpuestos = Boolean(raw.aplicaImpuestos);
  const porcentajeImpuesto = aplicaImpuestos
    ? roundMoney(Math.max(0, parseSafeNumber(raw.porcentajeImpuesto)))
    : 0;
  const montoImpuesto = aplicaImpuestos
    ? roundMoney(Math.max(0, parseSafeNumber(raw.montoImpuesto)))
    : 0;

  const confRaw = String(raw.confianza || '').toLowerCase();
  const confianza: 'alta' | 'media' | 'baja' =
    confRaw === 'alta' || confRaw === 'baja' ? confRaw : 'media';

  const rawPageStart = Number(raw.pageStart);
  const rawPageEnd = Number(raw.pageEnd);
  const pageStart =
    Number.isFinite(rawPageStart) && rawPageStart >= 1
      ? Math.floor(rawPageStart)
      : undefined;
  const pageEnd =
    Number.isFinite(rawPageEnd) && rawPageEnd >= 1
      ? Math.max(pageStart || 1, Math.floor(rawPageEnd))
      : pageStart;

  return {
    fechaDoc: String(raw.fechaDoc || '').trim(),
    serieDoc: String(raw.serieDoc || '').trim(),
    noDoc: String(raw.noDoc || '').trim(),
    nit: String(raw.nit || '').trim(),
    proveedor: String(raw.proveedor || '').trim(),
    moneda,
    valorFactura,
    tipoCambioSugerido,
    aplicaImpuestos,
    porcentajeImpuesto,
    montoImpuesto,
    categoriaSugerida: normalizeExtractedCategory(raw.categoriaSugerida),
    descripcionSugerida: String(raw.descripcionSugerida || '').trim(),
    confianza,
    notasExtraccion: String(raw.notasExtraccion || '').trim(),
    tipoDocumentoSugerido: raw.tipoDocumentoSugerido
      ? String(raw.tipoDocumentoSugerido).trim().toUpperCase()
      : undefined,
    indicadorImpuestoSugerido: raw.indicadorImpuestoSugerido
      ? String(raw.indicadorImpuestoSugerido).trim().toUpperCase()
      : undefined,
    codigoGastoSugerido: raw.codigoGastoSugerido
      ? String(raw.codigoGastoSugerido).trim()
      : undefined,
    centroCostoDetectado: String(raw.centroCostoDetectado || '').trim() || undefined,
    modelUsed,
    ...(pageStart ? { pageStart, pageEnd } : {}),
  };
}

async function postMultiInvoicePdfPayload(params: {
  dataUrl?: string;
  images?: Array<{ base64Data: string; mimeType: string; pageNumber: number }>;
  fileName: string;
  baseCurrency: ViaticoCurrency;
  availableCostCenters?: string[];
}): Promise<ExtractedInvoiceData[]> {
  const res = await postExtractionApiRequest({
    bodyPayload: {
      ...(params.images?.length
        ? { images: params.images }
        : { base64Data: params.dataUrl, mimeType: 'application/pdf' }),
      fileName: params.fileName,
      baseCurrency: params.baseCurrency,
      multiInvoice: true,
      ...(params.availableCostCenters?.length
        ? { availableCostCenters: params.availableCostCenters }
        : {}),
    },
    timeoutMs: 54_000,
    maxAttempts: 2,
  });

  if (res.status < 200 || res.status >= 300) {
    throw new Error(
      res.errorMessage || `No se pudo procesar el PDF masivo (HTTP ${res.status}).`
    );
  }

  const modelUsed =
    typeof res.payload?.modelUsed === 'string' ? res.payload.modelUsed : undefined;
  const rawList: Record<string, any>[] = Array.isArray(res.payload?.invoices)
    ? res.payload.invoices
    : res.payload?.extracted && hasUsableInvoiceFields(res.payload.extracted)
    ? [res.payload.extracted]
    : [];

  return rawList.map((raw) =>
    normalizeSingleExtractedInvoice(raw, params.baseCurrency, modelUsed)
  );
}

/**
 * Splits a multi-page PDF into size/page-safe chunks and automatically falls back to
 * pdfjs-dist crisp JPEG page rasterization whenever any PDF chunk is heavy (>1.8 MB)
 * or fails PDF parsing on the server — supporting high-weight scanned bulk PDFs reliably.
 */
export async function extractMultipleInvoicesFromPdfViaServer(params: {
  dataUrl: string;
  fileName: string;
  baseCurrency: ViaticoCurrency;
  availableCostCenters?: string[];
  onProgress?: (progress: {
    currentChunk: number;
    totalChunks: number;
    totalPages: number;
    extractedSoFar: number;
  }) => void;
}): Promise<{ invoices: ExtractedInvoiceData[]; totalPages: number }> {
  const DEFAULT_PAGES_PER_CHUNK = 2;

  let chunks: { dataUrl: string | null; label: string; fromPage: number; toPage: number }[] = [];
  let totalPages = 1;
  let srcDoc: PDFDocument | null = null;

  try {
    const pdfBytes = decodeDataUrlBytes(params.dataUrl);
    srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    totalPages = Math.max(1, srcDoc.getPageCount());

    if (
      totalPages <= DEFAULT_PAGES_PER_CHUNK &&
      params.dataUrl.length <= SAFE_DIRECT_PDF_CHARS
    ) {
      chunks = [
        {
          dataUrl: params.dataUrl,
          label: params.fileName,
          fromPage: 1,
          toPage: totalPages,
        },
      ];
    } else {
      let pageCursor = 0;
      while (pageCursor < totalPages) {
        let span = Math.min(DEFAULT_PAGES_PER_CHUNK, totalPages - pageCursor);
        let builtDataUrl: string | null = null;

        while (span >= 1) {
          const chunkDoc = await PDFDocument.create();
          const indices = Array.from({ length: span }, (_, k) => pageCursor + k);
          const copiedPages = await chunkDoc.copyPages(srcDoc, indices);
          copiedPages.forEach((p) => chunkDoc.addPage(p));
          const bytes = await chunkDoc.save({ useObjectStreams: true });
          const candidateUrl = encodePdfBytesToDataUrl(bytes);
          if (candidateUrl.length <= SAFE_DIRECT_PDF_CHARS) {
            builtDataUrl = candidateUrl;
            break;
          }
          if (span === 1) {
            // Single page still > 1.8 MB: leave null so chunk routes cleanly through JPEG rasterizer
            builtDataUrl = null;
            break;
          }
          span -= 1;
        }

        const fromPage = pageCursor + 1;
        const toPage = pageCursor + span;
        chunks.push({
          dataUrl: builtDataUrl,
          label: `${params.fileName} (págs. ${fromPage}-${toPage})`,
          fromPage,
          toPage,
        });
        pageCursor += span;
      }
    }
  } catch {
    srcDoc = null;
    totalPages = await getPdfPageCountSafely(params.dataUrl).catch(() => 1);
    for (let start = 1; start <= totalPages; start += DEFAULT_PAGES_PER_CHUNK) {
      const end = Math.min(totalPages, start + DEFAULT_PAGES_PER_CHUNK - 1);
      chunks.push({
        dataUrl: null,
        label: `${params.fileName} (págs. ${start}-${end})`,
        fromPage: start,
        toPage: end,
      });
    }
  }

  const basePdfName = params.fileName.replace(/\.pdf$/i, '').trim() || 'comprobante';
  const splitPdfCache = new Map<
    string,
    { dataUrl: string; fileName: string; size: number }
  >();
  const rasterPageCache = new Map<number, RasterizedPdfPage>();

  const getRasterPagesForRange = async (
    fromPage: number,
    toPage: number
  ): Promise<RasterizedPdfPage[]> => {
    const missing: number[] = [];
    for (let p = fromPage; p <= toPage; p++) {
      if (!rasterPageCache.has(p)) missing.push(p);
    }
    if (missing.length > 0) {
      const minMissing = Math.min(...missing);
      const maxMissing = Math.max(...missing);
      const rendered = await renderPdfPagesToJpegs(params.dataUrl, {
        fromPage: minMissing,
        toPage: maxMissing,
        maxDim: 1700,
        quality: 0.80,
        maxCharsPerPage: 680_000,
      });
      rendered.pages.forEach((p) => rasterPageCache.set(p.pageNumber, p));
    }
    const result: RasterizedPdfPage[] = [];
    for (let p = fromPage; p <= toPage; p++) {
      const cached = rasterPageCache.get(p);
      if (cached) result.push(cached);
    }
    return result;
  };

  const buildSplitPdfForRange = async (
    globalStart: number,
    globalEnd: number
  ): Promise<{ dataUrl: string; fileName: string; size: number } | null> => {
    const safeStart = Math.max(1, Math.min(totalPages, globalStart));
    const safeEnd = Math.max(safeStart, Math.min(totalPages, globalEnd));
    const cacheKey = `${safeStart}-${safeEnd}`;
    const existing = splitPdfCache.get(cacheKey);
    if (existing) return existing;

    const pageTag =
      safeStart === safeEnd ? `p${safeStart}` : `p${safeStart}-${safeEnd}`;
    const splitName = `${basePdfName}_${pageTag}.pdf`;

    if (
      safeStart === 1 &&
      safeEnd === totalPages &&
      params.dataUrl.length <= MAX_SINGLE_ATTACHMENT_PDF_CHARS
    ) {
      const approxBytes = Math.round((params.dataUrl.length * 3) / 4);
      const res = { dataUrl: params.dataUrl, fileName: splitName, size: approxBytes };
      splitPdfCache.set(cacheKey, res);
      return res;
    }

    if (srcDoc) {
      try {
        const subDoc = await PDFDocument.create();
        const indices = Array.from(
          { length: safeEnd - safeStart + 1 },
          (_, offset) => safeStart - 1 + offset
        );
        const copied = await subDoc.copyPages(srcDoc, indices);
        copied.forEach((p) => subDoc.addPage(p));
        const subBytes = await subDoc.save({ useObjectStreams: true });
        let subDataUrl = encodePdfBytesToDataUrl(subBytes);
        let subSize = subBytes.byteLength;

        if (subDataUrl.length > MAX_CLOUD_SYNC_PDF_CHARS) {
          const compressed = await compressHeavyPdfDataUrl(subDataUrl, {
            maxDim: 1400,
            quality: 0.72,
            maxCharsPerPage: 500_000,
          });
          if (compressed.dataUrl.length < subDataUrl.length) {
            subDataUrl = compressed.dataUrl;
            subSize = compressed.byteSize;
          }
        }

        const res = {
          dataUrl: subDataUrl,
          fileName: splitName,
          size: subSize,
        };
        splitPdfCache.set(cacheKey, res);
        return res;
      } catch {
        // Fall through to building PDF from rasterized pages
      }
    }

    try {
      const rasterPages = await getRasterPagesForRange(safeStart, safeEnd);
      const built = await buildPdfFromRasterPages(rasterPages);
      if (built) {
        const res = {
          dataUrl: built.dataUrl,
          fileName: splitName,
          size: built.byteSize,
        };
        splitPdfCache.set(cacheKey, res);
        return res;
      }
    } catch {
      // ignore
    }

    return null;
  };

  const extractChunkWithRasterFallback = async (chunk: {
    dataUrl: string | null;
    label: string;
    fromPage: number;
    toPage: number;
  }): Promise<ExtractedInvoiceData[]> => {
    // Try raw PDF chunk ONLY if lightweight (<= 1.8 MB)
    if (chunk.dataUrl && chunk.dataUrl.length <= SAFE_DIRECT_PDF_CHARS) {
      try {
        return await postMultiInvoicePdfPayload({
          dataUrl: chunk.dataUrl,
          fileName: chunk.label,
          baseCurrency: params.baseCurrency,
          availableCostCenters: params.availableCostCenters,
        });
      } catch {
        // Transparently fall back to high-clarity JPEG rasterization for this chunk
      }
    }

    const pages = await getRasterPagesForRange(chunk.fromPage, chunk.toPage);
    if (pages.length === 0) {
      throw new Error(`No se pudieron renderizar las páginas ${chunk.fromPage}-${chunk.toPage} del PDF.`);
    }

    try {
      const combinedChars = pages.reduce((acc, p) => acc + p.dataUrl.length, 0);
      if (combinedChars <= 2_400_000) {
        const batchResults = await postMultiInvoicePdfPayload({
          images: pages.map((p, idx) => ({
            base64Data: p.dataUrl,
            mimeType: p.mimeType,
            pageNumber: idx + 1, // Local 1-based page inside chunk so normalization maps accurately
          })),
          fileName: chunk.label,
          baseCurrency: params.baseCurrency,
          availableCostCenters: params.availableCostCenters,
        });
        return batchResults;
      }
    } catch (batchErr) {
      if (pages.length === 1) throw batchErr;
    }

    // Isolate one page at a time if combined batch was dense or failed
    const perPageResults: ExtractedInvoiceData[] = [];
    for (let idx = 0; idx < pages.length; idx++) {
      const p = pages[idx];
      try {
        const singleRes = await postMultiInvoicePdfPayload({
          images: [
            {
              base64Data: p.dataUrl,
              mimeType: p.mimeType,
              pageNumber: 1,
            },
          ],
          fileName: `${params.fileName} (pág. ${p.pageNumber})`,
          baseCurrency: params.baseCurrency,
          availableCostCenters: params.availableCostCenters,
        });
        singleRes.forEach((inv) => {
          perPageResults.push({
            ...inv,
            pageStart: idx + 1,
            pageEnd: idx + 1,
          });
        });
      } catch (singleErr) {
        // Retry that specific page with lighter resolution JPEG before bubbling error
        try {
          const compactPage = await renderPdfPagesToJpegs(params.dataUrl, {
            fromPage: p.pageNumber,
            toPage: p.pageNumber,
            maxDim: 1280,
            quality: 0.68,
            maxCharsPerPage: 420_000,
          });
          if (compactPage.pages[0]) {
            const retryRes = await postMultiInvoicePdfPayload({
              images: [
                {
                  base64Data: compactPage.pages[0].dataUrl,
                  mimeType: compactPage.pages[0].mimeType,
                  pageNumber: 1,
                },
              ],
              fileName: `${params.fileName} (pág. ${p.pageNumber})`,
              baseCurrency: params.baseCurrency,
              availableCostCenters: params.availableCostCenters,
            });
            retryRes.forEach((inv) => {
              perPageResults.push({
                ...inv,
                pageStart: idx + 1,
                pageEnd: idx + 1,
              });
            });
            continue;
          }
        } catch {
          // fall through to throw original error if no results could be recovered
        }
        throw singleErr;
      }
    }
    return perPageResults;
  };

  const allInvoices: ExtractedInvoiceData[] = [];
  let firstChunkError: unknown = null;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    params.onProgress?.({
      currentChunk: i + 1,
      totalChunks: chunks.length,
      totalPages,
      extractedSoFar: allInvoices.length,
    });

    let extractedChunk: ExtractedInvoiceData[] = [];
    try {
      extractedChunk = await extractChunkWithRasterFallback(chunk);
    } catch (chunkErr) {
      if (!firstChunkError) firstChunkError = chunkErr;
      continue;
    }

    const chunkSpan = Math.max(1, chunk.toPage - chunk.fromPage + 1);
    for (let k = 0; k < extractedChunk.length; k++) {
      const inv = extractedChunk[k];
      let globalStart = chunk.fromPage;
      let globalEnd = chunk.toPage;

      if (inv.pageStart && inv.pageStart >= 1) {
        const clampedLocalStart = Math.min(Math.max(1, inv.pageStart), chunkSpan);
        const clampedLocalEnd = Math.min(
          Math.max(clampedLocalStart, inv.pageEnd || clampedLocalStart),
          chunkSpan
        );
        globalStart = chunk.fromPage + clampedLocalStart - 1;
        globalEnd = chunk.fromPage + clampedLocalEnd - 1;
      } else if (extractedChunk.length === chunkSpan) {
        globalStart = chunk.fromPage + k;
        globalEnd = globalStart;
      } else {
        const noteMatch = inv.notasExtraccion.match(/p[aá]g(?:ina)?\.?\s*(\d+)/i);
        if (noteMatch) {
          const parsedPage = Number(noteMatch[1]);
          if (Number.isFinite(parsedPage) && parsedPage >= 1 && parsedPage <= chunkSpan) {
            globalStart = chunk.fromPage + parsedPage - 1;
            globalEnd = globalStart;
          }
        }
      }

      const splitPdf = await buildSplitPdfForRange(globalStart, globalEnd);
      allInvoices.push({
        ...inv,
        pageStart: globalStart,
        pageEnd: globalEnd,
        ...(splitPdf
          ? {
              extractedPdfDataUrl: splitPdf.dataUrl,
              extractedPdfFileName: splitPdf.fileName,
              extractedPdfSize: splitPdf.size,
            }
          : {}),
      });
    }

    params.onProgress?.({
      currentChunk: i + 1,
      totalChunks: chunks.length,
      totalPages,
      extractedSoFar: allInvoices.length,
    });
  }

  if (allInvoices.length === 0 && firstChunkError) {
    throw firstChunkError;
  }

  return { invoices: allInvoices, totalPages };
}

