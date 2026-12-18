import crypto from 'node:crypto';
import dns from 'node:dns';
import fsSync from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
try { dns.setDefaultResultOrder('ipv4first'); } catch {}
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const FALLBACK_FIREBASE_PROJECT_ID = 'ai-studio-centrointerempre-9979189b-0990-4938-a420-c66791dd46a0';
const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let cachedFirebaseProjectId: string | null = null;
let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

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
    const raw = fsSync.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw) as { projectId?: unknown };
    if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
      cachedFirebaseProjectId = parsed.projectId.trim();
      return cachedFirebaseProjectId;
    }
  } catch {}
  cachedFirebaseProjectId = FALLBACK_FIREBASE_PROJECT_ID;
  return cachedFirebaseProjectId;
}

function decodeBase64UrlJson(segment: string): Record<string, any> {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as Record<string, any>;
}

function decodeBase64UrlBuffer(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && now < cachedCerts.expiresAt) return cachedCerts.certs;
  const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL);
  if (!resp.ok) throw new Error(`Cert fetch failed (${resp.status})`);
  const certs = (await resp.json()) as Record<string, string>;
  const maxAgeMatch = (resp.headers.get('cache-control') || '').match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  cachedCerts = { certs, expiresAt: now + ttlSec * 1000 };
  return certs;
}

async function verifyCallerFirebaseAuthInline(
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
    return { authorized: false, status: 401, error: 'Token de autenticación vacío.' };
  }
  const projectId = resolveFirebaseProjectId();
  try {
    const parts = idToken.split('.');
    if (parts.length !== 3) throw new Error('Malformed JWT');
    const [headerB64, payloadB64, sigB64] = parts;
    const header = decodeBase64UrlJson(headerB64);
    const payload = decodeBase64UrlJson(payloadB64);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      throw new Error('Invalid JWT header');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) throw new Error('Token expired');
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) throw new Error('Invalid iat');
    if (payload.aud !== projectId) throw new Error('Invalid audience');
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('Invalid issuer');
    if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 128) {
      throw new Error('Invalid sub');
    }
    const certs = await fetchGooglePublicCerts();
    let pemCert = certs[header.kid];
    if (!pemCert) {
      cachedCerts = null;
      pemCert = (await fetchGooglePublicCerts())[header.kid];
    }
    if (!pemCert) throw new Error('Unknown kid');
    const verified = crypto
      .createVerify('RSA-SHA256')
      .update(`${headerB64}.${payloadB64}`)
      .verify(pemCert, decodeBase64UrlBuffer(sigB64));
    if (!verified) throw new Error('Invalid signature');
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!email || payload.email_verified !== true) {
      return {
        authorized: false,
        status: 403,
        error: 'Tu correo de Google debe estar verificado para operar este servicio.',
      };
    }
    return { authorized: true, uid: payload.sub, email };
  } catch {
    return {
      authorized: false,
      status: 401,
      error: 'Sesión inválida o expirada. Vuelve a iniciar sesión en la aplicación.',
    };
  }
}

const ALLOWED_INVOICE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/gif',
  'image/bmp',
  'image/avif',
  'application/pdf',
]);

// Per-model cooldown windows (short 60s on 503 demand spikes, 30 min on 429 daily quota exhaustion)
const modelCooldownUntil = new Map<string, number>();

export interface ExtractInvoicePageImageInput {
  base64Data?: unknown;
  mimeType?: unknown;
  pageNumber?: unknown;
}

export interface ExtractInvoiceRequestBody {
  base64Data?: unknown;
  mimeType?: unknown;
  images?: unknown;
  fileName?: unknown;
  baseCurrency?: unknown;
  multiInvoice?: unknown;
  availableCostCenters?: unknown;
}

export interface ExtractInvoiceResult {
  status: number;
  body: Record<string, unknown>;
}

export function resolveServerGeminiApiKeys(): string[] {
  const candidates = [
    process.env.USER_GEMINI_API_KEY,
    process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GEMINI_API_KEY,
    process.env.API_KEY,
    process.env.VITE_GEMINI_API_KEY,
  ];
  const seen = new Set<string>();
  const nonManaged: string[] = [];
  const managedProxy: string[] = [];

  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'MY_GEMINI_API_KEY' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    if (trimmed.startsWith('__AISTUDIO')) {
      managedProxy.push(trimmed);
    } else {
      nonManaged.push(trimmed);
    }
  }

  return [...nonManaged, ...managedProxy];
}

export function resolveServerGeminiApiKey(): string {
  return resolveServerGeminiApiKeys()[0] || '';
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractUpstreamErrorMeta(err: unknown): {
  code: number | null;
  statusText: string;
  rawMessage: string;
} {
  const rawMessage =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err || '');
  const numericStatus =
    typeof (err as any)?.status === 'number'
      ? (err as any).status
      : typeof (err as any)?.code === 'number'
      ? (err as any).code
      : null;

  let code: number | null = numericStatus;
  let statusText = String((err as any)?.statusText || '');

  if (rawMessage.includes('{')) {
    try {
      const start = rawMessage.indexOf('{');
      const parsed = JSON.parse(rawMessage.slice(start));
      if (typeof parsed?.error?.code === 'number') code = parsed.error.code;
      if (typeof parsed?.error?.status === 'string') statusText = parsed.error.status;
    } catch {
      // ignore non-JSON message
    }
  }

  const upper = `${rawMessage} ${statusText}`.toUpperCase();
  if (!code) {
    if (upper.includes('503') || upper.includes('UNAVAILABLE')) code = 503;
    else if (upper.includes('429') || upper.includes('RESOURCE_EXHAUSTED')) code = 429;
    else if (upper.includes('403') || upper.includes('PERMISSION_DENIED')) code = 403;
    else if (upper.includes('404') || upper.includes('NOT_FOUND')) code = 404;
    else if (upper.includes('500') || upper.includes('INTERNAL')) code = 500;
  }

  return { code, statusText: upper, rawMessage };
}

