import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument } from 'pdf-lib';

if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export interface RasterizedPdfPage {
  pageNumber: number;
  dataUrl: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
}

export function decodeDataUrlBytes(dataUrl: string): Uint8Array {
  const pureBase64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  const binary = atob(pureBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodePdfBytesToDataUrl(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return `data:application/pdf;base64,${btoa(binary)}`;
}

async function openPdfJsDocument(dataUrl: string) {
  const bytes = decodeDataUrlBytes(dataUrl);
  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    useSystemFonts: true,
  });
  const pdfDoc = await loadingTask.promise;
  return { pdfDoc, loadingTask };
}

export async function getPdfPageCountSafely(dataUrl: string): Promise<number> {
  try {
    const doc = await PDFDocument.load(decodeDataUrlBytes(dataUrl), {
      ignoreEncryption: true,
    });
    return Math.max(1, doc.getPageCount());
  } catch {
    const { pdfDoc, loadingTask } = await openPdfJsDocument(dataUrl);
    try {
      return Math.max(1, pdfDoc.numPages || 1);
    } finally {
      await loadingTask.destroy().catch(() => {});
    }
  }
}

async function renderSinglePageToAdaptiveJpeg(
  page: any,
  pageNumber: number,
  options: {
    maxDim: number;
    quality: number;
    maxCharsPerPage: number;
  }
): Promise<RasterizedPdfPage> {
  const baseViewport = page.getViewport({ scale: 1 });
  const longestSide = Math.max(1, baseViewport.width, baseViewport.height);
  const targetDims = [
    { maxDim: options.maxDim, quality: options.quality },
    { maxDim: Math.min(options.maxDim, 1450), quality: 0.72 },
    { maxDim: Math.min(options.maxDim, 1200), quality: 0.62 },
  ];

  let lastResult: RasterizedPdfPage | null = null;

  for (const step of targetDims) {
    const scale = Math.min(2.6, Math.max(0.9, step.maxDim / longestSide));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('No se pudo inicializar el lienzo para leer el PDF.');
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    }).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', step.quality);
    lastResult = {
      pageNumber,
      dataUrl,
      mimeType: 'image/jpeg',
      width: canvas.width,
      height: canvas.height,
    };

    // Release canvas bitmap memory immediately
    canvas.width = 1;
    canvas.height = 1;

    if (dataUrl.length <= options.maxCharsPerPage) {
      return lastResult;
    }
  }

  return lastResult!;
}

/**
 * Renders a range of PDF pages (1-indexed inclusive) into crisp, lightweight JPEG images
 * suitable for Gemini OCR without triggering 413/500 payload timeouts on heavy scanned PDFs.
 */
export async function renderPdfPagesToJpegs(
  dataUrl: string,
  options?: {
    fromPage?: number;
    toPage?: number;
    maxDim?: number;
    quality?: number;
    maxCharsPerPage?: number;
  }
): Promise<{ pages: RasterizedPdfPage[]; totalPages: number }> {
  const maxDim = options?.maxDim ?? 1750;
  const quality = options?.quality ?? 0.82;
  const maxCharsPerPage = options?.maxCharsPerPage ?? 780_000;

  const { pdfDoc, loadingTask } = await openPdfJsDocument(dataUrl);
  try {
    const totalPages = Math.max(1, pdfDoc.numPages || 1);
    const fromPage = Math.max(1, Math.min(totalPages, options?.fromPage ?? 1));
    const toPage = Math.max(fromPage, Math.min(totalPages, options?.toPage ?? totalPages));

    const pages: RasterizedPdfPage[] = [];
    for (let pageNumber = fromPage; pageNumber <= toPage; pageNumber++) {
      const page = await pdfDoc.getPage(pageNumber);
      try {
        const rendered = await renderSinglePageToAdaptiveJpeg(page, pageNumber, {
          maxDim,
          quality,
          maxCharsPerPage,
        });
        pages.push(rendered);
      } finally {
        page.cleanup?.();
      }
    }
    return { pages, totalPages };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

/**
 * Rebuilds an oversized scanned PDF into a crisp, compact PDF (using embedded optimized JPEGs)
 * so heavy files (20-80 MB) store cleanly in IndexedDB, Firestore, and Google Drive Vault.
 */
export async function compressHeavyPdfDataUrl(
  dataUrl: string,
  options?: {
    maxPages?: number;
    maxDim?: number;
    quality?: number;
    maxCharsPerPage?: number;
  }
): Promise<{ dataUrl: string; pageCount: number; byteSize: number; compressed: boolean }> {
  // First try lossless pdf-lib stream repacking
  try {
    const bytes = decodeDataUrlBytes(dataUrl);
    const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const repackedBytes = await srcDoc.save({ useObjectStreams: true });
    const repackedUrl = encodePdfBytesToDataUrl(repackedBytes);
    if (repackedUrl.length <= 6_000_000 && repackedUrl.length < dataUrl.length) {
      return {
        dataUrl: repackedUrl,
        pageCount: Math.max(1, srcDoc.getPageCount()),
        byteSize: repackedBytes.byteLength,
        compressed: true,
      };
    }
  } catch {
    // Fall through to raster compression
  }

  const totalPages = await getPdfPageCountSafely(dataUrl);
  const maxPages = Math.min(totalPages, options?.maxPages ?? totalPages);
  const { pages } = await renderPdfPagesToJpegs(dataUrl, {
    fromPage: 1,
    toPage: maxPages,
    maxDim: options?.maxDim ?? 1450,
    quality: options?.quality ?? 0.72,
    maxCharsPerPage: options?.maxCharsPerPage ?? 520_000,
  });

  const compactDoc = await PDFDocument.create();
  for (const rendered of pages) {
    const jpgBytes = decodeDataUrlBytes(rendered.dataUrl);
    const jpgImage = await compactDoc.embedJpg(jpgBytes);
    // Keep clean letter-friendly scale at 150 DPI equivalent
    const pageW = Math.max(300, Math.round((rendered.width * 72) / 150));
    const pageH = Math.max(300, Math.round((rendered.height * 72) / 150));
    const pdfPage = compactDoc.addPage([pageW, pageH]);
    pdfPage.drawImage(jpgImage, { x: 0, y: 0, width: pageW, height: pageH });
  }

  const compactBytes = await compactDoc.save({ useObjectStreams: true });
  const compactUrl = encodePdfBytesToDataUrl(compactBytes);

  if (compactUrl.length < dataUrl.length) {
    return {
      dataUrl: compactUrl,
      pageCount: pages.length,
      byteSize: compactBytes.byteLength,
      compressed: true,
    };
  }

  return {
    dataUrl,
    pageCount: totalPages,
    byteSize: Math.round((dataUrl.length * 3) / 4),
    compressed: false,
  };
}

export async function buildPdfFromRasterPages(
  pages: RasterizedPdfPage[]
): Promise<{ dataUrl: string; byteSize: number } | null> {
  if (pages.length === 0) return null;
  try {
    const doc = await PDFDocument.create();
    for (const rendered of pages) {
      const jpgBytes = decodeDataUrlBytes(rendered.dataUrl);
      const jpgImage = await doc.embedJpg(jpgBytes);
      const pageW = Math.max(300, Math.round((rendered.width * 72) / 150));
      const pageH = Math.max(300, Math.round((rendered.height * 72) / 150));
      const pdfPage = doc.addPage([pageW, pageH]);
      pdfPage.drawImage(jpgImage, { x: 0, y: 0, width: pageW, height: pageH });
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return {
      dataUrl: encodePdfBytesToDataUrl(bytes),
      byteSize: bytes.byteLength,
    };
  } catch {
    return null;
  }
}
