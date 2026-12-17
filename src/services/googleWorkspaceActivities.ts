import {
  ensureGoogleWorkspaceToken,
  getAccessToken,
  reconnectGoogleWorkspace,
  setAccessToken,
} from './auth';
import {
  MaterializedActivityAssignment,
  formatBusinessDayLabel,
  formatPeriodLabel,
  formatShortDateEs,
  formatDateTimeEs,
} from '../utils/activities';
import { getNextMonthPeriodKey } from '../utils/countryHolidays';
import { ActivityGoogleTaskLink } from '../types';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_UPLOAD_API_BASE = 'https://www.googleapis.com/upload/gmail/v1/users/me';
const TASKS_API_BASE = 'https://tasks.googleapis.com/tasks/v1';

export const PREMEX_GOOGLE_TASKS_LIST_TITLE = 'Mis tareas (Gmail)';
export const LEGACY_PREMEX_GOOGLE_TASKS_LIST_TITLE = 'Premex · Panel de Actividades';

export interface GmailAttachment {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export class GoogleWorkspaceAuthError extends Error {
  readonly statusCode?: number;
  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'GoogleWorkspaceAuthError';
    this.statusCode = statusCode;
  }
}

export const parseEmailAddressList = (raw: string): string[] => {
  return Array.from(
    new Set(
      String(raw || '')
        .replace(/[<>]/g, ' ')
        .split(/[,;/|\n\r\s]+/)
        .map((part) => part.trim())
        .filter((part) => part.includes('@') && part.indexOf('@') > 0 && part.indexOf('.', part.indexOf('@')) > 0)
    )
  );
};

const requireToken = async (tokenOverride?: string | null): Promise<string> => {
  const override = (tokenOverride || '').trim();
  if (override) return override;
  const fresh =
    (await ensureGoogleWorkspaceToken({ interactive: true })) ||
    (await getAccessToken()) ||
    '';
  if (!fresh) {
    throw new GoogleWorkspaceAuthError(
      'Activa tu sesión de Google para habilitar Gmail y Google Tasks.',
      401
    );
  }
  return fresh;
};

const workspaceFetch = async (
  url: string,
  init: RequestInit,
  serviceName: string,
  tokenOverride?: string | null
): Promise<Response> => {
  const token = await requireToken(tokenOverride);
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

  // Transparently renew expired 1-hour OAuth token once without forcing permission consent
  setAccessToken(null);
  const renewed = await reconnectGoogleWorkspace({ forceConsent: false });
  if (!renewed) {
    return res;
  }
  return fetch(url, { ...init, headers: buildHeaders(renewed) });
};

const parseWorkspaceError = async (res: Response, serviceName: string): Promise<Error> => {
  const body = await res.json().catch(() => ({}));
  const msg = String(body?.error?.message || `Error HTTP ${res.status}`);
  const lower = msg.toLowerCase();

  if (res.status === 401 || lower.includes('invalid credentials') || lower.includes('unauthenticated')) {
    // Clear stale in-memory token so UI accurately prompts renewal
    setAccessToken(null);
    return new GoogleWorkspaceAuthError(
      `Tu sesión de ${serviceName} expiró. Presiona "Autorizar Google" para renovarla y continuar.`,
      401
    );
  }

  if (
    res.status === 403 &&
    (lower.includes('insufficient') ||
      lower.includes('scope') ||
      lower.includes('permission denied') ||
      lower.includes('request had insufficient authentication'))
  ) {
    setAccessToken(null);
    return new GoogleWorkspaceAuthError(
      `Faltan permisos de ${serviceName} en Google (${msg}). Presiona "Autorizar Google" y acepta los permisos solicitados.`,
      403
    );
  }

  if (res.status === 403 && (lower.includes('has not been used') || lower.includes('disabled'))) {
    return new Error(
      `${serviceName}: La API de ${serviceName} no está habilitada en el proyecto Google Cloud (${msg}).`
    );
  }

  return new Error(`${serviceName} (HTTP ${res.status}): ${msg}`);
};

/**
 * RFC 2047 UTF-8 Base64 encoding for email headers, safely chunked into <=42 UTF-8 byte
 * encoded-words so long Spanish subjects never break strict MIME parsers.
 */
const encodeMimeHeaderUtf8 = (text: string): string => {
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let currentChars = '';
  let currentBytes = 0;

  for (const ch of text) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > 42 && currentChars.length > 0) {
      chunks.push(currentChars);
      currentChars = ch;
      currentBytes = chBytes;
    } else {
      currentChars += ch;
      currentBytes += chBytes;
    }
  }
  if (currentChars.length > 0) {
    chunks.push(currentChars);
  }

  return chunks
    .map((chunk) => {
      const bytes = encoder.encode(chunk);
      let binary = '';
      bytes.forEach((b) => {
        binary += String.fromCharCode(b);
      });
      return `=?UTF-8?B?${btoa(binary)}?=`;
    })
    .join('\r\n ');
};

// Safe chunked Base64 encoder for arbitrary binary payloads (prevents call-stack overflow on large PDFs)
const encodeUint8ArrayToBase64Lines = (bytes: Uint8Array): string => {
  const CHUNK_SIZE = 0x8000; // 32KB chunks (multiple of 3 would be 32766, but concatenating binary first is safe)
  const binaryParts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    let chunkStr = '';
    for (let j = 0; j < slice.length; j++) {
      chunkStr += String.fromCharCode(slice[j]);
    }
    binaryParts.push(chunkStr);
  }
  const b64 = btoa(binaryParts.join(''));
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
};

