import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export type NormalizedCurrency =
  | 'Quetzales'
  | 'Dólares'
  | 'Pesos Colombianos'
  | 'Lempiras'
  | 'Pesos Mexicanos'
  | 'Euros'
  | 'Colones';

export type NormalizedCategory =
  | 'Alimentación'
  | 'Combustible / Lub'
  | 'Taxis / Buses'
  | 'Hospedaje'
  | 'Peajes / Parqueo'
  | 'Boletos Aéreos'
  | 'Atención a Clientes'
  | 'Otros Gastos';

export interface StagedN8nFactura {
  id: string;
  receivedAtIso: string;
  source: string;
  estado: 'pendiente' | 'importada';
  fechaDoc: string;
  serieDoc: string;
  noDoc: string;
  nit: string;
  proveedor: string;
  moneda: NormalizedCurrency;
  valorFactura: number;
  subtotal?: number;
  aplicaImpuestos: boolean;
  porcentajeImpuesto: number;
  montoImpuesto: number;
  categoria: NormalizedCategory;
  descripcionGasto: string;
  sociedad?: string;
  centroCosto?: string;
  cufe?: string;
  consultorEmail?: string;
  archivoNombre?: string;
  extraFields?: Record<string, string>;
}

const STORE_FILE_PATH = path.join(os.tmpdir(), 'premex-n8n-facturas.json');
const MAX_STAGED_FACTURAS = 200;
const MAX_ARRAY_ITEMS = 100;
let memoryFacturas: StagedN8nFactura[] | null = null;
let cachedFirebaseProjectId: string | null = null;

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

async function verifyCallerFirebaseAuth(
  headers: Record<string, string | string[] | undefined>
): Promise<{ authorized: boolean; uid?: string; email?: string; error?: string }> {
  const rawAuth = getHeaderValue(headers, 'authorization');
  if (!rawAuth.toLowerCase().startsWith('bearer ')) {
    return {
      authorized: false,
      error: 'Se requiere sesión autenticada (Authorization: Bearer <token>).',
    };
  }
  const idToken = rawAuth.slice(7).trim();
  if (!idToken) {
    return {
      authorized: false,
      error: 'Token de autenticación vacío.',
    };
  }

  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth) {
    return {
      authorized: false,
      error: 'Configuración de autenticación Firebase no disponible en el servidor.',
    };
  }

  try {
    // verifyIdToken() validates signature and expiry without requiring GCP IAM permissions
    const decoded = await adminAuth.verifyIdToken(idToken);
    return {
      authorized: true,
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : undefined,
    };
  } catch {
    return {
      authorized: false,
      error: 'Sesión inválida o expirada. Vuelve a iniciar sesión en la aplicación.',
    };
  }
}

function getHeaderValue(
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

function constantTimeSecretMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function getFacturasTokenStatus(): { configured: boolean } {
  return {
    configured: Boolean(String(process.env.N8N_FACTURAS_TOKEN || '').trim()),
  };
}

export function verifyFacturasWebhookToken(
  headers: Record<string, string | string[] | undefined>
): {
  authorized: boolean;
  configured: boolean;
  reason?: 'unconfigured' | 'invalid';
} {
  const expected = String(process.env.N8N_FACTURAS_TOKEN || '').trim();
  if (!expected) {
    return { authorized: false, configured: false, reason: 'unconfigured' };
  }

  const authHeader = getHeaderValue(headers, 'authorization');
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const customToken =
    getHeaderValue(headers, 'x-facturas-token') ||
    getHeaderValue(headers, 'x-api-key') ||
    getHeaderValue(headers, 'x-n8n-secret');

  const candidate = bearerToken || customToken;
  if (!constantTimeSecretMatch(candidate, expected)) {
    return { authorized: false, configured: true, reason: 'invalid' };
  }
  return { authorized: true, configured: true };
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 10) return null;
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.slice(0, 4000);
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (k.startsWith('$')) continue;
      clean[k] = sanitizeJsonValue(v, depth + 1);
    }
    return clean;
  }
  return undefined;
}

function parseLocalizedNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw !== 'string') return undefined;
  let cleaned = raw
    .trim()
    .replace(/[^\d.,-]/g, '');
  if (!cleaned) return undefined;

  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');

  if (hasComma && hasDot) {
    // Whichever separator appears last is the decimal separator
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = cleaned.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      cleaned = `${parts[0]}.${parts[1]}`;
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (hasDot) {
    const parts = cleaned.split('.');
    if (parts.length > 2) {
      cleaned = cleaned.replace(/\./g, '');
    }
  }

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function roundMoney(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function normalizeDateString(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
  const isoMatch = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (isoMatch) {
    const [, yyyy, mm, dd] = isoMatch;
    return `${dd.padStart(2, '0')}/${mm.padStart(2, '0')}/${yyyy}`;
  }
  const dmyMatch = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (dmyMatch) {
    const [, dd, mm, y] = dmyMatch;
    const yyyy = y.length === 2 ? `20${y}` : y;
    return `${dd.padStart(2, '0')}/${mm.padStart(2, '0')}/${yyyy}`;
  }
  return s.slice(0, 30);
}

function normalizeCurrency(raw: unknown): NormalizedCurrency {
  const t = String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!t) return 'Quetzales';
  if (t.includes('quetzal') || t === 'gtq' || t === 'q') return 'Quetzales';
  if (t.includes('dolar') || t.includes('dollar') || t === 'usd' || t === 'us$') return 'Dólares';
  if (t.includes('colomb') || t === 'cop') return 'Pesos Colombianos';
  if (t.includes('lempira') || t === 'hnl' || t === 'lps') return 'Lempiras';
  if (t.includes('mexic') || t === 'mxn') return 'Pesos Mexicanos';
  if (t.includes('euro') || t === 'eur' || t === '€') return 'Euros';
  if (t.includes('colon') || t === 'crc' || t === '₡') return 'Colones';
  return 'Quetzales';
}

function normalizeCategory(raw: unknown): NormalizedCategory {
  const t = String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!t) return 'Otros Gastos';
  if (t.includes('aliment') || t.includes('comida') || t.includes('desayun') || t.includes('almuerz') || t.includes('cena') || t.includes('restaur')) {
    return 'Alimentación';
  }
  if (t.includes('combust') || t.includes('gasolin') || t.includes('diesel') || t.includes('lub')) {
    return 'Combustible / Lub';
  }
  if (t.includes('taxi') || t.includes('uber') || t.includes('didi') || t.includes('bus') || t.includes('transport')) {
    return 'Taxis / Buses';
  }
  if (t.includes('hosped') || t.includes('hotel') || t.includes('airbnb') || t.includes('aloj')) {
    return 'Hospedaje';
  }
  if (t.includes('peaje') || t.includes('parque') || t.includes('estacion')) {
    return 'Peajes / Parqueo';
  }
  if (t.includes('aereo') || t.includes('vuelo') || t.includes('boleto') || t.includes('aerolin')) {
    return 'Boletos Aéreos';
  }
  if (t.includes('cliente') || t.includes('atencion') || t.includes('represent')) {
    return 'Atención a Clientes';
  }
  return 'Otros Gastos';
}

function defaultTaxRateForCurrency(moneda: NormalizedCurrency): number {
  switch (moneda) {
    case 'Quetzales':
      return 12;
    case 'Pesos Colombianos':
      return 19;
    case 'Lempiras':
      return 15;
    case 'Pesos Mexicanos':
      return 16;
    case 'Euros':
      return 21;
    case 'Colones':
      return 13;
    case 'Dólares':
    default:
      return 0;
  }
}

function tryParseJsonText(raw: string): unknown {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return {};
  }
}