function isFailoverEligibleError(err: unknown): boolean {
  if (err instanceof SyntaxError) return true;
  const { code, statusText, rawMessage } = extractUpstreamErrorMeta(err);
  const combined = `${statusText} ${rawMessage}`.toUpperCase();
  return (
    code === 503 ||
    code === 502 ||
    code === 500 ||
    code === 429 ||
    code === 504 ||
    code === 404 ||
    code === 408 ||
    combined.includes('NOT_FOUND') ||
    combined.includes('UNAVAILABLE') ||
    combined.includes('HIGH DEMAND') ||
    combined.includes('OVERLOADED') ||
    combined.includes('RESOURCE_EXHAUSTED') ||
    combined.includes('DEADLINE_EXCEEDED') ||
    combined.includes('FETCH FAILED') ||
    combined.includes('ECONNRESET') ||
    combined.includes('ETIMEDOUT') ||
    combined.includes('EMPTY_MODEL_RESPONSE') ||
    combined.includes('INVALID_JSON_RESPONSE')
  );
}

function parseModelJsonObject(rawText: string): Record<string, unknown> {
  let clean = rawText.trim();
  if (clean.startsWith('```')) {
    clean = clean.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  const firstBrace = clean.indexOf('{');
  const lastBrace = clean.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    clean = clean.slice(firstBrace, lastBrace + 1);
  }
  try {
    const parsed = JSON.parse(clean);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('INVALID_JSON_RESPONSE: Expected JSON object');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'JSON parse error';
    throw new Error(`INVALID_JSON_RESPONSE: ${msg}`);
  }
}

function normalizeDateField(raw: unknown): string {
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
  return s;
}

function inferMimeType(rawMime: unknown, base64Data: string, fileName: unknown): string {
  const explicit = String(rawMime || '').trim().toLowerCase();
  if (explicit && explicit !== 'application/octet-stream') {
    return explicit === 'image/jpg' ? 'image/jpeg' : explicit;
  }

  const dataUriMatch = base64Data.match(/^data:([^;]+);base64,/i);
  if (dataUriMatch?.[1]) {
    const fromUri = dataUriMatch[1].trim().toLowerCase();
    if (fromUri && fromUri !== 'application/octet-stream') {
      return fromUri === 'image/jpg' ? 'image/jpeg' : fromUri;
    }
  }

  const lowerName = String(fileName || '').toLowerCase();
  if (lowerName.endsWith('.pdf')) return 'application/pdf';
  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  if (lowerName.endsWith('.heic')) return 'image/heic';
  if (lowerName.endsWith('.heif')) return 'image/heif';
  if (lowerName.endsWith('.gif')) return 'image/gif';
  if (lowerName.endsWith('.bmp')) return 'image/bmp';
  if (lowerName.endsWith('.avif')) return 'image/avif';
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg';

  return 'image/jpeg';
}