// RFC 4648 base64url encoding required by Gmail JSON messages.send API
const encodeBase64UrlUtf8 = (rawMime: string): string => {
  const bytes = new TextEncoder().encode(rawMime);
  const CHUNK_SIZE = 0x8000;
  const binaryParts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    let chunkStr = '';
    for (let j = 0; j < slice.length; j++) {
      chunkStr += String.fromCharCode(slice[j]);
    }
    binaryParts.push(chunkStr);
  }
  return btoa(binaryParts.join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const sanitizeAsciiFilename = (filename: string): string => {
  const cleaned = String(filename || 'archivo')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/["\\\r\n]/g, '')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .trim();
  return cleaned || 'archivo';
};

const escapeHtml = (input: string): string =>
  String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const getActivitiesAppUrl = (options?: {
  periodKey?: string;
  autoTasks?: boolean;
}): string => {
  if (typeof window === 'undefined') return '';
  const query = new URLSearchParams({ m: 'actividades' });
  if (options?.periodKey) {
    query.set('periodo', options.periodKey);
  }
  if (options?.autoTasks) {
    query.set('autoTasks', '1');
  }
  return `${window.location.origin}${window.location.pathname}?${query.toString()}`;
};

/**
 * Formats an editable corporate plain-text message body into a clean Premex HTML email
 * preserving alignment/spacing (ideal for Intercompany statements & Viáticos summaries).
 */
export const buildCorporatePlainTextHtmlEmail = (params: {
  moduleLabel: string;
  title: string;
  subtitle?: string;
  bodyText: string;
  attachmentNames?: string[];
  accentHex?: string;
  preserveMonospace?: boolean;
}): string => {
  const accent = params.accentHex || '#132B63';
  const safeBody = escapeHtml(params.bodyText || '');
  const bodyHtml = params.preserveMonospace
    ? `<pre style="margin:0;white-space:pre-wrap;word-wrap:break-word;font-family:'Segoe UI',Roboto,Arial,Helvetica,sans-serif;font-size:13px;line-height:1.6;color:#1E293B;">${safeBody}</pre>`
    : safeBody
        .split(/\r?\n/)
        .map((line) => (line.trim() === '' ? '<div style="height:10px;"></div>' : `<div style="margin:0 0 3px 0;">${line.replace(/  /g, '&nbsp;&nbsp;')}</div>`))
        .join('');

  const attachmentsBlock =
    params.attachmentNames && params.attachmentNames.length > 0
      ? `<div style="margin-top:18px;padding:12px 14px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;">
          <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#475569;margin-bottom:6px;">
            Archivos adjuntos incluidos (${params.attachmentNames.length})
          </div>
          <ul style="margin:0;padding-left:18px;font-size:12px;color:#0F172A;line-height:1.6;">
            ${params.attachmentNames.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}
          </ul>
        </div>`
      : '';

  return `
    <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:740px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">
      <div style="background:${accent};padding:18px 24px;color:#FFFFFF;">
        <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#BAE6FD;font-weight:600;">
          Premex · ${escapeHtml(params.moduleLabel)}
        </div>
        <div style="font-size:17px;font-weight:700;margin-top:4px;">
          ${escapeHtml(params.title)}
        </div>
        ${
          params.subtitle
            ? `<div style="font-size:12px;color:#DBEAFE;margin-top:3px;">${escapeHtml(params.subtitle)}</div>`
            : ''
        }
      </div>
      <div style="padding:22px 24px;color:#1E293B;font-size:13px;line-height:1.6;">
        ${bodyHtml}
        ${attachmentsBlock}
        <p style="margin:20px 0 0 0;padding-top:12px;border-top:1px solid #E2E8F0;font-size:11px;color:#94A3B8;">
          Enviado directamente desde Premex 360 vía Gmail.
        </p>
      </div>
    </div>
  `;
};

/**
 * Sends a real HTML email (with optional binary attachments such as Excel .xlsx and PDF .pdf)
 * via the authenticated user's Gmail account.
 * Caller MUST present an explicit confirmation dialog before invoking this function.
 */
export const sendGmailHtmlMessage = async (params: {
  to: string[];
  cc?: string[];
  subject: string;
  htmlBody: string;
  attachments?: GmailAttachment[];
  accessTokenOverride?: string | null;
}): Promise<{ id: string; threadId?: string }> => {
  const token = await requireToken(params.accessTokenOverride);
  const cleanTo = Array.from(
    new Set(params.to.map((e) => e.trim()).filter((e) => e && e.includes('@')))
  );
  if (cleanTo.length === 0) {
    throw new Error('Debes indicar al menos un correo destinatario válido.');
  }
  const cleanCc = Array.from(
    new Set(
      (params.cc || [])
        .map((e) => e.trim())
        .filter((e) => e && e.includes('@') && !cleanTo.includes(e))
    )
  );

  const attachments = (params.attachments || []).filter((a) => a && a.bytes && a.bytes.length > 0);
  const htmlBytes = new TextEncoder().encode(params.htmlBody);
  const base64Body = encodeUint8ArrayToBase64Lines(htmlBytes);

  if (attachments.length === 0) {
    const headers = [
      `To: ${cleanTo.join(', ')}`,
      ...(cleanCc.length > 0 ? [`Cc: ${cleanCc.join(', ')}`] : []),
      `Subject: ${encodeMimeHeaderUtf8(params.subject)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
    ];

    const rawMime = `${headers.join('\r\n')}\r\n\r\n${base64Body}`;
    const rawEncoded = encodeBase64UrlUtf8(rawMime);

    const res = await workspaceFetch(
      `${GMAIL_API_BASE}/messages/send`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: rawEncoded }),
      },
      'Gmail',
      token
    );

    if (!res.ok) {
      throw await parseWorkspaceError(res, 'Gmail');
    }

    return (await res.json()) as { id: string; threadId?: string };
  }

  // Validate total payload size against Gmail's 25MB limit (~18.5MB raw before Base64 expansion)
  const totalRawBytes = attachments.reduce((sum, att) => sum + att.bytes.byteLength, 0);
  if (totalRawBytes > 18.5 * 1024 * 1024) {
    const sizeMb = (totalRawBytes / (1024 * 1024)).toFixed(1);
    throw new Error(
      `Los archivos adjuntos suman ${sizeMb} MB y superan el límite seguro de Gmail (18.5 MB antes de codificación). Reduce el tamaño de las fotos de comprobantes o descarga los archivos manualmente.`
    );
  }

  const boundary = `premex_mixed_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const mimeSections: string[] = [
    [
      `To: ${cleanTo.join(', ')}`,
      ...(cleanCc.length > 0 ? [`Cc: ${cleanCc.join(', ')}`] : []),
      `Subject: ${encodeMimeHeaderUtf8(params.subject)}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ].join('\r\n'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Body,
  ];

  for (const att of attachments) {
    const asciiName = sanitizeAsciiFilename(att.filename);
    const utf8Name = encodeURIComponent(att.filename || asciiName);
    const attBase64 = encodeUint8ArrayToBase64Lines(att.bytes);
    mimeSections.push(
      `--${boundary}`,
      `Content-Type: ${att.mimeType}; name="${asciiName}"; name*=UTF-8''${utf8Name}`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`,
      '',
      attBase64
    );
  }

  mimeSections.push(`--${boundary}--`, '');
  const rawMultipartMime = mimeSections.join('\r\n');

  // Use Gmail media upload endpoint (supports up to 35MB raw RFC822 messages cleanly without JSON overhead)
  const res = await workspaceFetch(
    `${GMAIL_UPLOAD_API_BASE}/messages/send?uploadType=media`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'message/rfc822',
      },
      body: rawMultipartMime,
    },
    'Gmail',
    token
  );

  if (!res.ok) {
    throw await parseWorkspaceError(res, 'Gmail');
  }

  return (await res.json()) as { id: string; threadId?: string };
};

/**
 * Builds a clean, subtle executive reminder digest email for an assignee.
 */
export const buildSubtleReminderEmail = (params: {
  recipientName: string;
  periodKey: string;
  items: MaterializedActivityAssignment[];
  senderName: string;
  customMessage?: string;
}): { subject: string; htmlBody: string } => {
  const periodLabel = formatPeriodLabel(params.periodKey);
  const appUrl = getActivitiesAppUrl({ periodKey: params.periodKey, autoTasks: true });
  const single = params.items.length === 1;
  const subject = single
    ? `Recordatorio · ${params.items[0].activity.nombre} (${params.items[0].society.codigo}) · ${periodLabel}`
    : `Agenda de actividades pendientes · ${periodLabel} (${params.items.length})`;

  const rowsHtml = params.items
    .map((item) => {
      const statusColor =
        item.trafficLight === 'vencida'
          ? '#DC2626'
          : item.trafficLight === 'proxima'
          ? '#D97706'
          : '#334155';
      const statusLabel =
        item.trafficLight === 'vencida'
          ? 'Vencida'
          : item.trafficLight === 'proxima'
          ? 'Pronto a cumplir'
          : 'Programada';

      const societyLabel =
        item.isGroupedProcess && item.groupedSocieties?.length
          ? `Agrupado (${item.groupedSocieties.map((s) => s.codigo).join(', ')})`
          : item.society.codigo;

      return `
        <tr>
          <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:13px;color:#0F172A;font-weight:600;">
            ${escapeHtml(item.activity.nombre)}
          </td>
          <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#334155;">
            ${escapeHtml(societyLabel)}
          </td>
          <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#475569;">
            ${escapeHtml(item.activity.periodicidad)}
          </td>
          <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:${statusColor};font-weight:600;white-space:nowrap;">
            ${escapeHtml(formatShortDateEs(item.execution.fechaSugerida))} · ${statusLabel}
          </td>
        </tr>`;
    })
    .join('');

  const customNoteBlock = params.customMessage?.trim()
    ? `<p style="margin:0 0 16px 0;padding:12px 14px;background:#F8FAFC;border-left:3px solid #1E60A8;font-size:13px;color:#334155;line-height:1.5;">${escapeHtml(
        params.customMessage.trim()
      )}</p>`
    : '';

  const htmlBody = `
    <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:660px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">
      <div style="background:#132B63;padding:18px 24px;color:#FFFFFF;">
        <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#93C5FD;font-weight:600;">
          Premex · Panel de Actividades · ${escapeHtml(periodLabel)}
        </div>
        <div style="font-size:18px;font-weight:700;margin-top:4px;">
          Recordatorio de actividades programadas
        </div>
      </div>

      <div style="padding:22px 24px;color:#1E293B;font-size:14px;line-height:1.6;">
        <p style="margin:0 0 14px 0;">
          Hola <strong>${escapeHtml(params.recipientName)}</strong>,
        </p>
        <p style="margin:0 0 16px 0;color:#475569;font-size:13px;">
          Te compartimos el resumen de actividades bajo tu responsabilidad para <strong>${escapeHtml(
            periodLabel
          )}</strong> y sus fechas sugeridas de cumplimiento:
        </p>
        ${customNoteBlock}

        <table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;margin-bottom:18px;">
          <thead>
            <tr style="background:#F8FAFC;">
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Actividad</th>
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Sociedad</th>
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Frecuencia</th>
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Fecha sugerida</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>

        ${
          appUrl
            ? `<div style="margin-top:6px;">
                 <a href="${escapeHtml(
                   appUrl
                 )}" style="display:inline-block;background:#059669;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:700;padding:11px 20px;border-radius:8px;">
                   Cargar mis tareas en Google Tasks
                 </a>
               </div>
               <p style="margin:8px 0 0 0;font-size:11px;color:#64748B;line-height:1.5;">
                 Al hacer clic, confirmarás en 1 paso la carga directa a tu lista &ldquo;Mis tareas&rdquo; de Gmail sin navegar por la app; luego puedes cerrar esa pestaña y marcarlas como cumplidas desde Gmail.
               </p>`
            : ''
        }

        <p style="margin:20px 0 0 0;font-size:12px;color:#94A3B8;">
          Premex · ${escapeHtml(params.senderName)}
        </p>
      </div>
    </div>
  `;

  return { subject, htmlBody };
};