function extractCandidateObjects(rawBody: unknown): {
  source: string;
  records: Record<string, unknown>[];
} {
  let root: unknown = rawBody;
  if (typeof root === 'string') {
    root = tryParseJsonText(root);
  }

  for (let i = 0; i < 4; i += 1) {
    if (root && typeof root === 'object' && !Array.isArray(root)) {
      const obj = root as Record<string, unknown>;
      if (typeof obj.output === 'string') {
        root = tryParseJsonText(obj.output);
        continue;
      }
      if (obj.output && typeof obj.output === 'object') {
        root = obj.output;
        continue;
      }
      if (obj.payload && typeof obj.payload === 'object' && !Array.isArray(obj.facturas)) {
        root = obj.payload;
        continue;
      }
      if (obj.body && typeof obj.body === 'object' && !Array.isArray(obj.facturas)) {
        root = obj.body;
        continue;
      }
      if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.facturas)) {
        root = obj.data;
        continue;
      }
    }
    break;
  }

  const unwrapN8nItem = (el: unknown): Record<string, unknown> | null => {
    if (!el || typeof el !== 'object' || Array.isArray(el)) return null;
    const obj = el as Record<string, unknown>;
    if (obj.json && typeof obj.json === 'object' && !Array.isArray(obj.json)) {
      return obj.json as Record<string, unknown>;
    }
    return obj;
  };

  if (Array.isArray(root)) {
    const out: Record<string, unknown>[] = [];
    for (const item of root.slice(0, MAX_ARRAY_ITEMS)) {
      const unwrapped = unwrapN8nItem(item);
      if (!unwrapped) continue;
      const nestedList =
        (Array.isArray(unwrapped.facturas) && unwrapped.facturas) ||
        (Array.isArray(unwrapped.invoices) && unwrapped.invoices) ||
        (Array.isArray(unwrapped.items) && unwrapped.items) ||
        null;
      if (nestedList) {
        for (const sub of nestedList.slice(0, MAX_ARRAY_ITEMS)) {
          const cleanSub = unwrapN8nItem(sub);
          if (cleanSub) out.push(cleanSub);
        }
      } else {
        out.push(unwrapped);
      }
    }
    return { source: 'n8n', records: out };
  }

  if (root && typeof root === 'object') {
    const obj = root as Record<string, unknown>;
    const source =
      typeof obj.source === 'string' && obj.source.trim()
        ? obj.source.trim().slice(0, 60)
        : typeof obj.origen === 'string' && obj.origen.trim()
        ? obj.origen.trim().slice(0, 60)
        : 'n8n';

    const listCandidate =
      (Array.isArray(obj.facturas) && obj.facturas) ||
      (Array.isArray(obj.invoices) && obj.invoices) ||
      (Array.isArray(obj.items) && obj.items) ||
      (Array.isArray(obj.rows) && obj.rows) ||
      (Array.isArray(obj.records) && obj.records) ||
      (Array.isArray(obj.comprobantes) && obj.comprobantes) ||
      null;

    if (listCandidate) {
      const records = listCandidate
        .slice(0, MAX_ARRAY_ITEMS)
        .map(unwrapN8nItem)
        .filter((x): x is Record<string, unknown> => Boolean(x));
      return { source, records };
    }

    const unwrappedSingle = unwrapN8nItem(obj);
    return { source, records: unwrappedSingle ? [unwrappedSingle] : [] };
  }

  return { source: 'n8n', records: [] };
}

function pickFirst(
  obj: Record<string, unknown>,
  keys: string[]
): { key: string | null; value: unknown } {
  const lowerMap = new Map<string, { originalKey: string; value: unknown }>();
  for (const [k, v] of Object.entries(obj)) {
    lowerMap.set(k.toLowerCase(), { originalKey: k, value: v });
  }
  for (const candidate of keys) {
    const match = lowerMap.get(candidate.toLowerCase());
    if (
      match &&
      match.value !== undefined &&
      match.value !== null &&
      String(match.value).trim() !== ''
    ) {
      return { key: match.originalKey, value: match.value };
    }
  }
  return { key: null, value: undefined };
}