function buildInvoiceSystemInstruction(
  targetBaseCurrency: string,
  availableCostCenters: string[] = []
): string {
  const cecoCatalogSection =
    availableCostCenters.length > 0
      ? `\n\nCATÁLOGO DE CENTROS DE COSTO (CECO) VÁLIDOS DE PREMEX:\n${availableCostCenters
          .slice(0, 120)
          .map((c) => `- ${c}`)
          .join('\n')}`
      : '';
  return `Eres un auditor contable senior especializado en lectura y extracción de datos de CUALQUIER tipo de factura, recibo, ticket térmico, factura tamaño carta/oficio o comprobante electrónico de viaje de cualquier país y formato (todas las facturas son diferentes en diseño, idioma, orientación y estructura).

Tu trabajo es analizar cuidadosamente la imagen o PDF adjunto — INCLUSO SI LA FOTO FUE TOMADA CON TELÉFONO CELULAR Y VIENE ROTADA 90°/180°/270°, INCLINADA, CON SOMBRAS, ARRUAGAS, SELLOS ENCIMA ("FACTURA ORIGINAL", "PAGADO", "CANCELADO"), LETRA PEQUEÑA O EN PAPEL TÉRMICO — y extraer los campos solicitados con máxima precisión.

TIPOS DE COMPROBANTES SOPORTADOS (TODOS):
- Facturas electrónicas FEL Guatemala: Factura normal (FACT), Factura Cambiaria (FCAM), Factura Pequeño Contribuyente (FPEQ), Factura Especial (FESP), tickets térmicos de restaurantes, gasolineras, farmacias, ferreterías y parqueos.
- Centroamérica y Latinoamérica: SAR Honduras (CAI/RTN, formato 000-001-01-00000000, ISV 15%), DIAN Colombia (FEV/CUFE, prefijo + consecutivo, IVA 19%/5% o Impoconsumo 8%), CFDI México (RFC, Serie/Folio, IVA 16%), Hacienda Costa Rica (IVA 13%), El Salvador DTE (USD, IVA 13%), Panamá (USD, ITBMS 7%), Nicaragua, República Dominicana, Perú, Ecuador, Chile.
- Viajes e Internacionales: Folios de hoteles (extraer Grand Total / Balance Paid, NO depósitos parciales), boletos aéreos / equipaje (Avianca, Copa, TAG, Aeroméxico, United, American, Delta, Latam), Uber, DiDi, InDrive, Airbnb, Booking, Expedia, peajes, alquiler de vehículos y recibos simples o manuscritos.

INSTRUCCIONES CRÍTICAS POR CAMPO:
1. fechaDoc: Fecha de EMISIÓN o TRANSACCIÓN del documento convertida estrictamente al formato DD/MM/YYYY (ej. "09/11/2026").
   - Usa la fecha de emisión/facturación/certificación/caja, NUNCA la fecha de vencimiento ni fecha de autorización de imprenta/CAI si existe fecha de emisión.
   - Si aparece escrita con mes en texto (ej. "07 de julio de 2023" o "NOV 09, 2026"), conviértela a DD/MM/YYYY. Si no es legible, devuelve "".
2. serieDoc: Serie o prefijo fiscal del documento SOLO si aplica y aparece impreso.
   - FEL Guatemala: código tras "SERIE:" (frecuentemente 8 caracteres hexadecimales como "3B59D04F", "6B3BA528", "FD0887E5") o prefijo alfanumérico.
   - Honduras SAR: primeros bloques antes del último guion si viene separado (ej. "000-001-01").
   - DIAN Colombia / CFDI México: prefijo o serie (ej. "SETT", "FE", "A").
   - Si el comprobante NO tiene serie (Uber, Airbnb, hoteles extranjeros, tickets simples), devuelve "".
3. noDoc: Número de factura, Número de DTE, correlativo, folio o código de confirmación/reserva (ej. "3664019122", "3564651523", "RC4AM3PJBD"). No repitas la serie dentro de noDoc si ya la separaste en serieDoc.
4. nit: NIT, RTN, RUC, RFC, Cédula Jurídica o Tax ID del EMISOR / PROVEEDOR únicamente.
   - REGLA CRÍTICA DE EMISOR VS RECEPTOR (en tickets térmicos Y en facturas tamaño carta / Factura Cambiaria):
     * El EMISOR (quien vende el bien o servicio) y su NIT están junto al logo/encabezado principal de la empresa vendedora.
     * El COMPRADOR / RECEPTOR aparece en el recuadro de cliente/nombre/NIT del comprador (frecuentemente "PREMEZCLAS LATINOAMERICANAS, SOCIEDAD ANONIMA", "PREMEX", "ANITOX", "CONSUMIDOR FINAL", "CF" o el nombre del consultor).
     * El CERTIFICADOR FEL aparece al pie de página (ej. "CERTIFICADOR: INFILE, S.A. NIT: 12521337", "AINNOVA, SOCIEDAD ANONIMA NIT 50407754", "DIGIFACT", "MEGAPRINT", "G4S", "CORPOSISTEMAS", "GUATEFACTURAS").
     * NUNCA devuelvas el NIT ni el nombre de Premex / Premezclas Latinoamericanas / Anitox / Consumidor Final / CF ni el NIT del Certificador. Devuelve ÚNICAMENTE el NIT del EMISOR vendedor.
   - Si es un recibo extranjero o informal sin NIT/ID fiscal visible, devuelve "".
5. proveedor: Nombre comercial o razón social clara del EMISOR (ej. "ITEMS INDUSTRIAL, S.A.", "FRANQUICIA DE SERVICIO Y CALIDAD, S.A.", "La paneria, s.a.", "Uno Guatemala, s. a", "Uber", "AIRBNB"). NUNCA pongas el nombre del comprador/cliente ni del certificador.
6. moneda: Identifica la moneda original del documento usando símbolos, códigos ISO, "TOTAL EN LETRAS" y país del emisor, y devuelve EXACTAMENTE una de estas etiquetas:
   - "Quetzales" (Q, GTQ, FEL Guatemala / SAT)
   - "Dólares" (USD, US$, $, El Salvador, Panamá, EE.UU., Airbnb USD, aerolíneas USD)
   - "Pesos Colombianos" (COP, DIAN Colombia, $ con valores en miles como 45.000)
   - "Lempiras" (L, Lps, HNL, SAR Honduras)
   - "Pesos Mexicanos" (MXN, CFDI México, SAT México)
   - "Euros" (EUR, €)
   - "Colones" (CRC, ₡, Hacienda Costa Rica)
   Si no hay indicio suficiente, sugiere "${targetBaseCurrency}".
7. valorFactura: Monto TOTAL FINAL pagado en la moneda original (número decimal positivo usando punto decimal, ej. 72.00, 2200.00, 346.04).
   - Busca "TOTAL", "TOTAL A PAGAR", "GRAND TOTAL", "TOTAL PAGADO", "AMOUNT PAID", "IMPORTE TOTAL".
   - En facturas tamaño carta o Facturas Cambiarias que incluyan "TOTAL EN LETRAS" (ej. "DOS MIL DOSCIENTOS QUETZALES EXACTOS"), úsalo siempre para confirmar los dígitos exactos del total cuando la fotografía tenga letra pequeña.
   - No devuelvas subtotales parciales, descuentos, ahorro, montos de exención ni vuelto/cambio.
   - Interpreta correctamente separadores de miles y decimales ("Q 2,200.00" -> 2200; "$ 45.000,00" -> 45000).
8. tipoCambioSugerido: Tipo de cambio hacia la moneda base "${targetBaseCurrency}".
   - Si la moneda de la factura es igual a "${targetBaseCurrency}", devuelve exactamente 1.
   - Si aparece un tipo de cambio impreso, úsalo.
   - Si es "Dólares" hacia "Quetzales", sugiere 7.80 (o el impreso). Si no conoces la tasa exacta, devuelve 1 y menciónalo en notasExtraccion.
9. aplicaImpuestos: booleano (true/false) indicando si la factura aplica impuestos fiscales recuperables/gravados:
   - true si muestra IVA, ISV, ITBMS, VAT, Sales Tax, Impoconsumo, o si es una Factura / Factura Cambiaria FEL Régimen General en Guatemala (que incluye 12% IVA en el total aunque no venga desglosado).
   - false si dice "Pequeño Contribuyente" (FPEQ), "No genera derecho a crédito fiscal", "Exento", "No responsable de IVA", recibo simple/manuscrito sin valor fiscal, o plataforma extranjera sin impuesto fiscal local.
10. porcentajeImpuesto: porcentaje numérico aplicable (12 FEL Guatemala general, 15 Honduras ISV, 19 Colombia IVA, 16 México IVA, 13 Costa Rica/El Salvador, 7 Panamá ITBMS, o el % impreso). Devuelve 0 si aplicaImpuestos es false.
11. montoImpuesto: monto numérico de impuesto en la moneda de la factura.
   - Si la factura imprime explícitamente el impuesto (IVA/ISV/VAT/Tax), extrae ese valor exacto.
   - Si aplicaImpuestos es true y el impuesto está incluido en el total sin línea separada (FEL Guatemala IVA 12%), calcula: round(valorFactura - (valorFactura / (1 + porcentajeImpuesto / 100)), 2). En combustible de Guatemala, si aparece IDP o exención temporal de IVA/IDP separada, calcula el IVA únicamente sobre la base gravada si es visible.
   - Si aplicaImpuestos es false, devuelve 0.
12. categoriaSugerida: clasifica estrictamente en una de estas opciones:
   "Alimentación", "Combustible / Lub", "Taxis / Buses", "Hospedaje", "Peajes / Parqueo", "Boletos Aéreos", "Atención a Clientes", "Otros Gastos".
13. descripcionSugerida: resumen breve y útil en español basado en los ítems/conceptos leídos (ej. "Desayuno y café", "Combustible gasolina súper", "Servicio de mantenimiento", "Hospedaje 3 noches").
14. confianza: "alta" si todos los campos clave se leyeron claramente, "media" si algún campo tuvo ligera ambigüedad o falta dato menor, "baja" si la imagen es borrosa o incompleta.
15. notasExtraccion: frase breve y útil en español (máx. 140 caracteres) explicando el tipo de comprobante detectado (ej. "Factura Cambiaria FEL Guatemala régimen general con IVA 12% incluido").
16. tipoDocumentoSugerido: código de documento Odoo FEL/SAT sugerido: elige estrictamente uno entre "FACT" (Factura normal FEL / ticket fiscal), "FCAM" (Factura Cambiaria), "FPEQ" (Factura Pequeño Contribuyente), "FESP" (Factura Especial), "FCAP" (Factura Cambiaria Pequeño Contribuyente), "RDON" (Recibo por Donación), "RECI" (Recibo), "DUCA", "FYDUCA", "FCE" (Factura del exterior / comprobante extranjero) u "OTROS" (otros comprobantes).
17. indicadorImpuestoSugerido: indicador fiscal de impuesto Odoo sugerido según lo escaneado (elige estrictamente uno):
   - "XF": Si el documento es de Pequeño Contribuyente (FPEQ/FCAP o dice "No genera derecho a crédito fiscal").
   - "XE": Si es una factura/servicio del exterior o moneda extranjera sin IVA local (FCE / Airbnb / Uber exterior / aerolínea extranjera).
   - "XA": Compra de BIENES locales gravados con IVA 12% (combustible, gasolina, alimentos/productos, supermercado, farmacia, repuestos, papelería, útiles, suministros, tienda).
   - "XC": Prestación de SERVICIOS locales gravados con IVA 12% (hospedaje/hotel local, restaurante si factura servicio de alimentación, transporte/taxi local con FEL, mantenimiento/reparación, parqueo, correo/encomiendas, telefonía, honorarios, alquiler de vehículo).
   - "XB": Compra de BIENES locales exentos 0% (recibos o bienes sin IVA local).
   - "XO": Servicios locales exentos 0% (recibos de servicios sin IVA, peajes exentos).
18. codigoGastoSugerido: código de gasto Odoo de 6 dígitos que mejor corresponde al concepto escaneado:
   - "720060" (COMBUSTIBLES), "720013" (ALIMENTACION VIAJES), "720051" (ALIMENTACION), "720015" (ALOJAMIENTO/HOTELES), "720012" (TIQUETE INTERNACIONAL), "720014" (TIQUETE NACIONAL), "720024" (TAXIS Y BUSES), "720041" (ARRENDAMIENTO VEHICULOS), "720027" (PEAJES), "720009" (ARRENDAMIENTO PARQUEADERO), "720097" (GASTOS DE REPRESENTACION / atención clientes), "720003" (MANTENIMIENTO FLOTA Y EQUIPO TRANSPORTE), "720000" (MANTENIMIENTO CONSTRUCCIONES Y EDIFICIO), "720028" (PAPELERÍA Y UTILES), "720055" (SUMINISTROS OFICINA/PAPELERIA), "720044" (ELEMENTOS ASEO Y CAFETERIA), "720042" (GASTOS MEDICOS, MEDICAMENTOS Y VACUNAS), "720050" (CORREO / ENCOMIENDAS), "720017" (SERVICIO CORREO), "720019" (SERVICIO LAVANDERIA), "720085" (FLETES NACIONALES), "720132" (TELEFONIA MOVIL), "720135" (HONORARIOS PROFESIONALES), "720184" (DONACIONES), "720185" (IMPUESTO TURISMO), "720107" (LICENCIAS-TRAMITES / otros gastos).
19. centroCostoDetectado: SOLO si en el documento aparece escrito, anotado a mano, sellado o impreso explícitamente un Centro de Costo / CECO / C.C. / Cuenta Analítica / Proyecto (ej. "CECO: GT10000601", "CC 400180", "C.C. Nutreo", "Camión Mitsubishi", "Laboratorio", "Contabilidad", "Producción").
   - Si existe coincidencia con el catálogo de Centros de Costo válidos de Premex, devuelve exactamente la etiqueta del catálogo correspondiente (ej. "400180 NUTREO" o "GT10000601 CONTABILIDAD"); si aparece un código/texto de CECO sin catálogo, devuélvelo tal cual se lee.
   - REGLA ESTRICTA: NO deduzcas ni inventes un centro de costo por el país/ciudad ("Guatemala"), por el nombre del proveedor ni por la categoría del gasto si no hay una anotación explícita de CECO/C.C./Centro de Costo en el comprobante. Si NO aparece ningún centro de costo escrito en el documento, devuelve exactamente "".${cecoCatalogSection}`;
}

