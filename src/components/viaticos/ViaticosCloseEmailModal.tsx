import React, { useState, useEffect } from 'react';
import {
  X,
  FileSpreadsheet,
  FileText,
  Download,
  Send,
  Check,
  Copy,
  Lock,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Unlock,
  Printer,
  Paperclip,
  RefreshCw,
  Users,
  Settings2,
} from 'lucide-react';
import {
  EffectivePermissions,
  ViaticoEmailGroup,
  ViaticoLiquidation,
} from '../../types';
import {
  StoredReceiptMedia,
  getReceiptMediaBatch,
} from '../../services/viaticosMediaStore';
import { formatViaticoAmount } from '../../utils/viaticos';
import {
  applyGreetingToViaticosEmailBody,
  buildViaticosEmailDraft,
  exportViaticosExcel,
  exportViaticosReceiptsPdf,
  generateViaticosExcelBytes,
  generateViaticosPlanillaPdfBytes,
  generateViaticosReceiptsPdfBytes,
} from '../../utils/viaticosExport';
import { getAccessToken } from '../../services/auth';
import {
  GmailAttachment,
  GoogleWorkspaceAuthError,
  buildCorporatePlainTextHtmlEmail,
  parseEmailAddressList,
  sendGmailHtmlMessage,
} from '../../services/googleWorkspaceActivities';

const mergeUniqueEmails = (existingRaw: string, incomingRawList: string[]): string => {
  const existing = parseEmailAddressList(existingRaw);
  const seen = new Set(existing.map((e) => e.toLowerCase()));
  const next = [...existing];
  incomingRawList.forEach((rawChunk) => {
    parseEmailAddressList(rawChunk).forEach((clean) => {
      if (!seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        next.push(clean);
      }
    });
  });
  return next.join(', ');
};

const inferDisplayNameFromEmail = (email: string): string => {
  const local = String(email || '').split('@')[0] || '';
  return local
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
};

const getGroupUniqueEmails = (group: ViaticoEmailGroup): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  group.miembros.forEach((m) => {
    parseEmailAddressList(m.email).forEach((em) => {
      const key = em.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(em);
      }
    });
  });
  return out;
};

const resolvePrimaryRecipientGreetingName = (
  recipientRaw: string,
  emailGroups: ViaticoEmailGroup[],
  pickedLabel?: string | null
): string | undefined => {
  const current = parseEmailAddressList(recipientRaw).map((e) => e.toLowerCase());
  if (current.length === 0) return undefined;
  const currentSet = new Set(current);

  const activeGroups = emailGroups.filter((g) => g.activo !== false);

  // 1. Exact match against a full group (e.g. "Equipo de Ventas" with 5 emails)
  for (const grp of activeGroups) {
    const grpEmails = getGroupUniqueEmails(grp).map((e) => e.toLowerCase());
    if (
      grpEmails.length > 0 &&
      grpEmails.length === currentSet.size &&
      grpEmails.every((e) => currentSet.has(e))
    ) {
      return grp.nombre;
    }
  }

  // 2. Exact match against a named member / multi-email line (e.g. "Emilio Gonzalez" or "Equipo Contable")
  for (const grp of activeGroups) {
    for (const mem of grp.miembros) {
      const memEmails = parseEmailAddressList(mem.email).map((e) => e.toLowerCase());
      if (
        memEmails.length > 0 &&
        memEmails.length === currentSet.size &&
        memEmails.every((e) => currentSet.has(e))
      ) {
        return mem.nombre.trim() || inferDisplayNameFromEmail(memEmails[0]);
      }
    }
  }

  // 3. Explicit selection label when multiple items were combined
  if (pickedLabel && pickedLabel.trim()) {
    return pickedLabel.trim();
  }

  // 4. Match the primary (first) email address against directory members
  const firstEmail = current[0];
  for (const grp of activeGroups) {
    for (const mem of grp.miembros) {
      const memEmails = parseEmailAddressList(mem.email).map((e) => e.toLowerCase());
      if (memEmails.length === 1 && memEmails[0] === firstEmail && mem.nombre.trim()) {
        return mem.nombre.trim();
      }
    }
  }

  // 5. Fallback for a single manually typed email
  if (current.length === 1) {
    return inferDisplayNameFromEmail(firstEmail) || undefined;
  }

  return undefined;
};

interface ViaticosCloseEmailModalProps {
  isOpen: boolean;
  onClose: () => void;
  liquidation: ViaticoLiquidation | null;
  costCenter?: string;
  mediaMap: Record<string, StoredReceiptMedia>;
  permissions: EffectivePermissions;
  emailGroups?: ViaticoEmailGroup[];
  canManageEmailGroups?: boolean;
  onOpenEmailDirectory?: () => void;
  accessToken?: string | null;
  onReconnectWorkspace?: () => Promise<string | null>;
  onInvalidateWorkspaceToken?: () => void;
  onConfirmCloseLiquidation: () => Promise<void>;
  onMarkAsSent: (sentToEmail: string) => Promise<void>;
  onReopenLiquidation?: () => Promise<void>;
  onPreviewPlanillaPdf?: () => void;
}