function normalizeSingleRecord(
  raw: Record<string, unknown>,
  defaultSource: string,
  receivedAtIso: string,
  index: number
): StagedN8nFactura | null {
  const consumedKeys = new Set<string>(['source', 'origen']);

  const readField = (aliases: string[]): unknown => {
    const found = pickFirst(raw, aliases);
    if (found.key) consumedKeys.add(found.key);
    return found.value;
  };

  const fechaRaw = readField([
    'fechaDoc',
    'fecha_doc',
    'fechaEmision',
    'fecha_emision',
    'fechaFactura',
    'fecha_factura',
    'fecha',
    'date',
    'issueDate',
    'issue_date',
  ]);
  const serieRaw = readField(['serieDoc', 'serie_doc', 'serie', 'series', 'prefijo']);
  const noDocRaw = readField([
    'noDoc',
    'no_doc',
    'numeroFactura',
    'numero_factura',
    'numero',
    'factura',
    'folio',
    'dte',
    'documento',
    'invoiceNumber',
    'invoice_number',
    'number',
  ]);
  const nitRaw = readField([
    'nit',
    'nitEmisor',
    'nit_emisor',
    'rtn',
    'ruc',
    'rfc',
    'taxId',
    'tax_id',
    'vendorNit',
  ]);
  const proveedorRaw = readField([
    'proveedor',
    'razonSocialEmisor',
    'razon_social_emisor',
    'razonSocial',
    'razon_social',
    'emisor',
    'comercio',
    'vendor',
    'supplier',
    'nombreProveedor',
    'nombre_proveedor',
    'merchant',
  ]);
  const monedaRaw = readField(['moneda', 'currency', 'divisa']);
  const totalRaw = readField([
    'valorFactura',
    'valor_factura',
    'total',
    'montoTotal',
    'monto_total',
    'monto',
    'importe',
    'grandTotal',
    'grand_total',
    'amount',
    'valor',
  ]);
  const subtotalRaw = readField([
    'subtotal',
    'subTotal',
    'sub_total',
    'base',
    'baseImponible',
    'base_imponible',
    'valorSinImpuesto',
    'netAmount',
  ]);
  const taxAmountRaw = readField([
    'montoImpuesto',
    'monto_impuesto',
    'impuesto',
    'iva',
    'isv',
    'itbms',
    'tax',
    'taxAmount',
    'tax_amount',
  ]);
  const taxRateRaw = readField([
    'porcentajeImpuesto',
    'porcentaje_impuesto',
    'ivaPorcentaje',
    'porcentajeIva',
    'taxRate',
    'tax_rate',
  ]);
  const appliesTaxRaw = readField(['aplicaImpuestos', 'aplica_impuestos', 'hasTax', 'gravada']);
  const categoriaRaw = readField([
    'categoria',
    'categoriaSugerida',
    'categoria_sugerida',
    'category',
    'tipoGasto',
    'tipo_gasto',
  ]);
  const descripcionRaw = readField([
    'descripcionGasto',
    'descripcion_gasto',
    'descripcionSugerida',
    'descripcion',
    'concepto',
    'detalle',
    'description',
    'observacion',
    'notes',
    'notas',
  ]);
  const sociedadRaw = readField([
    'sociedad',
    'empresa',
    'sociedadReceptora',
    'sociedad_receptora',
    'company',
  ]);
  const centroCostoRaw = readField([
    'centroCosto',
    'centro_costo',
    'ceco',
    'costCenter',
    'cost_center',
  ]);
  const cufeRaw = readField(['cufe', 'uuid', 'autorizacion', 'cae']);
  const consultorEmailRaw = readField([
    'consultorEmail',
    'consultor_email',
    'correoConsultor',
    'correo',
    'email',
    'userEmail',
  ]);
  const archivoNombreRaw = readField([
    'archivoNombre',
    'archivo_nombre',
    'fileName',
    'filename',
    'attachmentName',
    'adjunto',
  ]);
  const externalIdRaw = readField(['id', 'externalId', 'external_id']);

  const extraFields: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (consumedKeys.has(k)) continue;
    if (Object.keys(extraFields).length >= 20) break;
    if (v === null || v === undefined) continue;
    const str =
      typeof v === 'object' ? JSON.stringify(v).slice(0, 220) : String(v).trim().slice(0, 220);
    if (!str) continue;
    extraFields[String(k).slice(0, 60)] = str;
  }

  const fechaDoc = normalizeDateString(fechaRaw);
  const serieDoc = String(serieRaw ?? '').trim().slice(0, 60);
  const noDoc = String(noDocRaw ?? '').trim().slice(0, 80);
  const nit = String(nitRaw ?? '').trim().slice(0, 40);
  const proveedor = String(proveedorRaw ?? '').trim().slice(0, 160);
  const moneda = normalizeCurrency(monedaRaw);
  const subtotalParsed = parseLocalizedNumber(subtotalRaw);
  const taxParsed = parseLocalizedNumber(taxAmountRaw);
  const totalParsed = parseLocalizedNumber(totalRaw);

  let valorFactura = roundMoney(Math.max(0, totalParsed ?? 0));
  if (valorFactura <= 0 && subtotalParsed !== undefined && subtotalParsed > 0) {
    valorFactura = roundMoney(subtotalParsed + Math.max(0, taxParsed ?? 0));
  }

  let montoImpuesto = roundMoney(Math.max(0, taxParsed ?? 0));
  const rateParsed = parseLocalizedNumber(taxRateRaw);
  let porcentajeImpuesto =
    rateParsed !== undefined && rateParsed >= 0 && rateParsed <= 100
      ? roundMoney(rateParsed)
      : defaultTaxRateForCurrency(moneda);

  let aplicaImpuestos: boolean;
  if (typeof appliesTaxRaw === 'boolean') {
    aplicaImpuestos = appliesTaxRaw;
  } else if (typeof appliesTaxRaw === 'string') {
    const low = appliesTaxRaw.trim().toLowerCase();
    aplicaImpuestos = low === 'true' || low === '1' || low === 'si' || low === 'sí';
  } else if (montoImpuesto > 0) {
    aplicaImpuestos = true;
  } else if (
    subtotalParsed !== undefined &&
    valorFactura > 0 &&
    valorFactura - subtotalParsed > 0.01
  ) {
    aplicaImpuestos = true;
    montoImpuesto = roundMoney(valorFactura - subtotalParsed);
  } else {
    aplicaImpuestos = porcentajeImpuesto > 0 && valorFactura > 0;
  }

  if (!aplicaImpuestos) {
    porcentajeImpuesto = 0;
    montoImpuesto = 0;
  } else if (montoImpuesto <= 0 && porcentajeImpuesto > 0 && valorFactura > 0) {
    const base = roundMoney(valorFactura / (1 + porcentajeImpuesto / 100));
    montoImpuesto = roundMoney(valorFactura - base);
  }

  const categoria = normalizeCategory(categoriaRaw || descripcionRaw);
  const descripcionGasto = String(descripcionRaw ?? '').trim().slice(0, 350);

  const hasContent =
    Boolean(proveedor) ||
    Boolean(noDoc) ||
    Boolean(nit) ||
    valorFactura > 0 ||
    Boolean(descripcionGasto) ||
    Object.keys(extraFields).length > 0;

  if (!hasContent) return null;

  const cleanExternal = String(externalIdRaw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 48);

  const id = cleanExternal
    ? `n8n-${cleanExternal}`
    : `n8n-fac-${Date.now()}-${index}-${crypto.randomBytes(3).toString('hex')}`;

  const item: StagedN8nFactura = {
    id,
    receivedAtIso,
    source: defaultSource,
    estado: 'pendiente',
    fechaDoc,
    serieDoc,
    noDoc,
    nit,
    proveedor,
    moneda,
    valorFactura,
    aplicaImpuestos,
    porcentajeImpuesto,
    montoImpuesto,
    categoria,
    descripcionGasto,
  };

  if (subtotalParsed !== undefined && subtotalParsed >= 0) {
    item.subtotal = roundMoney(subtotalParsed);
  }
  if (sociedadRaw) item.sociedad = String(sociedadRaw).trim().slice(0, 140);
  if (centroCostoRaw) item.centroCosto = String(centroCostoRaw).trim().slice(0, 140);
  if (cufeRaw) item.cufe = String(cufeRaw).trim().slice(0, 140);
  if (consultorEmailRaw) {
    item.consultorEmail = String(consultorEmailRaw).trim().toLowerCase().slice(0, 160);
  }
  if (archivoNombreRaw) {
    item.archivoNombre = String(archivoNombreRaw).trim().slice(0, 160);
  }
  if (Object.keys(extraFields).length > 0) {
    item.extraFields = extraFields;
  }

  return item;
}