const INVOICE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    fechaDoc: {
      type: Type.STRING,
      description: 'Fecha de emisión de la factura en formato DD/MM/YYYY.',
    },
    serieDoc: {
      type: Type.STRING,
      description: 'Serie o prefijo fiscal del documento si aplica, o cadena vacía.',
    },
    noDoc: {
      type: Type.STRING,
      description: 'Número de factura, DTE, correlativo o código de confirmación.',
    },
    nit: {
      type: Type.STRING,
      description: 'NIT, RTN, RUC o RFC del proveedor EMISOR (nunca del comprador/Premex).',
    },
    proveedor: {
      type: Type.STRING,
      description: 'Nombre comercial o razón social del proveedor EMISOR (nunca del comprador/Premex).',
    },
    moneda: {
      type: Type.STRING,
      description:
        'Moneda sugerida: Quetzales, Dólares, Pesos Colombianos, Lempiras, Pesos Mexicanos, Euros o Colones.',
    },
    valorFactura: {
      type: Type.NUMBER,
      description: 'Valor total final pagado de la factura en su moneda original.',
    },
    tipoCambioSugerido: {
      type: Type.NUMBER,
      description: 'Tipo de cambio sugerido hacia la moneda base de reintegro.',
    },
    aplicaImpuestos: {
      type: Type.BOOLEAN,
      description: 'Indica si el comprobante aplica impuestos fiscales (IVA/ISV/VAT).',
    },
    porcentajeImpuesto: {
      type: Type.NUMBER,
      description: 'Porcentaje de impuesto aplicable (ej. 12, 15, 19, 16, 0).',
    },
    montoImpuesto: {
      type: Type.NUMBER,
      description: 'Monto numérico de impuestos en la moneda original.',
    },
    categoriaSugerida: {
      type: Type.STRING,
      description: 'Categoría de viático sugerida.',
    },
    descripcionSugerida: {
      type: Type.STRING,
      description: 'Descripción breve del gasto en español.',
    },
    confianza: {
      type: Type.STRING,
      description: 'Nivel de confianza de la lectura: alta, media o baja.',
    },
    notasExtraccion: {
      type: Type.STRING,
      description: 'Nota breve sobre tipo de documento, impuestos o moneda.',
    },
    tipoDocumentoSugerido: {
      type: Type.STRING,
      description:
        'Código de tipo de documento Odoo sugerido: FACT, FCAM, FPEQ, FESP, FCAP, RDON, RECI, DUCA, FYDUCA, FCE u OTROS.',
    },
    indicadorImpuestoSugerido: {
      type: Type.STRING,
      description:
        'Código de indicador de impuesto Odoo sugerido: XA, XB, XC, XO, XE o XF.',
    },
    codigoGastoSugerido: {
      type: Type.STRING,
      description:
        'Código numérico de cuenta/gasto Odoo de 6 dígitos (ej. 720060, 720013, 720015, 720024, 720027, 720012, 720097, 720107).',
    },
    pageStart: {
      type: Type.INTEGER,
      description:
        'Número entero base 1 de la primera página del PDF enviado donde aparece esta factura (1 = primera página).',
    },
    pageEnd: {
      type: Type.INTEGER,
      description:
        'Número entero base 1 de la última página del PDF enviado donde aparece esta factura (igual a pageStart si es de una sola página).',
    },
    centroCostoDetectado: {
      type: Type.STRING,
      description:
        'Centro de costo / CECO escrito, sellado o impreso explícitamente en el documento (ej. "400180 NUTREO" o "GT10000601 CONTABILIDAD"), o "" si no aparece ninguno.',
    },
  },
  required: [
    'fechaDoc',
    'serieDoc',
    'noDoc',
    'nit',
    'proveedor',
    'moneda',
    'valorFactura',
    'tipoCambioSugerido',
    'aplicaImpuestos',
    'porcentajeImpuesto',
    'montoImpuesto',
    'categoriaSugerida',
    'descripcionSugerida',
    'confianza',
    'notasExtraccion',
    'tipoDocumentoSugerido',
    'indicadorImpuestoSugerido',
    'codigoGastoSugerido',
  ],
};