/**
 * Builds a clear completion confirmation email sent to admins / designated list via Gmail.
 */
export const buildCompletionConfirmationEmail = (params: {
  items: {
    activityName: string;
    periodicity: string;
    societyCode: string;
    periodKey: string;
    fechaSugerida: string;
    responsibleName: string;
    confirmedByName: string;
    confirmedByEmail: string;
    completedAtIso: string;
    origin: 'panel' | 'google_tasks';
    comment?: string;
  }[];
}): { subject: string; htmlBody: string } => {
  const first = params.items[0];
  const periodLabel = formatPeriodLabel(first?.periodKey || '');
  const appUrl = getActivitiesAppUrl();
  const subject =
    params.items.length === 1
      ? `Actividad cumplida · ${first.activityName} (${first.societyCode}) · ${periodLabel}`
      : `${params.items.length} actividades cumplidas · ${periodLabel}`;

  const rowsHtml = params.items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:13px;color:#0F172A;font-weight:600;">
          ${escapeHtml(item.activityName)}
          ${
            item.comment
              ? `<div style="font-weight:400;font-size:12px;color:#475569;margin-top:3px;">Nota: ${escapeHtml(
                  item.comment
                )}</div>`
              : ''
          }
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#334155;">
          ${escapeHtml(item.societyCode)}
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#334155;">
          ${escapeHtml(item.responsibleName)}
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#475569;white-space:nowrap;">
          ${escapeHtml(formatShortDateEs(item.fechaSugerida))}
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#059669;font-weight:600;white-space:nowrap;">
          ${escapeHtml(formatDateTimeEs(item.completedAtIso))}
          <div style="font-weight:400;font-size:11px;color:#64748B;">
            ${item.origin === 'google_tasks' ? 'Vía Google Tasks (Gmail)' : 'Vía Panel Premex'}
          </div>
        </td>
      </tr>`
    )
    .join('');

  const htmlBody = `
    <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:720px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">
      <div style="background:#059669;padding:18px 24px;color:#FFFFFF;">
        <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#D1FAE5;font-weight:600;">
          Confirmación de Cumplimiento · ${escapeHtml(periodLabel)}
        </div>
        <div style="font-size:18px;font-weight:700;margin-top:4px;">
          ${
            params.items.length === 1
              ? 'Actividad marcada como cumplida'
              : `${params.items.length} actividades marcadas como cumplidas`
          }
        </div>
      </div>

      <div style="padding:22px 24px;color:#1E293B;font-size:13px;line-height:1.6;">
        <p style="margin:0 0 16px 0;color:#475569;">
          Se ha registrado el cumplimiento de la siguiente gestión en el <strong>Panel de Actividades Premex</strong> por <strong>${escapeHtml(
            first?.confirmedByName || first?.confirmedByEmail || 'Usuario'
          )}</strong>:
        </p>

        <table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;margin-bottom:18px;">
          <thead>
            <tr style="background:#F8FAFC;">
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Actividad</th>
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Sociedad</th>
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Responsable</th>
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Fecha sug.</th>
              <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Cumplida</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>

        ${
          appUrl
            ? `<a href="${escapeHtml(
                appUrl
              )}" style="display:inline-block;background:#132B63;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:600;padding:10px 18px;border-radius:8px;">
                 Ver avance en el Panel de Actividades
               </a>`
            : ''
        }

        <p style="margin:18px 0 0 0;font-size:11px;color:#94A3B8;">
          Notificación enviada desde el Panel de Actividades Premex.
        </p>
      </div>
    </div>
  `;

  return { subject, htmlBody };
};

// ============================================================================
// Google Tasks API (Two-Way Sync with Gmail's Primary "Mis tareas" Sidebar)
// ============================================================================

export interface GoogleTaskItem {
  id: string;
  title: string;
  notes?: string;
  status: 'needsAction' | 'completed';
  due?: string;
  completed?: string;
  updated?: string;
  taskListId?: string;
}

export interface GoogleTaskList {
  id: string;
  title: string;
}

const PREMEX_TASK_TAG_REGEX = /\[PREMEX-ACT:([^\]]+)\]/;
const PREMEX_CLOSURE_TAG_REGEX = /\[PREMEX-CLOSURE:([^\]]+)\]/;

export const extractExecutionIdFromTaskNotes = (notes?: string): string | null => {
  if (!notes) return null;
  const match = PREMEX_TASK_TAG_REGEX.exec(notes);
  return match ? match[1].trim() : null;
};

export const extractClosureExecutionIdFromTaskNotes = (notes?: string): string | null => {
  if (!notes) return null;
  const match = PREMEX_CLOSURE_TAG_REGEX.exec(notes);
  return match ? match[1].trim() : null;
};

/**
 * Resolves the signed-in user's default Google TaskList ("Mis tareas" in Gmail right sidebar)
 * so every enabled activity is visible immediately upon opening Gmail without switching lists.
 */
export const getDefaultGoogleTaskList = async (
  accessTokenOverride?: string | null
): Promise<GoogleTaskList> => {
  const res = await workspaceFetch(
    `${TASKS_API_BASE}/users/@me/lists/@default`,
    {},
    'Google Tasks',
    accessTokenOverride
  );
  if (!res.ok) {
    throw await parseWorkspaceError(res, 'Google Tasks');
  }
  return (await res.json()) as GoogleTaskList;
};

const fetchTasksFromList = async (
  taskListId: string,
  token: string
): Promise<GoogleTaskItem[]> => {
  const tasks: GoogleTaskItem[] = [];
  let pageToken: string | undefined;
  let pages = 0;

  do {
    const query = new URLSearchParams({
      showCompleted: 'true',
      showHidden: 'true',
      maxResults: '100',
      ...(pageToken ? { pageToken } : {}),
    });
    const res = await workspaceFetch(
      `${TASKS_API_BASE}/lists/${encodeURIComponent(taskListId)}/tasks?${query.toString()}`,
      {},
      'Google Tasks',
      token
    );
    if (!res.ok) {
      throw await parseWorkspaceError(res, 'Google Tasks');
    }
    const body = (await res.json()) as { items?: GoogleTaskItem[]; nextPageToken?: string };
    if (Array.isArray(body.items)) {
      tasks.push(...body.items.map((t) => ({ ...t, taskListId })));
    }
    pageToken = body.nextPageToken;
    pages++;
  } while (pageToken && pages < 5);

  return tasks;
};

/**
 * Lists all Premex tasks (both pending and completed) from Gmail's default "Mis tareas" list
 * AND any legacy "Premex · Panel de Actividades" list so two-way sync always detects completions.
 */
export const listPremexGoogleTasks = async (
  accessTokenOverride?: string | null
): Promise<{
  defaultList: GoogleTaskList;
  tasks: GoogleTaskItem[];
}> => {
  const token = await requireToken(accessTokenOverride);

  // Fetch all user lists to identify both @default and any legacy Premex list
  const listsRes = await workspaceFetch(
    `${TASKS_API_BASE}/users/@me/lists?maxResults=100`,
    {},
    'Google Tasks',
    token
  );
  if (!listsRes.ok) {
    throw await parseWorkspaceError(listsRes, 'Google Tasks');
  }
  const listsData = (await listsRes.json()) as { items?: GoogleTaskList[] };
  const allLists = listsData.items || [];

  const defaultList =
    allLists[0] || (await getDefaultGoogleTaskList(token));

  const legacyList = allLists.find(
    (item) =>
      item.id !== defaultList.id &&
      item.title?.trim().toLowerCase() === LEGACY_PREMEX_GOOGLE_TASKS_LIST_TITLE.toLowerCase()
  );

  const listsToScan = legacyList ? [defaultList, legacyList] : [defaultList];
  const combinedTasks: GoogleTaskItem[] = [];

  for (const list of listsToScan) {
    const items = await fetchTasksFromList(list.id, token);
    combinedTasks.push(...items);
  }

  return { defaultList, tasks: combinedTasks };
};

const formatGoogleTaskPayload = (item: MaterializedActivityAssignment) => {
  const periodLabel = formatPeriodLabel(item.periodKey);
  const title = `[${item.society.codigo}] ${item.activity.nombre} · ${periodLabel}`;
  const due = `${item.execution.fechaSugerida}T00:00:00.000Z`;
  const appUrl = getActivitiesAppUrl();
  const respSummary = item.responsibles
    .map((r) => (r.email ? `${r.nombre} (${r.email})` : r.nombre))
    .join(', ');
  const isDone = item.execution.estado === 'realizada';
  const doneLine = isDone
    ? `Estado: CUMPLIDA por ${
        item.execution.completadaPorNombre || item.execution.completadaPorEmail || 'Responsable'
      } (${formatDateTimeEs(item.execution.completadaAtIso)})`
    : '';
  const societyText =
    item.isGroupedProcess && item.groupedSocieties?.length
      ? `Agrupado (${item.groupedSocieties.map((s) => s.codigo).join(', ')})`
      : item.society.codigo;
  const notes = [
    `Sociedad: ${societyText}`,
    `Periodo: ${periodLabel} (${item.activity.periodicidad})`,
    `Responsable(s): ${respSummary}`,
    `Fecha sugerida: ${formatShortDateEs(item.execution.fechaSugerida)}`,
    doneLine,
    item.activity.descripcion ? `Detalle: ${item.activity.descripcion}` : '',
    appUrl ? `Panel Premex: ${appUrl}` : '',
    `[PREMEX-ACT:${item.executionId}]`,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    title,
    notes,
    due,
    status: isDone ? ('completed' as const) : ('needsAction' as const),
    ...(isDone ? { completed: item.execution.completadaAtIso || new Date().toISOString() } : {}),
  };
};

/**
 * Pushes (creates or updates) the given activities directly into the signed-in user's
 * primary Gmail Google Tasks list ("Mis tareas") with due dates so they appear immediately
 * in Gmail's right-hand Tasks sidebar.
 * Caller MUST obtain explicit user confirmation before invoking this function.
 */
export const pushActivitiesToGoogleTasks = async (
  items: MaterializedActivityAssignment[],
  options?: {
    accessTokenOverride?: string | null;
    existingLinksByExecId?: Record<string, ActivityGoogleTaskLink | null>;
  }
): Promise<{
  taskListId: string;
  taskListTitle: string;
  createdCount: number;
  updatedCount: number;
  syncedMap: Record<string, { googleTaskId: string; googleTaskListId: string }>;
}> => {
  const token = await requireToken(options?.accessTokenOverride);
  const { defaultList, tasks: existingTasks } = await listPremexGoogleTasks(token);

  const existingByExecId = new Map<string, GoogleTaskItem>();
  const existingByTaskId = new Map<string, GoogleTaskItem>();
  existingTasks.forEach((t) => {
    existingByTaskId.set(t.id, t);
    const parsedExecId = extractExecutionIdFromTaskNotes(t.notes);
    if (parsedExecId) {
      // Prefer the task in the primary default list if duplicates exist
      const prev = existingByExecId.get(parsedExecId);
      if (!prev || t.taskListId === defaultList.id) {
        existingByExecId.set(parsedExecId, t);
      }
    }
  });

  let createdCount = 0;
  let updatedCount = 0;
  const syncedMap: Record<string, { googleTaskId: string; googleTaskListId: string }> = {};

  for (const item of items) {
    const payload = formatGoogleTaskPayload(item);
    const savedLink = options?.existingLinksByExecId?.[item.executionId];
    const existingTask =
      (savedLink?.taskId ? existingByTaskId.get(savedLink.taskId) : undefined) ||
      existingByExecId.get(item.executionId);

    if (existingTask && existingTask.taskListId) {
      const patchRes = await workspaceFetch(
        `${TASKS_API_BASE}/lists/${encodeURIComponent(
          existingTask.taskListId
        )}/tasks/${encodeURIComponent(existingTask.id)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
        'Google Tasks',
        token
      );
      if (!patchRes.ok) {
        throw await parseWorkspaceError(patchRes, 'Google Tasks');
      }
      const updated = (await patchRes.json()) as GoogleTaskItem;
      syncedMap[item.executionId] = {
        googleTaskId: updated.id,
        googleTaskListId: existingTask.taskListId,
      };
      updatedCount++;
    } else {
      const createRes = await workspaceFetch(
        `${TASKS_API_BASE}/lists/${encodeURIComponent(defaultList.id)}/tasks`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
        'Google Tasks',
        token
      );
      if (!createRes.ok) {
        throw await parseWorkspaceError(createRes, 'Google Tasks');
      }
      const created = (await createRes.json()) as GoogleTaskItem;
      syncedMap[item.executionId] = {
        googleTaskId: created.id,
        googleTaskListId: defaultList.id,
      };
      createdCount++;
    }
  }

  return {
    taskListId: defaultList.id,
    taskListTitle: defaultList.title || PREMEX_GOOGLE_TASKS_LIST_TITLE,
    createdCount,
    updatedCount,
    syncedMap,
  };
};