async function readStagedFacturas(): Promise<StagedN8nFactura[]> {
  if (memoryFacturas) return memoryFacturas;
  try {
    const raw = await fs.readFile(STORE_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    memoryFacturas = Array.isArray(parsed) ? parsed : [];
  } catch {
    memoryFacturas = [];
  }
  return memoryFacturas;
}

async function writeStagedFacturas(next: StagedN8nFactura[]): Promise<void> {
  const bounded = next.slice(0, MAX_STAGED_FACTURAS);
  memoryFacturas = bounded;
  try {
    await fs.writeFile(STORE_FILE_PATH, JSON.stringify(bounded), 'utf8');
  } catch {
    // Non-fatal in ephemeral serverless fs; in-memory queue preserves warm state
  }
}

export async function processFacturasGet(params: {
  headers: Record<string, string | string[] | undefined>;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const caller = await verifyCallerFirebaseAuth(params.headers);
  if (!caller.authorized) {
    return {
      status: 401,
      body: { ok: false, error: caller.error || 'No autorizado.' },
    };
  }

  const list = await readStagedFacturas();
  const { configured } = getFacturasTokenStatus();
  return {
    status: 200,
    body: {
      ok: true,
      tokenConfigured: configured,
      pendingCount: list.length,
      facturas: list,
    },
  };
}

export async function processFacturasPost(params: {
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
  dryRun?: boolean;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const tokenCheck = verifyFacturasWebhookToken(params.headers);
  if (!tokenCheck.configured) {
    return {
      status: 503,
      body: {
        ok: false,
        error:
          'El token de seguridad N8N_FACTURAS_TOKEN no está configurado en las variables de entorno / Secrets del servidor.',
      },
    };
  }

  if (!tokenCheck.authorized) {
    return {
      status: 401,
      body: {
        ok: false,
        error:
          'No autorizado. Envía el token válido en el encabezado Authorization: Bearer <N8N_FACTURAS_TOKEN> o X-Facturas-Token.',
      },
    };
  }

  const sanitized = sanitizeJsonValue(params.body);
  const { source, records } = extractCandidateObjects(sanitized);
  const receivedAtIso = new Date().toISOString();

  const normalized: StagedN8nFactura[] = [];
  records.forEach((rec, idx) => {
    const item = normalizeSingleRecord(rec, source, receivedAtIso, idx);
    if (item) normalized.push(item);
  });

  if (normalized.length === 0) {
    return {
      status: 400,
      body: {
        ok: false,
        error:
          'El JSON recibido no contiene datos válidos de factura (ej. proveedor, noDoc, fecha, valorFactura/total o descripción).',
      },
    };
  }

  if (params.dryRun) {
    return {
      status: 200,
      body: {
        ok: true,
        dryRun: true,
        count: normalized.length,
        facturas: normalized,
        message: `Payload válido (${normalized.length} factura(s) listas para guardar).`,
      },
    };
  }

  const existing = await readStagedFacturas();
  const incomingIds = new Set(normalized.map((f) => f.id));
  const merged = [...normalized, ...existing.filter((f) => !incomingIds.has(f.id))];
  await writeStagedFacturas(merged);

  return {
    status: 201,
    body: {
      ok: true,
      count: normalized.length,
      facturas: normalized,
      pendingCount: Math.min(merged.length, MAX_STAGED_FACTURAS),
      message: `${normalized.length} factura(s) recibida(s) desde n8n y guardada(s) correctamente.`,
    },
  };
}

export async function processFacturasDelete(params: {
  headers: Record<string, string | string[] | undefined>;
  id?: string;
  ids?: string[];
  clearAll?: boolean;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const caller = await verifyCallerFirebaseAuth(params.headers);
  if (!caller.authorized) {
    return {
      status: 401,
      body: { ok: false, error: caller.error || 'No autorizado.' },
    };
  }

  const existing = await readStagedFacturas();
  if (params.clearAll) {
    await writeStagedFacturas([]);
    return {
      status: 200,
      body: { ok: true, removed: existing.length, pendingCount: 0 },
    };
  }

  const removeSet = new Set<string>();
  if (params.id) removeSet.add(params.id.trim());
  if (Array.isArray(params.ids)) {
    params.ids.forEach((x) => {
      const clean = String(x || '').trim();
      if (clean) removeSet.add(clean);
    });
  }

  if (removeSet.size === 0) {
    return {
      status: 400,
      body: { ok: false, error: 'Indica id, ids o all=1 para confirmar la limpieza.' },
    };
  }

  const next = existing.filter((f) => !removeSet.has(f.id));
  await writeStagedFacturas(next);

  return {
    status: 200,
    body: {
      ok: true,
      removed: existing.length - next.length,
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

  const urlObj = new URL(req.url || '/api/facturas', 'http://localhost');
  const headers = req.headers as Record<string, string | string[] | undefined>;

  try {
    if (req.method === 'GET') {
      const result = await processFacturasGet({ headers });
      sendJson(res, result.status, result.body);
      return;
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const dryRun = urlObj.searchParams.get('mode') === 'validate';
      const result = await processFacturasPost({
        body,
        headers,
        dryRun,
      });
      sendJson(res, result.status, result.body);
      return;
    }

    if (req.method === 'DELETE') {
      const id = urlObj.searchParams.get('id') || undefined;
      const idsParam = urlObj.searchParams.get('ids') || '';
      const ids = idsParam
        ? idsParam.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      const clearAll = urlObj.searchParams.get('all') === '1';
      const result = await processFacturasDelete({ headers, id, ids, clearAll });
      sendJson(res, result.status, result.body);
      return;
    }

    sendJson(res, 405, { ok: false, error: 'Método no permitido.' });
  } catch {
    sendJson(res, 400, { ok: false, error: 'Cuerpo JSON inválido.' });
  }
}