function buildMultiInvoiceSystemInstruction(
  targetBaseCurrency: string,
  availableCostCenters: string[] = []
): string {
  return `${buildInvoiceSystemInstruction(targetBaseCurrency, availableCostCenters)}

MODO CARGA MASIVA MULTI-FACTURA (PDF CON VARIAS FACTURAS):
- El documento PDF adjunto puede contener MÚLTIPLES facturas, tickets, recibos o comprobantes en sus páginas (una factura por página, varias facturas en una misma página, o una factura larga que ocupe 2 o más páginas).
- Analiza TODAS las páginas de principio a fin y extrae CADA factura/comprobante distinto como un objeto separado dentro del arreglo JSON "invoices", respetando el orden de aparición.
- Si una misma factura continúa en la página siguiente (mismo emisor, misma serie/número o continuación de ítems hasta el total final), devuélvela como UN solo elemento consolidado en "invoices".
- Si hay comprobantes diferentes (distinto proveedor, distinto número de documento o distinto total pagado), crea un elemento independiente en "invoices" por cada uno.
- En "notasExtraccion" de cada elemento, incluye el número de página aproximado (ej. "Pág. 1 · Factura FEL Guatemala 12% IVA").
- Si alguna página es solo un anexo sin montos ni factura (ej. portada en blanco), omítela; no omitas ninguna factura o recibo legible.
- OBLIGATORIO PARA SEPARACIÓN POR PÁGINA: Para CADA factura de "invoices", indica con precisión "pageStart" y "pageEnd" (enteros base 1 dentro del PDF enviado: 1 = primera página del archivo recibido, 2 = segunda página, etc.). Si la factura está solo en la página 2, pon pageStart=2 y pageEnd=2. Si abarca las páginas 2 y 3, pon pageStart=2 y pageEnd=3.`;
}

const MULTI_INVOICE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    invoices: {
      type: Type.ARRAY,
      description:
        'Lista ordenada de todas las facturas, tickets o comprobantes individuales detectados dentro del PDF.',
      items: INVOICE_RESPONSE_SCHEMA,
    },
  },
  required: ['invoices'],
};