/**
 * Updates a single linked Google Task's status (completed / needsAction).
 * Caller MUST obtain explicit user confirmation before invoking this function.
 */
export const updateSingleGoogleTaskStatus = async (params: {
  taskListId: string;
  taskId: string;
  status: 'completed' | 'needsAction';
  accessTokenOverride?: string | null;
}): Promise<GoogleTaskItem> => {
  const token = await requireToken(params.accessTokenOverride);
  const body: Record<string, unknown> =
    params.status === 'completed'
      ? { status: 'completed', completed: new Date().toISOString() }
      : { status: 'needsAction', completed: null };

  const res = await workspaceFetch(
    `${TASKS_API_BASE}/lists/${encodeURIComponent(params.taskListId)}/tasks/${encodeURIComponent(
      params.taskId
    )}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    'Google Tasks',
    token
  );

  if (!res.ok) {
    throw await parseWorkspaceError(res, 'Google Tasks');
  }
  return (await res.json()) as GoogleTaskItem;
};

/**
 * Two-way App -> Google Tasks sync for a single activity (on Cumplir or Reabrir).
 * Finds existing task (via saved link or [PREMEX-ACT:id] search across Gmail Tasks)
 * and updates its status; if not yet in Gmail Tasks and createIfMissing is true,
 * creates it in the user's primary "Mis tareas" list with the target status.
 */
export const syncSingleActivityToGoogleTasks = async (params: {
  assignment: MaterializedActivityAssignment;
  status: 'completed' | 'needsAction';
  existingLink?: ActivityGoogleTaskLink | null;
  createIfMissing?: boolean;
  accessTokenOverride?: string | null;
}): Promise<{ taskId: string; taskListId: string } | null> => {
  const token = await requireToken(params.accessTokenOverride);

  // 1. Try updating via known link first
  if (params.existingLink?.taskId && params.existingLink?.taskListId) {
    try {
      const updated = await updateSingleGoogleTaskStatus({
        taskListId: params.existingLink.taskListId,
        taskId: params.existingLink.taskId,
        status: params.status,
        accessTokenOverride: token,
      });
      return { taskId: updated.id, taskListId: params.existingLink.taskListId };
    } catch (err) {
      if (err instanceof GoogleWorkspaceAuthError) throw err;
      // Fall through if the task was deleted in Gmail or moved
    }
  }

  // 2. Scan Gmail Tasks for matching [PREMEX-ACT:{executionId}]
  const { defaultList, tasks } = await listPremexGoogleTasks(token);
  const matched = tasks.find(
    (t) => extractExecutionIdFromTaskNotes(t.notes) === params.assignment.executionId
  );

  if (matched && matched.taskListId) {
    const updated = await updateSingleGoogleTaskStatus({
      taskListId: matched.taskListId,
      taskId: matched.id,
      status: params.status,
      accessTokenOverride: token,
    });
    return { taskId: updated.id, taskListId: matched.taskListId };
  }

  // 3. Optionally create the task directly in Gmail's "Mis tareas" with the target status
  if (!params.createIfMissing) return null;

  const basePayload = formatGoogleTaskPayload(params.assignment);
  const createPayload =
    params.status === 'completed'
      ? { ...basePayload, status: 'completed', completed: new Date().toISOString() }
      : { ...basePayload, status: 'needsAction' };

  const createRes = await workspaceFetch(
    `${TASKS_API_BASE}/lists/${encodeURIComponent(defaultList.id)}/tasks`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(createPayload),
    },
    'Google Tasks',
    token
  );
  if (!createRes.ok) {
    throw await parseWorkspaceError(createRes, 'Google Tasks');
  }
  const created = (await createRes.json()) as GoogleTaskItem;
  return { taskId: created.id, taskListId: defaultList.id };
};

/**
 * Creates or updates the independent monthly closure confirmation task in Google Tasks
 * (`[CIERRE] Confirmar cumplimiento total de actividades · {periodLabel}`).
 * When checked off in Gmail Tasks (or in the Panel), the app triggers the Gmail closure notification.
 * Caller MUST obtain explicit user confirmation before invoking this function.
 */
export const syncClosureConfirmationTaskToGoogleTasks = async (params: {
  closureExecutionId: string;
  periodKey: string;
  userName: string;
  userEmail: string;
  totalTasks: number;
  completedTasks: number;
  pendingTasks: number;
  dueDateYmd: string;
  recipientLabels: string[];
  status: 'needsAction' | 'completed';
  completedAtIso?: string;
  existingLink?: ActivityGoogleTaskLink | null;
  accessTokenOverride?: string | null;
}): Promise<{ taskId: string; taskListId: string; created: boolean }> => {
  const token = await requireToken(params.accessTokenOverride);
  const periodLabel = formatPeriodLabel(params.periodKey);
  const appUrl = getActivitiesAppUrl();
  const title = `[CIERRE] Confirmar cumplimiento total de actividades · ${periodLabel}`;
  const due = `${params.dueDateYmd}T00:00:00.000Z`;
  const recipientsSummary =
    params.recipientLabels.length > 0
      ? params.recipientLabels.join(', ')
      : 'Destinatarios configurados en el panel';

  const notes = [
    `Tarea independiente de cierre de periodo · Premex`,
    `Periodo: ${periodLabel}`,
    `Responsable: ${params.userName}${params.userEmail ? ` (${params.userEmail})` : ''}`,
    `Avance actual: ${params.completedTasks} de ${params.totalTasks} actividad(es) cumplida(s) (${params.pendingTasks} pendiente(s))`,
    `Al marcar esta tarea como completada en Google Tasks se enviará la notificación de cumplimiento total por Gmail a: ${recipientsSummary}`,
    appUrl ? `Panel Premex: ${appUrl}` : '',
    `[PREMEX-CLOSURE:${params.closureExecutionId}]`,
  ]
    .filter(Boolean)
    .join('\n');

  const payload: Record<string, unknown> =
    params.status === 'completed'
      ? {
          title,
          notes,
          due,
          status: 'completed',
          completed: params.completedAtIso || new Date().toISOString(),
        }
      : {
          title,
          notes,
          due,
          status: 'needsAction',
          completed: null,
        };

  // 1. Update via saved link if present
  if (params.existingLink?.taskId && params.existingLink?.taskListId) {
    try {
      const res = await workspaceFetch(
        `${TASKS_API_BASE}/lists/${encodeURIComponent(
          params.existingLink.taskListId
        )}/tasks/${encodeURIComponent(params.existingLink.taskId)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
        'Google Tasks',
        token
      );
      if (res.ok) {
        const updated = (await res.json()) as GoogleTaskItem;
        return {
          taskId: updated.id,
          taskListId: params.existingLink.taskListId,
          created: false,
        };
      }
      if (res.status === 401 || res.status === 403) {
        throw await parseWorkspaceError(res, 'Google Tasks');
      }
    } catch (err) {
      if (err instanceof GoogleWorkspaceAuthError) throw err;
    }
  }

  // 2. Scan existing Gmail Tasks for matching [PREMEX-CLOSURE:{closureExecutionId}]
  const { defaultList, tasks } = await listPremexGoogleTasks(token);
  const matched = tasks.find(
    (t) => extractClosureExecutionIdFromTaskNotes(t.notes) === params.closureExecutionId
  );

  if (matched && matched.taskListId) {
    const patchRes = await workspaceFetch(
      `${TASKS_API_BASE}/lists/${encodeURIComponent(
        matched.taskListId
      )}/tasks/${encodeURIComponent(matched.id)}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      'Google Tasks',
      token
    );
    if (!patchRes.ok) {
      throw await parseWorkspaceError(patchRes, 'Google Tasks');
    }
    const updated = (await patchRes.json()) as GoogleTaskItem;
    return {
      taskId: updated.id,
      taskListId: matched.taskListId,
      created: false,
    };
  }

  // 3. Create new independent closure task in default Gmail Tasks list
  const createPayload =
    params.status === 'completed'
      ? { title, notes, due, status: 'completed', completed: params.completedAtIso || new Date().toISOString() }
      : { title, notes, due, status: 'needsAction' };

  const createRes = await workspaceFetch(
    `${TASKS_API_BASE}/lists/${encodeURIComponent(defaultList.id)}/tasks`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(createPayload),
    },
    'Google Tasks',
    token
  );
  if (!createRes.ok) {
    throw await parseWorkspaceError(createRes, 'Google Tasks');
  }
  const created = (await createRes.json()) as GoogleTaskItem;
  return {
    taskId: created.id,
    taskListId: defaultList.id,
    created: true,
  };
};

/**
 * Batch-completes shared multi-user Google Tasks in the current user's account
 * when a co-responsible already marked them completed in the App or Google Tasks.
 * Caller MUST obtain explicit user confirmation before invoking this function.
 */
export const completeMultipleGoogleTasksForUser = async (params: {
  items: {
    taskListId: string;
    taskId: string;
    completedAtIso?: string;
    notes?: string;
  }[];
  accessTokenOverride?: string | null;
}): Promise<number> => {
  const token = await requireToken(params.accessTokenOverride);
  let updatedCount = 0;

  for (const entry of params.items) {
    const body: Record<string, unknown> = {
      status: 'completed',
      completed: entry.completedAtIso || new Date().toISOString(),
      ...(entry.notes ? { notes: entry.notes } : {}),
    };
    const res = await workspaceFetch(
      `${TASKS_API_BASE}/lists/${encodeURIComponent(
        entry.taskListId
      )}/tasks/${encodeURIComponent(entry.taskId)}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      'Google Tasks',
      token
    );
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw await parseWorkspaceError(res, 'Google Tasks');
      }
      continue;
    }
    updatedCount++;
  }

  return updatedCount;
};