export const ViaticosCloseEmailModal: React.FC<ViaticosCloseEmailModalProps> = ({
  isOpen,
  onClose,
  liquidation,
  costCenter,
  mediaMap,
  permissions,
  emailGroups = [],
  canManageEmailGroups = false,
  onOpenEmailDirectory,
  accessToken,
  onReconnectWorkspace,
  onInvalidateWorkspaceToken,
  onConfirmCloseLiquidation,
  onMarkAsSent,
  onReopenLiquidation,
  onPreviewPlanillaPdf,
}) => {
  const [recipientEmail, setRecipientEmail] = useState('');
  const [pickedParaLabel, setPickedParaLabel] = useState<string | null>(null);
  const [ccEmail, setCcEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [attachExcel, setAttachExcel] = useState(true);
  const [attachReceiptsPdf, setAttachReceiptsPdf] = useState(true);
  const [attachPlanillaPdf, setAttachPlanillaPdf] = useState(false);
  const [autoCloseOnDownload, setAutoCloseOnDownload] = useState(false);

  const [hydratedMedia, setHydratedMedia] = useState<Record<string, StoredReceiptMedia>>({});
  const [isSendingGmail, setIsSendingGmail] = useState(false);
  const [sendStepLabel, setSendStepLabel] = useState('');
  const [isAuthorizingGoogle, setIsAuthorizingGoogle] = useState(false);
  const [needsGoogleAuth, setNeedsGoogleAuth] = useState(false);

  const [isGeneratingBundle, setIsGeneratingBundle] = useState(false);
  const [isGeneratingExcel, setIsGeneratingExcel] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [isClosing, setIsClosing] = useState(false);

  const [excelResult, setExcelResult] = useState<string | null>(null);
  const [pdfResult, setPdfResult] = useState<{
    filename: string;
    embeddedCount: number;
    totalItems: number;
  } | null>(null);
  const [sentSummary, setSentSummary] = useState<{
    to: string[];
    cc: string[];
    attachments: string[];
  } | null>(null);
  const [copiedBody, setCopiedBody] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !liquidation) return;

    const activeGroups = emailGroups.filter((g) => g.activo !== false);
    const defaultDirigidoEmails = activeGroups
      .filter((g) => g.tipo === 'dirigido' && g.porDefecto)
      .flatMap((g) => getGroupUniqueEmails(g));
    const defaultCopyEmails = activeGroups
      .filter((g) => g.tipo === 'copia' && g.porDefecto)
      .flatMap((g) => getGroupUniqueEmails(g));

    const initialTo = liquidation.sentToEmail
      ? liquidation.sentToEmail
      : mergeUniqueEmails('', defaultDirigidoEmails);
    const initialGreetingName = resolvePrimaryRecipientGreetingName(
      initialTo,
      emailGroups
    );
    const draft = buildViaticosEmailDraft(liquidation, costCenter, initialGreetingName);

    setSubject(draft.subject);
    setBody(draft.body);
    setPickedParaLabel(null);
    setRecipientEmail(initialTo);
    setCcEmail(
      mergeUniqueEmails('', [...defaultCopyEmails, liquidation.consultorEmail || ''])
    );

    setAttachExcel(true);
    setAttachReceiptsPdf(true);
    setAttachPlanillaPdf(false);
    setExcelResult(null);
    setPdfResult(null);
    setSentSummary(null);
    setErrorMsg(null);
    setSuccessMsg(null);
    setNeedsGoogleAuth(false);
    setSendStepLabel('');
    setCopiedBody(false);

    // Preload any IndexedDB receipt media for this liquidation so PDF compilation includes every support
    const ids = liquidation.items.map((it) => it.attachmentId || '').filter(Boolean);
    if (ids.length > 0) {
      getReceiptMediaBatch(ids)
        .then((loaded) => setHydratedMedia(loaded))
        .catch(() => setHydratedMedia({}));
    } else {
      setHydratedMedia({});
    }
  }, [isOpen, liquidation, costCenter, emailGroups]);

  // Dynamically adapt the email body greeting ("Estimado Emilio Gonzalez,") whenever the primary recipient changes
  useEffect(() => {
    if (!isOpen) return;
    const greetingTarget = resolvePrimaryRecipientGreetingName(
      recipientEmail,
      emailGroups,
      pickedParaLabel
    );
    setBody((prev) => applyGreetingToViaticosEmailBody(prev, greetingTarget));
  }, [isOpen, recipientEmail, emailGroups, pickedParaLabel]);

  if (!isOpen || !liquidation) return null;

  const combinedMediaMap: Record<string, StoredReceiptMedia> = {
    ...mediaMap,
    ...hydratedMedia,
  };

  const attachedFilesCount = liquidation.items.filter((item) =>
    Boolean(item.attachmentId && combinedMediaMap[item.attachmentId])
  ).length;
  const isDraft = liquidation.estado === 'borrador';

  const activeDirigidoGroups = emailGroups.filter(
    (g) => g.activo !== false && g.tipo === 'dirigido'
  );
  const activeCopiaGroups = emailGroups.filter(
    (g) => g.activo !== false && g.tipo === 'copia'
  );
  const defaultCopiaGroups = activeCopiaGroups.filter((g) => g.porDefecto);
  const totalDirigidoMembers = activeDirigidoGroups.reduce(
    (sum, g) => sum + getGroupUniqueEmails(g).length,
    0
  );
  const resolvedGreetingName = resolvePrimaryRecipientGreetingName(
    recipientEmail,
    emailGroups,
    pickedParaLabel
  );

  const handleSelectPickerValue = (
    rawVal: string,
    groupsSource: ViaticoEmailGroup[],
    currentText: string,
    setter: (next: string) => void,
    isPrimaryParaPicker = false
  ) => {
    if (!rawVal) return;
    if (rawVal.startsWith('group:')) {
      const groupId = rawVal.slice('group:'.length);
      const grp = groupsSource.find((g) => g.id === groupId);
      if (grp) {
        const allGroupEmails = getGroupUniqueEmails(grp);
        const wasEmpty = parseEmailAddressList(currentText).length === 0;
        if (isPrimaryParaPicker && wasEmpty) {
          setPickedParaLabel(grp.nombre);
        }
        setter(mergeUniqueEmails(currentText, allGroupEmails));
      }
      return;
    }
    if (rawVal.startsWith('member:')) {
      const rest = rawVal.slice('member:'.length);
      const sepIdx = rest.indexOf(':');
      if (sepIdx <= 0) return;
      const groupId = rest.slice(0, sepIdx);
      const memberId = rest.slice(sepIdx + 1);
      const grp = groupsSource.find((g) => g.id === groupId);
      const mem = grp?.miembros.find((m) => m.id === memberId);
      if (mem) {
        const memEmails = parseEmailAddressList(mem.email);
        const wasEmpty = parseEmailAddressList(currentText).length === 0;
        if (isPrimaryParaPicker && wasEmpty) {
          setPickedParaLabel(
            mem.nombre.trim() || inferDisplayNameFromEmail(memEmails[0] || '')
          );
        }
        setter(mergeUniqueEmails(currentText, memEmails));
      }
    }
  };

  const ensureReceiptMediaLoaded = async (): Promise<Record<string, StoredReceiptMedia>> => {
    const ids = liquidation.items.map((it) => it.attachmentId || '').filter(Boolean);
    if (ids.length === 0) return combinedMediaMap;
    try {
      const loaded = await getReceiptMediaBatch(ids);
      const merged = { ...combinedMediaMap, ...loaded };
      setHydratedMedia((prev) => ({ ...prev, ...loaded }));
      return merged;
    } catch {
      return combinedMediaMap;
    }
  };

  const resolveGoogleToken = async (): Promise<string | null> => {
    const direct = (accessToken || '').trim() || (await getAccessToken()) || '';
    if (direct) return direct;
    if (onReconnectWorkspace) {
      setSendStepLabel('Autorizando conexión con Gmail...');
      const renewed = await onReconnectWorkspace();
      if (renewed && renewed.trim()) return renewed.trim();
    }
    return null;
  };

  const handleAuthorizeGoogle = async () => {
    if (!onReconnectWorkspace) return;
    setIsAuthorizingGoogle(true);
    setErrorMsg(null);
    try {
      const renewed = await onReconnectWorkspace();
      if (renewed) {
        setNeedsGoogleAuth(false);
        setSuccessMsg('Sesión de Google conectada. Ya puedes presionar "Enviar por Gmail".');
      } else {
        setErrorMsg('No se completó la autorización de Google. Intenta nuevamente.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudo autorizar la cuenta de Google.');
    } finally {
      setIsAuthorizingGoogle(false);
    }
  };

  const handleSendDirectGmail = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setNeedsGoogleAuth(false);

    const toList = parseEmailAddressList(recipientEmail);
    const ccList = parseEmailAddressList(ccEmail);

    if (toList.length === 0) {
      setErrorMsg('Ingresa al menos un correo destinatario válido en el campo "Para".');
      return;
    }
    if (!subject.trim()) {
      setErrorMsg('El asunto del correo no puede estar vacío.');
      return;
    }
    if (!attachExcel && !attachReceiptsPdf && !attachPlanillaPdf) {
      setErrorMsg('Selecciona al menos el archivo Excel y/o PDF para adjuntar en la liquidación.');
      return;
    }

    setIsSendingGmail(true);
    try {
      const token = await resolveGoogleToken();
      if (!token) {
        setNeedsGoogleAuth(true);
        setErrorMsg(
          'Tu cuenta de Google requiere autorización para enviar correos por Gmail. Presiona "Autorizar Google" para continuar.'
        );
        return;
      }

      const attachments: GmailAttachment[] = [];

      if (attachExcel) {
        setSendStepLabel('Generando archivo Excel oficial (.xlsx)...');
        const excelPkg = await generateViaticosExcelBytes(liquidation, costCenter);
        attachments.push({
          filename: excelPkg.filename,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          bytes: excelPkg.bytes,
        });
        setExcelResult(excelPkg.filename);
      }

      if (attachReceiptsPdf) {
        setSendStepLabel('Compilando PDF con resumen y comprobantes...');
        const freshMedia = await ensureReceiptMediaLoaded();
        const pdfPkg = await generateViaticosReceiptsPdfBytes(liquidation, freshMedia);
        attachments.push({
          filename: pdfPkg.filename,
          mimeType: 'application/pdf',
          bytes: pdfPkg.bytes,
        });
        setPdfResult({
          filename: pdfPkg.filename,
          embeddedCount: pdfPkg.embeddedCount,
          totalItems: pdfPkg.totalItems,
        });
      }

      if (attachPlanillaPdf) {
        setSendStepLabel('Generando Planilla Imprimible PDF...');
        const planillaPkg = await generateViaticosPlanillaPdfBytes(liquidation, costCenter);
        attachments.push({
          filename: planillaPkg.filename,
          mimeType: 'application/pdf',
          bytes: planillaPkg.bytes,
        });
      }

      setSendStepLabel('Enviando correo con adjuntos por Gmail...');
      const htmlBody = buildCorporatePlainTextHtmlEmail({
        moduleLabel: 'Liquidación de Viáticos',
        title: liquidation.lineaLiquidacion || 'Liquidación de Viáticos',
        subtitle: `Semana #${liquidation.semana || '-'} · ${liquidation.consultorNombre} · ${liquidation.empresa} · Total ${formatViaticoAmount(
          liquidation.totalLiquidacion,
          liquidation.monedaBase,
          true
        )}`,
        bodyText: body,
        attachmentNames: attachments.map((a) => a.filename),
        accentHex: '#0F766E',
      });

      await sendGmailHtmlMessage({
        to: toList,
        cc: ccList,
        subject: subject.trim(),
        htmlBody,
        attachments,
        accessTokenOverride: token,
      });

      if (permissions.canOperate) {
        setSendStepLabel('Actualizando estado de la liquidación...');
        await onMarkAsSent(toList.join(', '));
      }

      setSentSummary({
        to: toList,
        cc: ccList,
        attachments: attachments.map((a) => a.filename),
      });
      setSuccessMsg(
        `Correo enviado automáticamente por Gmail a ${toList.join(', ')} con ${attachments.length} archivo(s) adjunto(s) (${attachments
          .map((a) => a.filename)
          .join(' + ')}).`
      );
    } catch (err: any) {
      if (err instanceof GoogleWorkspaceAuthError) {
        onInvalidateWorkspaceToken?.();
        setNeedsGoogleAuth(true);
      }
      setErrorMsg(
        err?.message ||
          'No se pudo enviar el correo por Gmail. Verifica tu conexión o vuelve a autorizar Google.'
      );
    } finally {
      setIsSendingGmail(false);
      setSendStepLabel('');
    }
  };

  const handleCloseOnly = async () => {
    if (!permissions.canOperate) return;
    setIsClosing(true);
    setErrorMsg(null);
    try {
      await onConfirmCloseLiquidation();
      setSuccessMsg('Liquidación cerrada correctamente y protegida contra modificaciones.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudo cerrar la liquidación.');
    } finally {
      setIsClosing(false);
    }
  };

  const handleDownloadExcelOnly = async () => {
    setIsGeneratingExcel(true);
    setErrorMsg(null);
    try {
      const filename = await exportViaticosExcel(liquidation, costCenter);
      setExcelResult(filename);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error generando el archivo Excel.');
    } finally {
      setIsGeneratingExcel(false);
    }
  };

  const handleDownloadPdfOnly = async () => {
    setIsGeneratingPdf(true);
    setErrorMsg(null);
    try {
      const freshMedia = await ensureReceiptMediaLoaded();
      const res = await exportViaticosReceiptsPdf(liquidation, freshMedia);
      setPdfResult(res);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error compilando el PDF de comprobantes.');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handleDownloadFullPackage = async () => {
    setIsGeneratingBundle(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      if (isDraft && autoCloseOnDownload && permissions.canOperate) {
        await onConfirmCloseLiquidation();
      }
      const freshMedia = await ensureReceiptMediaLoaded();
      const xlsxName = await exportViaticosExcel(liquidation, costCenter);
      setExcelResult(xlsxName);
      const pdfRes = await exportViaticosReceiptsPdf(liquidation, freshMedia);
      setPdfResult(pdfRes);
      setSuccessMsg('Se descargaron los archivos locales (Excel oficial + PDF con comprobantes).');
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudo generar el paquete completo de descarga.');
    } finally {
      setIsGeneratingBundle(false);
    }
  };

  const handleCopyEmailBody = async () => {
    try {
      await navigator.clipboard.writeText(`${subject}\n\n${body}`);
      setCopiedBody(true);
      setTimeout(() => setCopiedBody(false), 2200);
    } catch {
      setErrorMsg('No se pudo copiar al portapapeles.');
    }
  };

  const selectedAttachmentsCount =
    (attachExcel ? 1 : 0) + (attachReceiptsPdf ? 1 : 0) + (attachPlanillaPdf ? 1 : 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-t-3xl sm:rounded-2xl border border-stone-200 shadow-2xl max-w-2xl w-full overflow-hidden flex flex-col max-h-[94dvh] sm:max-h-[92vh] pb-safe"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 bg-[#141820] text-white flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-teal-300 truncate">
              Envío Automático por Gmail · Semana #{liquidation.semana || '-'} · {liquidation.monedaBase}
            </div>
            <h3 className="text-sm sm:text-base font-bold truncate mt-0.5">
              {liquidation.lineaLiquidacion || 'Liquidación de Viáticos'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar ventana"
            className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 rounded-xl cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 sm:space-y-5 flex-1">
          {/* Summary KPIs Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-4 border-b border-stone-200">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Consultor
              </div>
              <div className="text-xs font-bold text-zinc-900 truncate mt-0.5">
                {liquidation.consultorNombre}
              </div>
              <div className="text-[11px] text-zinc-500 truncate">{liquidation.empresa}</div>
            </div>

            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Facturas / Soportes
              </div>
              <div className="text-xs font-bold text-zinc-900 mt-0.5 tabular-nums">
                {liquidation.items.length} registros
              </div>
              <div className="text-[11px] text-zinc-500 tabular-nums">
                {attachedFilesCount} foto/PDF adjunto(s)
              </div>
            </div>

            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Impuestos Estimados
              </div>
              <div className="text-xs font-bold text-zinc-900 mt-0.5 tabular-nums font-mono">
                {formatViaticoAmount(liquidation.totalImpuestos, liquidation.monedaBase, true)}
              </div>
              <div className="text-[11px] text-zinc-500 tabular-nums">
                Con imp.: {formatViaticoAmount(liquidation.totalConImpuestos)}
              </div>
            </div>

            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Total Liquidación
              </div>
              <div className="text-sm font-extrabold text-teal-900 mt-0.5 tabular-nums font-mono">
                {formatViaticoAmount(liquidation.totalLiquidacion, liquidation.monedaBase, true)}
              </div>
              <div className="text-[11px] font-semibold text-emerald-700">
                {liquidation.estado === 'enviada'
                  ? 'Enviada'
                  : liquidation.estado === 'cerrada'
                  ? 'Cerrada'
                  : 'Borrador abierto'}
              </div>
            </div>
          </div>

          {/* Alerts */}
          {errorMsg && (
            <div className="px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{errorMsg}</span>
              </div>
              {needsGoogleAuth && onReconnectWorkspace && (
                <button
                  type="button"
                  onClick={handleAuthorizeGoogle}
                  disabled={isAuthorizingGoogle}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-xl shrink-0 cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isAuthorizingGoogle ? 'animate-spin' : ''}`} />
                  <span>{isAuthorizingGoogle ? 'Autorizando...' : 'Autorizar Google'}</span>
                </button>
              )}
            </div>
          )}

          {successMsg && (
            <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs space-y-1.5">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                <span className="font-medium leading-relaxed">{successMsg}</span>
              </div>
              {sentSummary && (
                <div className="pl-6 text-[11px] text-emerald-800/90 space-y-0.5">
                  <div>
                    <strong>Para:</strong> {sentSummary.to.join(', ')}
                    {sentSummary.cc.length > 0 ? ` · CC: ${sentSummary.cc.join(', ')}` : ''}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <Paperclip className="w-3 h-3 shrink-0" />
                    <span className="font-mono">{sentSummary.attachments.join(' · ')}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Direct Gmail Dispatch Section */}
          <div className="rounded-xl border border-teal-200 bg-teal-50/40 p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-teal-900 flex items-center gap-1.5">
                <Send className="w-3.5 h-3.5 text-teal-700" />
                <span>1. Envío Directo por Gmail con Adjuntos</span>
              </h4>
              {!isDraft && permissions.canOperate && onReopenLiquidation && (
                <button
                  type="button"
                  onClick={onReopenLiquidation}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Abrir para editar</span>
                </button>
              )}
            </div>

            {/* Recipients with Authorizers & CC Groups Dropdowns + Manual Entry */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-teal-900">
                  <Users className="w-3.5 h-3.5 text-teal-700" />
                  <span>Selección desde Listas de Correos o ingreso manual</span>
                </div>
                {canManageEmailGroups && onOpenEmailDirectory && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenEmailDirectory();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-teal-700 bg-white hover:bg-teal-50 border border-teal-200 rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                    <span>Gestionar listas de correos</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Para (Autorizadores) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs sm:text-[11px] font-semibold text-zinc-700">
                      Para · Autorizadores (o manual)
                    </label>
                    {recipientEmail.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          setPickedParaLabel(null);
                          setRecipientEmail('');
                        }}
                        className="text-[11px] font-semibold text-zinc-500 hover:text-rose-600 cursor-pointer"
                      >
                        Limpiar
                      </button>
                    )}
                  </div>

                  <select
                    value=""
                    aria-label="Seleccionar autorizador o grupo para Para"
                    onChange={(e) =>
                      handleSelectPickerValue(
                        e.target.value,
                        activeDirigidoGroups,
                        recipientEmail,
                        setRecipientEmail,
                        true
                      )
                    }
                    className="w-full min-h-[40px] px-2.5 py-1.5 text-xs font-semibold text-teal-900 bg-white rounded-xl border border-teal-300 focus:outline-hidden focus:ring-2 focus:ring-teal-600/25 cursor-pointer"
                  >
                    <option value="">
                      + Seleccionar autorizador o grupo (Para)...
                    </option>
                    {activeDirigidoGroups.some((g) => getGroupUniqueEmails(g).length > 0) && (
                      <optgroup label="Grupos de Autorizadores (agrega todos)">
                        {activeDirigidoGroups
                          .filter((g) => getGroupUniqueEmails(g).length > 0)
                          .map((g) => {
                            const count = getGroupUniqueEmails(g).length;
                            return (
                              <option key={g.id} value={`group:${g.id}`}>
                                {g.nombre} ({count} {count === 1 ? 'correo' : 'correos'})
                              </option>
                            );
                          })}
                      </optgroup>
                    )}
                    {activeDirigidoGroups.some((g) => g.miembros.length > 0) && (
                      <optgroup label="Autorizadores o Líneas Individuales">
                        {activeDirigidoGroups.flatMap((g) =>
                          g.miembros.map((m) => {
                            const memEmails = parseEmailAddressList(m.email);
                            return (
                              <option key={`${g.id}-${m.id}`} value={`member:${g.id}:${m.id}`}>
                                {memEmails.length > 1
                                  ? `${m.nombre || 'Línea'} (${memEmails.length} correos) · ${g.nombre}`
                                  : `${m.nombre ? `${m.nombre} · ` : ''}${memEmails[0] || m.email} (${g.nombre})`}
                              </option>
                            );
                          })
                        )}
                      </optgroup>
                    )}
                  </select>

                  <input
                    type="text"
                    inputMode="email"
                    value={recipientEmail}
                    onChange={(e) => {
                      setPickedParaLabel(null);
                      setRecipientEmail(e.target.value);
                    }}
                    placeholder="Selecciona arriba o escribe correos con coma"
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs bg-white rounded-xl border border-stone-300 focus:outline-hidden focus:ring-2 focus:ring-teal-600/25 focus:border-teal-700"
                  />

                  {resolvedGreetingName ? (
                    <p className="text-[11px] text-teal-900 leading-snug">
                      Saludo automático:{' '}
                      <strong>&quot;Estimado {resolvedGreetingName},&quot;</strong>
                    </p>
                  ) : totalDirigidoMembers === 0 ? (
                    <p className="text-[11px] text-zinc-500 leading-snug">
                      Agrega autorizadores en <strong>Listas de Correos</strong> o escribe el
                      correo manualmente arriba.
                    </p>
                  ) : null}
                </div>

                {/* CC (Equipo Contable & Copia) */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs sm:text-[11px] font-semibold text-zinc-700">
                      CC · Equipo Contable / Copia
                    </label>
                    {ccEmail.trim() && (
                      <button
                        type="button"
                        onClick={() => setCcEmail('')}
                        className="text-[11px] font-semibold text-zinc-500 hover:text-rose-600 cursor-pointer"
                      >
                        Limpiar
                      </button>
                    )}
                  </div>

                  <select
                    value=""
                    aria-label="Seleccionar grupo o correo en copia (CC)"
                    onChange={(e) =>
                      handleSelectPickerValue(
                        e.target.value,
                        activeCopiaGroups,
                        ccEmail,
                        setCcEmail,
                        false
                      )
                    }
                    className="w-full min-h-[40px] px-2.5 py-1.5 text-xs font-semibold text-emerald-900 bg-white rounded-xl border border-emerald-300 focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 cursor-pointer"
                  >
                    <option value="">
                      + Agregar equipo o correo en copia (CC)...
                    </option>
                    {activeCopiaGroups.some((g) => getGroupUniqueEmails(g).length > 0) && (
                      <optgroup label="Equipos en Copia (CC · agrega todos)">
                        {activeCopiaGroups
                          .filter((g) => getGroupUniqueEmails(g).length > 0)
                          .map((g) => {
                            const count = getGroupUniqueEmails(g).length;
                            return (
                              <option key={g.id} value={`group:${g.id}`}>
                                {g.nombre}
                                {g.porDefecto ? ' [Automático]' : ''} ({count})
                              </option>
                            );
                          })}
                      </optgroup>
                    )}
                    {activeCopiaGroups.some((g) => g.miembros.length > 0) && (
                      <optgroup label="Integrantes o Líneas en Copia">
                        {activeCopiaGroups.flatMap((g) =>
                          g.miembros.map((m) => {
                            const memEmails = parseEmailAddressList(m.email);
                            return (
                              <option key={`${g.id}-${m.id}`} value={`member:${g.id}:${m.id}`}>
                                {memEmails.length > 1
                                  ? `${m.nombre || 'Línea'} (${memEmails.length} correos) · ${g.nombre}`
                                  : `${m.nombre ? `${m.nombre} · ` : ''}${memEmails[0] || m.email} (${g.nombre})`}
                              </option>
                            );
                          })
                        )}
                      </optgroup>
                    )}
                  </select>

                  <input
                    type="text"
                    inputMode="email"
                    value={ccEmail}
                    onChange={(e) => setCcEmail(e.target.value)}
                    placeholder="Correos en copia separados por coma"
                    className="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs bg-white rounded-xl border border-stone-300 focus:outline-hidden focus:ring-2 focus:ring-teal-600/25 focus:border-teal-700"
                  />

                  {defaultCopiaGroups.length > 0 && (
                    <p className="text-[11px] text-emerald-800 leading-snug">
                      {defaultCopiaGroups.some((g) => getGroupUniqueEmails(g).length > 0)
                        ? `Copia automática incluida: ${defaultCopiaGroups
                            .filter((g) => getGroupUniqueEmails(g).length > 0)
                            .map((g) => `${g.nombre} (${getGroupUniqueEmails(g).length})`)
                            .join(', ')}.`
                        : `Grupo por defecto "${defaultCopiaGroups
                            .map((g) => g.nombre)
                            .join(', ')}" sin correos aún; agrégalos en Listas de Correos.`}
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs sm:text-[11px] font-semibold text-zinc-700 mb-1">Asunto</label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-base sm:text-xs bg-white rounded-xl border border-stone-300 focus:outline-hidden focus:ring-2 focus:ring-teal-600/25 focus:border-teal-700"
              />
            </div>

            {/* Automatic Attachments Checklist */}
            <div className="rounded-xl bg-white border border-stone-200 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-zinc-700">
                <span className="inline-flex items-center gap-1.5">
                  <Paperclip className="w-3.5 h-3.5 text-teal-700" />
                  <span>Archivos que se adjuntarán automáticamente ({selectedAttachmentsCount})</span>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                    attachExcel
                      ? 'bg-emerald-50/70 border-emerald-300 text-zinc-900'
                      : 'bg-stone-50 border-stone-200 text-zinc-500'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={attachExcel}
                    onChange={(e) => setAttachExcel(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-stone-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold flex items-center gap-1.5">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <span>Excel Oficial (.xlsx)</span>
                    </div>
                    <div className="text-[11px] text-zinc-600 leading-snug mt-0.5">
                      Planilla 14 columnas + hoja Detalle Impuestos
                    </div>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                    attachReceiptsPdf
                      ? 'bg-rose-50/60 border-rose-300 text-zinc-900'
                      : 'bg-stone-50 border-stone-200 text-zinc-500'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={attachReceiptsPdf}
                    onChange={(e) => setAttachReceiptsPdf(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-stone-300 text-rose-700 focus:ring-rose-600"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-rose-700 shrink-0" />
                      <span>PDF Comprobantes (.pdf)</span>
                    </div>
                    <div className="text-[11px] text-zinc-600 leading-snug mt-0.5">
                      Portada resumen + {attachedFilesCount} factura(s)/foto(s)
                    </div>
                  </div>
                </label>
              </div>

              <label className="flex items-center gap-2 pt-1 text-xs sm:text-[11px] text-zinc-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={attachPlanillaPdf}
                  onChange={(e) => setAttachPlanillaPdf(e.target.checked)}
                  className="w-4 h-4 rounded border-stone-300 text-teal-700 focus:ring-teal-600"
                />
                <span>
                  Adjuntar adicionalmente la <strong>Planilla Imprimible Horizontal (.pdf)</strong>
                </span>
              </label>
            </div>

            <div>
              <label className="block text-xs sm:text-[11px] font-semibold text-zinc-700 mb-1">
                Cuerpo del Correo
              </label>
              <textarea
                rows={5}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="w-full px-3 py-2 text-base sm:text-xs font-mono leading-relaxed bg-white rounded-xl border border-stone-300 focus:outline-hidden focus:ring-2 focus:ring-teal-600/25 focus:border-teal-700"
              />
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleCopyEmailBody}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-100 border border-stone-300 rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                {copiedBody ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Texto copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copiar texto</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleSendDirectGmail}
                disabled={isSendingGmail || liquidation.items.length === 0 || selectedAttachmentsCount === 0}
                className="inline-flex items-center justify-center gap-2 min-h-[46px] px-5 py-2.5 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-55 rounded-xl shadow-xs transition-colors cursor-pointer whitespace-nowrap"
              >
                {isSendingGmail ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    <span>{sendStepLabel || 'Enviando por Gmail...'}</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4 shrink-0" />
                    <span>
                      Enviar por Gmail
                      {attachExcel && attachReceiptsPdf ? ' (Excel + PDF)' : ''}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Step 2: Optional Local Download Backup */}
          <div className="rounded-xl border border-stone-200 p-4 space-y-3 bg-stone-50/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-700">
                2. Descarga Local y Cierre Manual (Opcional)
              </h4>
            </div>

            {isDraft && permissions.canOperate && (
              <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoCloseOnDownload}
                  onChange={(e) => setAutoCloseOnDownload(e.target.checked)}
                  className="rounded border-stone-300 text-teal-700 focus:ring-teal-600"
                />
                <span>Cerrar formalmente esta liquidación al descargar el paquete local</span>
              </label>
            )}

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadFullPackage}
                disabled={isGeneratingBundle || liquidation.items.length === 0}
                className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-2 min-h-[42px] px-3.5 py-2 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-xl transition-colors cursor-pointer whitespace-nowrap"
              >
                {isGeneratingBundle ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>
                  {isGeneratingBundle ? 'Generando...' : 'Descargar Excel + PDF'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleDownloadExcelOnly}
                disabled={isGeneratingExcel || liquidation.items.length === 0}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-100 border border-stone-300 rounded-xl transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {isGeneratingExcel ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                )}
                <span>Solo Excel</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadPdfOnly}
                disabled={isGeneratingPdf || liquidation.items.length === 0}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 py-2 text-xs font-semibold text-zinc-700 bg-white hover:bg-stone-100 border border-stone-300 rounded-xl transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {isGeneratingPdf ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileText className="w-3.5 h-3.5 text-rose-700" />
                )}
                <span>Solo PDF</span>
              </button>

              {onPreviewPlanillaPdf && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onPreviewPlanillaPdf();
                  }}
                  disabled={liquidation.items.length === 0}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 py-2 text-xs font-semibold text-zinc-900 bg-white hover:bg-stone-100 border border-stone-300 rounded-xl transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5 text-teal-700" />
                  <span>Vista PDF</span>
                </button>
              )}

              {isDraft && permissions.canOperate && !autoCloseOnDownload && (
                <button
                  type="button"
                  onClick={handleCloseOnly}
                  disabled={isClosing}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 py-2 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-xl transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isClosing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Lock className="w-3.5 h-3.5" />
                  )}
                  <span>Solo Cerrar</span>
                </button>
              )}
            </div>

            {(excelResult || pdfResult) && (
              <div className="pt-2 border-t border-stone-200/80 space-y-1 text-[11px]">
                {excelResult && (
                  <div className="flex items-center gap-1.5 text-emerald-800">
                    <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="font-mono truncate">{excelResult}</span>
                  </div>
                )}
                {pdfResult && (
                  <div className="flex items-center gap-1.5 text-emerald-800">
                    <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="font-mono truncate">
                      {pdfResult.filename} ({pdfResult.embeddedCount} soporte(s) + resumen)
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