interface ExtractionAttemptSpec {
  model: string;
  surface: 'interactions' | 'generateContent';
  useLowThinking: boolean;
  useSchema: boolean;
  delayBeforeMs: number;
  timeoutMs: number;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`DEADLINE_EXCEEDED: ${label} exceeded ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

interface MediaPartInput {
  mimeType: string;
  data: string;
  pageNumber?: number;
}

async function runInvoiceExtractionWithFailover(params: {
  ai: GoogleGenAI;
  mediaParts: MediaPartInput[];
  promptPart: { text: string };
  systemInstruction: string;
  multiInvoice?: boolean;
}): Promise<{ extracted: Record<string, unknown>; modelUsed: string }> {
  const customModel = (process.env.GEMINI_INVOICE_MODEL || '').trim();
  const now = Date.now();
  const totalBase64Len = params.mediaParts.reduce((acc, p) => acc + (p.data?.length || 0), 0);
  const isHeavyPayload = totalBase64Len > 2_000_000;
  const extraTimeoutMs = params.multiInvoice ? 5_000 : isHeavyPayload ? 4_000 : 0;

  // Alternate models & API surfaces on every step so a 503/500/timeout immediately switches model
  const candidateLadder: ExtractionAttemptSpec[] = [
    { model: 'gemini-4-hydrogen', surface: 'interactions', useLowThinking: true, useSchema: false, delayBeforeMs: 0, timeoutMs: 18_000 + extraTimeoutMs },
    { model: 'gemini-3.5-flash-lite', surface: 'interactions', useLowThinking: false, useSchema: false, delayBeforeMs: 250, timeoutMs: 14_000 + extraTimeoutMs },
    { model: 'gemini-4-hydrogen', surface: 'generateContent', useLowThinking: true, useSchema: false, delayBeforeMs: 250, timeoutMs: 13_000 },
    { model: 'gemini-3.5-flash-lite', surface: 'generateContent', useLowThinking: false, useSchema: false, delayBeforeMs: 250, timeoutMs: 11_000 },
  ];

  const healthyOnly = candidateLadder.filter((a) => (modelCooldownUntil.get(a.model) || 0) <= now);
  const orderedLadder = healthyOnly.length > 0 ? healthyOnly : candidateLadder;

  const attempts: ExtractionAttemptSpec[] = customModel
    ? [
        { model: customModel, surface: 'interactions', useLowThinking: false, useSchema: false, delayBeforeMs: 0, timeoutMs: 18_000 + extraTimeoutMs },
        ...orderedLadder.filter((a) => a.model !== customModel),
      ]
    : orderedLadder;

  // Keep hard deadline safely under 60s Cloud Run / Vercel gateway limit so server always returns JSON
  const deadlineAt = Date.now() + 45_000;
  let lastError: unknown = null;
  let sawTransient503 = false;
  let transient503Error: unknown = null;
  const skippedModels = new Set<string>();

  const jsonReminderInstruction = params.multiInvoice
    ? `${params.systemInstruction}\n\nRESPUESTA JSON ESTRICTA: Devuelve únicamente un objeto JSON válido con la clave raíz "invoices" (arreglo de objetos con las claves exactas: fechaDoc, serieDoc, noDoc, nit, proveedor, moneda, valorFactura, tipoCambioSugerido, aplicaImpuestos, porcentajeImpuesto, montoImpuesto, categoriaSugerida, descripcionSugerida, confianza, notasExtraccion, tipoDocumentoSugerido, indicadorImpuestoSugerido, codigoGastoSugerido, centroCostoDetectado, pageStart, pageEnd). Usa "" para cadenas vacías y números reales para montos.`
    : `${params.systemInstruction}\n\nRESPUESTA JSON ESTRICTA: Devuelve únicamente un objeto JSON válido con las claves exactas: fechaDoc, serieDoc, noDoc, nit, proveedor, moneda, valorFactura, tipoCambioSugerido, aplicaImpuestos, porcentajeImpuesto, montoImpuesto, categoriaSugerida, descripcionSugerida, confianza, notasExtraccion, tipoDocumentoSugerido, indicadorImpuestoSugerido, codigoGastoSugerido, centroCostoDetectado. Usa "" para cadenas vacías y números reales para montos.`;

  const hasExplicitPageMarkers = params.mediaParts.some(
    (m) => typeof m.pageNumber === 'number' && m.pageNumber >= 1
  );

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    if (skippedModels.has(attempt.model)) continue;

    const remainingBeforeDelay = deadlineAt - Date.now();
    if (remainingBeforeDelay <= 2_500) break;

    if (attempt.delayBeforeMs > 0 && i > 0) {
      await sleep(Math.min(attempt.delayBeforeMs, Math.max(0, remainingBeforeDelay - 2_500)));
    }

    const effectiveTimeout = Math.min(attempt.timeoutMs, deadlineAt - Date.now());
    if (effectiveTimeout <= 2_500) break;

    try {
      let rawText = '';

      if (attempt.surface === 'interactions') {
        const inputBlocks: Record<string, unknown>[] = [];
        for (const part of params.mediaParts) {
          if (hasExplicitPageMarkers && part.pageNumber) {
            inputBlocks.push({
              type: 'text',
              text: `--- INICIO PÁGINA ${part.pageNumber} DEL PDF ---`,
            });
          }
          const isPdf = part.mimeType === 'application/pdf';
          inputBlocks.push({
            type: isPdf ? 'document' : 'image',
            mime_type: part.mimeType,
            data: part.data,
          });
        }
        inputBlocks.push({
          type: 'text',
          text: params.promptPart.text,
        });

        const interactionPayload: Record<string, unknown> = {
          model: attempt.model,
          system_instruction: jsonReminderInstruction,
          input: inputBlocks,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
          },
          store: false,
        };
        if (attempt.useLowThinking) {
          interactionPayload.generation_config = { thinking_level: 'low' };
        }
        const interaction = await withTimeout(
          (params.ai as any).interactions.create(interactionPayload),
          effectiveTimeout,
          `${attempt.model}:interactions`
        );
        rawText = String((interaction as any)?.output_text ?? '').trim();
      } else {
        const config: Record<string, unknown> = {
          systemInstruction: jsonReminderInstruction,
          responseMimeType: 'application/json',
        };
        if (attempt.useSchema) {
          config.responseSchema = params.multiInvoice
            ? MULTI_INVOICE_RESPONSE_SCHEMA
            : INVOICE_RESPONSE_SCHEMA;
        }
        if (attempt.useLowThinking) {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        const parts: Array<
          | { text: string }
          | { inlineData: { mimeType: string; data: string } }
        > = [];
        for (const part of params.mediaParts) {
          if (hasExplicitPageMarkers && part.pageNumber) {
            parts.push({ text: `--- INICIO PÁGINA ${part.pageNumber} DEL PDF ---` });
          }
          parts.push({
            inlineData: {
              mimeType: part.mimeType,
              data: part.data,
            },
          });
        }
        parts.push(params.promptPart);

        const response = await withTimeout(
          params.ai.models.generateContent({
            model: attempt.model,
            contents: { parts },
            config,
          }),
          effectiveTimeout,
          `${attempt.model}:generateContent`
        );
        rawText = (response.text ?? '').trim();
      }

      if (!rawText) {
        throw new Error('EMPTY_MODEL_RESPONSE');
      }

      const parsed = parseModelJsonObject(rawText);
      modelCooldownUntil.delete(attempt.model);
      return { extracted: parsed, modelUsed: attempt.model };
    } catch (err) {
      lastError = err;
      const { code, statusText, rawMessage } = extractUpstreamErrorMeta(err);
      const shortMsg = rawMessage.replace(/\s+/g, ' ').slice(0, 220);
      console.warn(
        `[viaticos/extract-invoice] Attempt ${i + 1}/${attempts.length} failed on ${attempt.model} (${attempt.surface}, code=${code}, status=${statusText || 'ERR'}): ${shortMsg}`
      );

      if (code === 503 || code === 504 || statusText.includes('UNAVAILABLE') || statusText.includes('DEADLINE_EXCEEDED')) {
        sawTransient503 = true;
        transient503Error = err;
      }

      if (code === 404 || statusText.includes('NOT_FOUND')) {
        skippedModels.add(attempt.model);
        modelCooldownUntil.set(attempt.model, Date.now() + 60 * 60_000);
      } else if (code === 429 || statusText.includes('RESOURCE_EXHAUSTED')) {
        skippedModels.add(attempt.model);
        const isPerDay = statusText.includes('PERDAY') || statusText.includes('PER_DAY') || rawMessage.toUpperCase().includes('PER DAY');
        modelCooldownUntil.set(attempt.model, Date.now() + (isPerDay ? 30 * 60_000 : 60_000));
      }

      if (
        code === 403 ||
        statusText.includes('API_KEY_INVALID') ||
        statusText.includes('PERMISSION_DENIED')
      ) {
        throw err;
      }

      if (!isFailoverEligibleError(err) && code !== 400 && code !== null) {
        throw err;
      }
    }
  }

  throw (sawTransient503 ? transient503Error : lastError) || new Error('No se pudo completar la lectura de la factura.');
}

export async function processExtractInvoiceBody(
  body: ExtractInvoiceRequestBody
): Promise<ExtractInvoiceResult> {
  try {
    const { base64Data, mimeType, images, fileName, baseCurrency, multiInvoice, availableCostCenters } = body ?? {};
    const isMultiInvoice = Boolean(multiInvoice);
    const cleanCostCentersList = Array.isArray(availableCostCenters)
      ? availableCostCenters
          .map((c) => String(c || '').trim())
          .filter(Boolean)
          .slice(0, 120)
      : [];

    const apiKeys = resolveServerGeminiApiKeys();
    if (apiKeys.length === 0) {
      return {
        status: 503,
        body: {
          error:
            'La lectura automática con IA no está activada todavía en este servidor: falta agregar la variable GEMINI_API_KEY en Settings > Secrets o Vercel (Environment Variables) y ejecutar Redeploy. Tu comprobante ya quedó adjunto y puedes ingresar los datos manualmente.',
        },
      };
    }

    const mediaParts: MediaPartInput[] = [];
    if (Array.isArray(images) && images.length > 0) {
      for (const rawItem of images.slice(0, 12)) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as ExtractInvoicePageImageInput;
        if (typeof item.base64Data !== 'string' || !item.base64Data.trim()) continue;
        const cleanMime = inferMimeType(item.mimeType, item.base64Data, fileName);
        if (!ALLOWED_INVOICE_MIMES.has(cleanMime)) {
          return {
            status: 400,
            body: {
              error: `Formato no compatible (${cleanMime || 'desconocido'}). Sube una imagen JPG, PNG, WebP o un archivo PDF.`,
            },
          };
        }
        const normalizedMime = cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime;
        const pure = item.base64Data.includes(',')
          ? item.base64Data.split(',')[1].trim()
          : item.base64Data.trim();
        if (!pure) continue;
        const rawPage = Number(item.pageNumber);
        mediaParts.push({
          mimeType: normalizedMime,
          data: pure,
          ...(Number.isFinite(rawPage) && rawPage >= 1 ? { pageNumber: Math.floor(rawPage) } : {}),
        });
      }
    }

    if (mediaParts.length === 0) {
      if (typeof base64Data !== 'string' || !base64Data.trim()) {
        return {
          status: 400,
          body: {
            error: 'No se recibió el contenido del archivo de la factura.',
          },
        };
      }

      const cleanMime = inferMimeType(mimeType, base64Data, fileName);
      if (!ALLOWED_INVOICE_MIMES.has(cleanMime)) {
        return {
          status: 400,
          body: {
            error: `Formato no compatible (${cleanMime || 'desconocido'}). Sube una imagen JPG, PNG, WebP o un archivo PDF.`,
          },
        };
      }

      const normalizedMime = cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime;
      const pureBase64 = base64Data.includes(',')
        ? base64Data.split(',')[1].trim()
        : base64Data.trim();

      if (!pureBase64) {
        return {
          status: 400,
          body: {
            error: 'El archivo de la factura llegó vacío o dañado. Intenta cargarlo nuevamente.',
          },
        };
      }

      mediaParts.push({
        mimeType: normalizedMime,
        data: pureBase64,
      });
    }

    const targetBaseCurrency =
      typeof baseCurrency === 'string' && baseCurrency.trim()
        ? baseCurrency.trim()
        : 'Quetzales';

    const systemInstruction = isMultiInvoice
      ? buildMultiInvoiceSystemInstruction(targetBaseCurrency, cleanCostCentersList)
      : buildInvoiceSystemInstruction(targetBaseCurrency, cleanCostCentersList);

    const promptPart = {
      text: isMultiInvoice
        ? `Analiza TODAS las páginas adjuntas de este documento (${String(
            fileName || 'documento.pdf'
          )}) y extrae en JSON cada factura, recibo o ticket distinto dentro del arreglo "invoices". Distingue estrictamente entre el EMISOR (proveedor) y el RECEPTOR/COMPRADOR (Premex / Premezclas Latinoamericanas / Anitox / CF, nunca usar como proveedor ni NIT). Para pageStart y pageEnd usa el número exacto de página indicado en el encabezado "--- INICIO PÁGINA X DEL PDF ---" (o base 1 si es PDF directo). La moneda base de liquidación es "${targetBaseCurrency}".`
        : `Analiza esta factura, recibo o comprobante (${String(
            fileName || 'documento'
          )}) e identifica todos los campos solicitados en JSON. Si la foto de celular viene rotada o de lado, léela igualmente en su orientación correcta. Distingue estrictamente entre el EMISOR (proveedor en el encabezado superior) y el RECEPTOR/COMPRADOR (Premex / Premezclas Latinoamericanas / Anitox / CF, que nunca debe ir como proveedor ni NIT). La moneda base de liquidación es "${targetBaseCurrency}".`,
    };

    let extractionResult: { extracted: Record<string, unknown>; modelUsed: string } | null = null;
    let lastAuthError: unknown = null;

    for (const key of apiKeys) {
      try {
        extractionResult = await runInvoiceExtractionWithFailover({
          ai: createGeminiClient(key),
          mediaParts,
          promptPart,
          systemInstruction,
          multiInvoice: isMultiInvoice,
        });
        break;
      } catch (err) {
        const { code, statusText } = extractUpstreamErrorMeta(err);
        if (
          code === 403 ||
          statusText.includes('API_KEY_INVALID') ||
          statusText.includes('PERMISSION_DENIED')
        ) {
          lastAuthError = err;
          continue;
        }
        throw err;
      }
    }

    if (!extractionResult) {
      throw lastAuthError || new Error('API_KEY_INVALID');
    }

    const { extracted, modelUsed } = extractionResult;

    if (isMultiInvoice) {
      const rawList = Array.isArray((extracted as any).invoices)
        ? ((extracted as any).invoices as Record<string, unknown>[])
        : (extracted as any).proveedor || (extracted as any).valorFactura
        ? [extracted]
        : [];
      const normalizedInvoices = rawList
        .filter((item) => item && typeof item === 'object')
        .map((item) => {
          const rawStart = Number(item.pageStart);
          const rawEnd = Number(item.pageEnd);
          const pageStart =
            Number.isFinite(rawStart) && rawStart >= 1 ? Math.floor(rawStart) : undefined;
          const pageEnd =
            Number.isFinite(rawEnd) && rawEnd >= 1
              ? Math.max(pageStart || 1, Math.floor(rawEnd))
              : pageStart;
          return {
            ...item,
            fechaDoc: normalizeDateField(item.fechaDoc),
            ...(pageStart ? { pageStart, pageEnd } : {}),
          };
        })
        .filter(
          (item: Record<string, unknown>) =>
            Boolean(String(item.proveedor || '').trim()) ||
            Number(item.valorFactura || 0) > 0 ||
            Boolean(String(item.noDoc || '').trim())
        );

      return {
        status: 200,
        body: { invoices: normalizedInvoices, modelUsed },
      };
    }

    const normalizedExtracted = {
      ...extracted,
      fechaDoc: normalizeDateField(extracted.fechaDoc),
    };

    return {
      status: 200,
      body: { extracted: normalizedExtracted, modelUsed },
    };
  } catch (err: any) {
    console.error('Error extracting invoice with Gemini:', err);
    const { code, statusText } = extractUpstreamErrorMeta(err);

    if (
      code === 403 ||
      statusText.includes('API_KEY_INVALID') ||
      statusText.includes('PERMISSION_DENIED')
    ) {
      return {
        status: 403,
        body: {
          error:
            'No se pudo autenticar la clave de Gemini API. Verifica la configuración en Settings > Secrets o en las variables de entorno del servidor.',
        },
      };
    }

    if (code === 429 || statusText.includes('RESOURCE_EXHAUSTED')) {
      return {
        status: 429,
        body: {
          error:
            'Se alcanzó temporalmente el límite de solicitudes de lectura automática. Espera unos segundos y presiona "Reintentar lectura IA".',
        },
      };
    }

    if (
      code === 503 ||
      code === 504 ||
      statusText.includes('UNAVAILABLE') ||
      statusText.includes('HIGH DEMAND') ||
      statusText.includes('DEADLINE_EXCEEDED')
    ) {
      return {
        status: code === 504 || statusText.includes('DEADLINE_EXCEEDED') ? 504 : 503,
        body: {
          error:
            'El servicio de lectura IA presenta alta demanda temporal en este instante. Tu comprobante ya quedó adjunto: presiona "Reintentar lectura IA" en unos segundos o completa los campos manualmente.',
        },
      };
    }

    return {
      status: 500,
      body: {
        error:
          'No se pudo completar la lectura automática de esta factura. Tu comprobante quedó adjunto: puedes presionar "Reintentar lectura IA" o digitar los datos manualmente.',
      },
    };
  }
}

type VercelLikeReq = IncomingMessage & {
  body?: unknown;
};

type VercelLikeRes = ServerResponse & {
  status?: (code: number) => VercelLikeRes;
  json?: (data: unknown) => void;
};

async function readJsonBody(req: VercelLikeReq): Promise<ExtractInvoiceRequestBody> {
  if (req.body && typeof req.body === 'object') {
    return req.body as ExtractInvoiceRequestBody;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body) as ExtractInvoiceRequestBody;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as ExtractInvoiceRequestBody;
}

function sendJson(res: VercelLikeRes, status: number, payload: Record<string, unknown>) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (typeof res.status === 'function') {
    const statusRes = res.status(status);
    if (typeof statusRes.json === 'function') {
      statusRes.json(payload);
      return;
    }
  }
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

export default async function handler(req: VercelLikeReq, res: VercelLikeRes) {
  try {
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Método no permitido. Usa POST.' });
      return;
    }

    const caller = await verifyCallerFirebaseAuthInline(
      (req.headers || {}) as Record<string, string | string[] | undefined>
    );
    if (!caller.authorized) {
      sendJson(res, caller.status || 401, {
        error: caller.error || 'Sesión no autorizada para lectura de facturas.',
      });
      return;
    }

    let body: ExtractInvoiceRequestBody;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, {
        error: 'No se pudo interpretar el cuerpo JSON de la solicitud.',
      });
      return;
    }

    const result = await processExtractInvoiceBody(body);
    sendJson(res, result.status, result.body);
  } catch (err) {
    console.error('Unhandled error in /api/viaticos/extract-invoice handler:', err);
    sendJson(res, 500, {
      error:
        'No se pudo completar la lectura automática de esta factura. Tu comprobante quedó adjunto: puedes presionar "Reintentar lectura IA" o digitar los datos manualmente.',
    });
  }
}