/**
 * Builds the consolidated corporate Gmail notification sent when the independent
 * monthly Closure Confirmation task (`[CIERRE]`) is completed.
 */
export const buildPeriodClosureNotificationEmail = (params: {
  periodKey: string;
  confirmedByName: string;
  confirmedByEmail: string;
  completedAtIso: string;
  origin: 'panel' | 'google_tasks';
  assignments: MaterializedActivityAssignment[];
  comment?: string;
}): { subject: string; htmlBody: string } => {
  const periodLabel = formatPeriodLabel(params.periodKey);
  const appUrl = getActivitiesAppUrl();
  const totalCount = params.assignments.length;
  const completedCount = params.assignments.filter(
    (a) => a.execution.estado === 'realizada'
  ).length;
  const pendingCount = Math.max(0, totalCount - completedCount);

  const subject = `Cierre de actividades confirmado · ${params.confirmedByName} · ${periodLabel}`;

  const rowsHtml = params.assignments
    .map((item) => {
      const done = item.execution.estado === 'realizada';
      const statusBadge = done
        ? `<span style="color:#059669;font-weight:700;">CUMPLIDA</span>`
        : `<span style="color:#D97706;font-weight:700;">PENDIENTE</span>`;
      const doneMeta = done
        ? `<div style="font-size:11px;color:#64748B;">${escapeHtml(
            item.execution.completadaPorNombre || params.confirmedByName
          )} · ${escapeHtml(formatDateTimeEs(item.execution.completadaAtIso))}</div>`
        : '';
      return `
        <tr>
          <td style="padding:9px 11px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#0F172A;font-weight:600;">
            ${escapeHtml(item.activity.nombre)}
          </td>
          <td style="padding:9px 11px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#334155;">
            ${escapeHtml(item.society.codigo)}
          </td>
          <td style="padding:9px 11px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#475569;">
            ${escapeHtml(item.responsibleNamesLabel)}
          </td>
          <td style="padding:9px 11px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#475569;white-space:nowrap;">
            ${escapeHtml(formatShortDateEs(item.execution.fechaSugerida))}
          </td>
          <td style="padding:9px 11px;border-bottom:1px solid #E2E8F0;font-size:12px;white-space:nowrap;">
            ${statusBadge}
            ${doneMeta}
          </td>
        </tr>`;
    })
    .join('');

  const commentBlock = params.comment?.trim()
    ? `<p style="margin:0 0 16px 0;padding:12px 14px;background:#F8FAFC;border-left:3px solid #059669;font-size:13px;color:#334155;">
         <strong>Observación de cierre:</strong> ${escapeHtml(params.comment.trim())}
       </p>`
    : '';

  const htmlBody = `
    <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:740px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">
      <div style="background:#059669;padding:18px 24px;color:#FFFFFF;">
        <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#D1FAE5;font-weight:600;">
          Confirmación de Cierre Total · ${escapeHtml(periodLabel)}
        </div>
        <div style="font-size:18px;font-weight:700;margin-top:4px;">
          Cumplimiento de actividades confirmado
        </div>
        <div style="font-size:12px;color:#ECFDF5;margin-top:3px;">
          ${escapeHtml(params.confirmedByName)} (${escapeHtml(params.confirmedByEmail)}) · ${
            params.origin === 'google_tasks' ? 'Confirmado vía Google Tasks (Gmail)' : 'Confirmado vía Panel Premex'
          }
        </div>
      </div>

      <div style="padding:22px 24px;color:#1E293B;font-size:13px;line-height:1.6;">
        <p style="margin:0 0 14px 0;color:#334155;">
          Se ha completado la tarea independiente de cierre de actividades correspondiente a <strong>${escapeHtml(
            periodLabel
          )}</strong> el <strong>${escapeHtml(formatDateTimeEs(params.completedAtIso))}</strong>.
        </p>

        <div style="display:flex;gap:12px;margin:0 0 16px 0;padding:12px 14px;background:#F0FDF4;border:1px solid #BBF7D0;border-radius:8px;font-size:12px;color:#065F46;">
          <span><strong>Actividades cumplidas:</strong> ${completedCount} de ${totalCount}</span>
          ${
            pendingCount > 0
              ? `<span style="margin-left:16px;color:#B45309;"><strong>Pendientes:</strong> ${pendingCount}</span>`
              : `<span style="margin-left:16px;color:#047857;"><strong>100% completado</strong></span>`
          }
        </div>

        ${commentBlock}

        ${
          totalCount > 0
            ? `<table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;margin-bottom:18px;">
                 <thead>
                   <tr style="background:#F8FAFC;">
                     <th style="text-align:left;padding:9px 11px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Actividad</th>
                     <th style="text-align:left;padding:9px 11px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Sociedad</th>
                     <th style="text-align:left;padding:9px 11px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Responsables</th>
                     <th style="text-align:left;padding:9px 11px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Fecha sug.</th>
                     <th style="text-align:left;padding:9px 11px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Estado</th>
                   </tr>
                 </thead>
                 <tbody>${rowsHtml}</tbody>
               </table>`
            : ''
        }

        ${
          appUrl
            ? `<a href="${escapeHtml(
                appUrl
              )}" style="display:inline-block;background:#132B63;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:600;padding:10px 18px;border-radius:8px;">
                 Abrir Panel de Actividades
               </a>`
            : ''
        }

        <p style="margin:18px 0 0 0;font-size:11px;color:#94A3B8;">
          Notificación de cierre enviada desde Premex 360 vía Gmail.
        </p>
      </div>
    </div>
  `;

  return { subject, htmlBody };
};

/**
 * Builds the automatic Period Activation email sent to all active database emails
 * when a period opens (day 20 of that same month), detailing Mensual + applicable
 * Trimestral/Semestral/Anual activities and a 1-click Google Tasks sync link.
 */
export const buildPeriodActivationNotificationEmail = (params: {
  recipientName: string;
  periodKey: string;
  activationDateIso: string;
  items: MaterializedActivityAssignment[];
  senderName: string;
  customMessage?: string;
}): { subject: string; htmlBody: string } => {
  const periodLabel = formatPeriodLabel(params.periodKey);
  const duePeriodLabel = formatPeriodLabel(getNextMonthPeriodKey(params.periodKey));
  const autoTasksUrl = getActivitiesAppUrl({
    periodKey: params.periodKey,
    autoTasks: true,
  });

  const hasQuarterly = params.items.some((i) => i.activity.periodicidad === 'TRIMESTRAL');
  const subject =
    params.items.length > 0
      ? `Activación de actividades · ${periodLabel}${
          hasQuarterly ? ' (Mensual + Trimestral)' : ''
        } · Vencen en ${duePeriodLabel}`
      : `Activación de periodo · ${periodLabel} · Panel de Actividades Premex`;

  const rowsHtml = params.items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:13px;color:#0F172A;font-weight:600;">
          ${escapeHtml(item.activity.nombre)}
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#334155;">
          ${escapeHtml(
            item.isGroupedProcess && item.groupedSocieties?.length
              ? `Agrupado (${item.groupedSocieties.map((s) => s.codigo).join(', ')})`
              : item.society.codigo
          )}
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#0F766E;font-weight:700;">
          ${escapeHtml(item.activity.periodicidad)}
        </td>
        <td style="padding:10px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#334155;font-weight:600;white-space:nowrap;">
          ${escapeHtml(formatShortDateEs(item.execution.fechaSugerida))}
          <div style="font-size:11px;font-weight:400;color:#64748B;">
            ${escapeHtml(formatBusinessDayLabel(item.activity.diaSugerido))} · ${escapeHtml(
        item.businessDayInfo.country
      )}
          </div>
        </td>
      </tr>`
    )
    .join('');

  const customBlock = params.customMessage?.trim()
    ? `<p style="margin:0 0 16px 0;padding:12px 14px;background:#F8FAFC;border-left:3px solid #059669;font-size:13px;color:#334155;">
         ${escapeHtml(params.customMessage.trim())}
       </p>`
    : '';

  const htmlBody = `
    <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:700px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">
      <div style="background:#0F172A;padding:18px 24px;color:#FFFFFF;">
        <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#6EE7B7;font-weight:700;">
          Activación de Periodo (Día 20) · ${escapeHtml(periodLabel)}
        </div>
        <div style="font-size:18px;font-weight:700;margin-top:4px;">
          Actividades habilitadas para ${escapeHtml(periodLabel)}
        </div>
        <div style="font-size:12px;color:#CBD5E1;margin-top:3px;">
          Activado desde el ${escapeHtml(formatShortDateEs(params.activationDateIso))} · Cumplimiento en días hábiles de ${escapeHtml(
            duePeriodLabel
          )}
        </div>
      </div>

      <div style="padding:22px 24px;color:#1E293B;font-size:13px;line-height:1.6;">
        <p style="margin:0 0 12px 0;">
          Hola <strong>${escapeHtml(params.recipientName)}</strong>,
        </p>
        <p style="margin:0 0 14px 0;color:#475569;">
          Se ha activado el periodo de cierre <strong>${escapeHtml(
            periodLabel
          )}</strong>. ${
            params.items.length > 0
              ? `Tienes <strong>${params.items.length} actividad(es)</strong> programadas para cumplirse en los días hábiles de <strong>${escapeHtml(
                  duePeriodLabel
                )}</strong>:`
              : `No tienes actividades asignadas directamente en <strong>${escapeHtml(
                  periodLabel
                )}</strong>, pero puedes consultar el calendario en el panel.`
          }
        </p>

        ${customBlock}

        ${
          params.items.length > 0
            ? `<table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;margin-bottom:18px;">
                 <thead>
                   <tr style="background:#F8FAFC;">
                     <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Actividad</th>
                     <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Sociedad</th>
                     <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Frecuencia</th>
                     <th style="text-align:left;padding:9px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Vence (${escapeHtml(
                       duePeriodLabel
                     )})</th>
                   </tr>
                 </thead>
                 <tbody>${rowsHtml}</tbody>
               </table>`
            : ''
        }

        ${
          autoTasksUrl
            ? `<div style="margin:6px 0 4px 0;">
                 <a href="${escapeHtml(
                   autoTasksUrl
                 )}" style="display:inline-block;background:#059669;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:700;padding:11px 20px;border-radius:8px;">
                   Cargar mis tareas de ${escapeHtml(periodLabel)} en Google Tasks
                 </a>
               </div>
               <p style="margin:8px 0 0 0;font-size:11px;color:#64748B;line-height:1.5;">
                 Al hacer clic, confirmarás en 1 paso la carga directa de ${escapeHtml(
                   periodLabel
                 )} a tu lista &ldquo;Mis tareas&rdquo; en Gmail sin navegar por la app; luego puedes cerrar esa pestaña y gestionar tu cierre desde Gmail.
               </p>`
            : ''
        }

        <p style="margin:18px 0 0 0;font-size:11px;color:#94A3B8;">
          Premex 360 · Activado por ${escapeHtml(params.senderName)}
        </p>
      </div>
    </div>
  `;

  return { subject, htmlBody };
};

/**
 * Builds a focused reminder email specifically asking a responsible who hasn't loaded
 * their period tasks into Google Tasks yet to click the 1-step authorization link.
 */
export const buildTasksAdoptionReminderEmail = (params: {
  recipientName: string;
  periodKey: string;
  missingItems: MaterializedActivityAssignment[];
  totalAssignedCount: number;
  syncedCount: number;
  senderName: string;
  customMessage?: string;
}): { subject: string; htmlBody: string } => {
  const periodLabel = formatPeriodLabel(params.periodKey);
  const duePeriodLabel = formatPeriodLabel(getNextMonthPeriodKey(params.periodKey));
  const autoTasksUrl = getActivitiesAppUrl({
    periodKey: params.periodKey,
    autoTasks: true,
  });
  const pendingLoadCount = params.missingItems.length;

  const subject = `Recordatorio: autoriza tus tareas de ${periodLabel} en Google Tasks`;

  const rowsHtml = params.missingItems
    .slice(0, 20)
    .map(
      (item) => `
      <tr>
        <td style="padding:9px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#0F172A;font-weight:600;">
          ${escapeHtml(item.activity.nombre)}
        </td>
        <td style="padding:9px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#334155;">
          ${escapeHtml(
            item.isGroupedProcess && item.groupedSocieties?.length
              ? `Agrupado (${item.groupedSocieties.map((s) => s.codigo).join(', ')})`
              : item.society.codigo
          )}
        </td>
        <td style="padding:9px 12px;border-bottom:1px solid #E2E8F0;font-size:12px;color:#334155;font-weight:600;white-space:nowrap;">
          ${escapeHtml(formatShortDateEs(item.execution.fechaSugerida))}
        </td>
      </tr>`
    )
    .join('');

  const extraCount = Math.max(0, params.missingItems.length - 20);

  const customBlock = params.customMessage?.trim()
    ? `<p style="margin:0 0 16px 0;padding:12px 14px;background:#F8FAFC;border-left:3px solid #D97706;font-size:13px;color:#334155;">
         ${escapeHtml(params.customMessage.trim())}
       </p>`
    : '';

  const htmlBody = `
    <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:680px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">
      <div style="background:#141820;padding:18px 24px;color:#FFFFFF;">
        <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#FCD34D;font-weight:700;">
          Pendiente de Carga · Google Tasks · ${escapeHtml(periodLabel)}
        </div>
        <div style="font-size:18px;font-weight:700;margin-top:4px;">
          Autoriza la carga de tus tareas en Gmail
        </div>
      </div>

      <div style="padding:22px 24px;color:#1E293B;font-size:13px;line-height:1.6;">
        <p style="margin:0 0 12px 0;">
          Hola <strong>${escapeHtml(params.recipientName)}</strong>,
        </p>
        <p style="margin:0 0 14px 0;color:#475569;">
          Identificamos que aún tienes <strong>${pendingLoadCount} de ${
            params.totalAssignedCount
          } actividad(es)</strong> de <strong>${escapeHtml(
            periodLabel
          )}</strong> (vencimiento en días hábiles de <strong>${escapeHtml(
            duePeriodLabel
          )}</strong>) sin cargar en tu lista de Google Tasks.
          ${
            params.syncedCount > 0
              ? `Actualmente llevas ${params.syncedCount} cargada(s).`
              : ''
          }
        </p>

        ${customBlock}

        ${
          autoTasksUrl
            ? `<div style="margin:14px 0 8px 0;">
                 <a href="${escapeHtml(
                   autoTasksUrl
                 )}" style="display:inline-block;background:#059669;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:700;padding:12px 22px;border-radius:8px;">
                   Autorizar y cargar mis tareas en Google Tasks
                 </a>
               </div>
               <p style="margin:6px 0 18px 0;font-size:11px;color:#64748B;line-height:1.5;">
                 Este enlace abre una pestaña directa para confirmar en 1 clic el envío a tu lista &ldquo;Mis tareas&rdquo; de Gmail sin navegar por la aplicación.
               </p>`
            : ''
        }

        ${
          params.missingItems.length > 0
            ? `<table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;margin-bottom:14px;">
                 <thead>
                   <tr style="background:#F8FAFC;">
                     <th style="text-align:left;padding:8px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Actividad</th>
                     <th style="text-align:left;padding:8px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Sociedad</th>
                     <th style="text-align:left;padding:8px 12px;font-size:11px;text-transform:uppercase;color:#64748B;border-bottom:1px solid #E2E8F0;">Fecha sug.</th>
                   </tr>
                 </thead>
                 <tbody>${rowsHtml}</tbody>
               </table>
               ${
                 extraCount > 0
                   ? `<p style="margin:0 0 12px 0;font-size:11px;color:#64748B;">Y ${extraCount} actividad(es) adicional(es) se cargarán automáticamente al autorizar.</p>`
                   : ''
               }`
            : ''
        }

        <p style="margin:18px 0 0 0;font-size:11px;color:#94A3B8;">
          Premex 360 · Recordatorio enviado por ${escapeHtml(params.senderName)}
        </p>
      </div>
    </div>
  `;

  return { subject, htmlBody };
};
