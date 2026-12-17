import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Edit3,
  Trash2,
  Check,
  X,
  Building2,
  Users,
  Bell,
  ClipboardList,
  Sparkles,
  FileSpreadsheet,
} from 'lucide-react';
import {
  ActivityNotificationRecipient,
  ActivityPeriodicity,
  ActivityResponsible,
  ActivitySociety,
  ActivityTemplate,
  ActivitiesWorkspaceData,
  UserPermissionRecord,
} from '../../types';
import {
  ACTIVITY_PERIODICITY_OPTIONS,
  MONTHS_SHORT_ES,
  computeBusinessDayDetailsForPeriod,
  formatApplicableMonthsSummary,
  formatBusinessDayLabel,
  formatPeriodLabel,
  formatShortDateEs,
  getDefaultApplicableMonths,
  getEffectiveApplicableMonths,
  normalizeResponsibleIds,
} from '../../utils/activities';
import {
  COUNTRY_HOLIDAY_OPTIONS,
  DEFAULT_ACTIVITY_COUNTRY,
  getCountryHolidaysForPeriod,
  getNextMonthPeriodKey,
  normalizeActivityCountry,
} from '../../utils/countryHolidays';
import { normalizeEmail } from '../../utils/permissions';

export type ActivitiesConfigSubTab =
  | 'actividades'
  | 'responsables'
  | 'sociedades'
  | 'destinatarios';

interface ActivitiesConfigViewProps {
  data: ActivitiesWorkspaceData;
  suitePermissionRecords: UserPermissionRecord[];
  canEdit: boolean;
  initialSubTab?: ActivitiesConfigSubTab;
  openNewActivityTrigger?: number;
  onOpenBulkImport?: () => void;
  onUpdateWorkspace: (updater: (prev: ActivitiesWorkspaceData) => ActivitiesWorkspaceData) => void;
}

export const ActivitiesConfigView: React.FC<ActivitiesConfigViewProps> = ({
  data,
  suitePermissionRecords,
  canEdit,
  initialSubTab = 'actividades',
  openNewActivityTrigger = 0,
  onOpenBulkImport,
  onUpdateWorkspace,
}) => {
  const [subTab, setSubTab] = useState<ActivitiesConfigSubTab>(initialSubTab);

  // Activity template editor state
  const [showActivityForm, setShowActivityForm] = useState(false);
  const [editingActivityId, setEditingActivityId] = useState<string | null>(null);
  const [actNombre, setActNombre] = useState('');
  const [actPeriodicidad, setActPeriodicidad] = useState<ActivityPeriodicity>('MENSUAL');
  const [actMesesAplicables, setActMesesAplicables] = useState<number[]>(
    getDefaultApplicableMonths('MENSUAL')
  );
  const [actDiaSugerido, setActDiaSugerido] = useState(10);
  const [actDescripcion, setActDescripcion] = useState('');
  const [actExtraEmails, setActExtraEmails] = useState('');
  const [actAplicarATodos, setActAplicarATodos] = useState(false);
  const [actEsProcesoAgrupado, setActEsProcesoAgrupado] = useState(false);
  const [actRespBySoc, setActRespBySoc] = useState<Record<string, string[]>>({});
  const [brushRespIds, setBrushRespIds] = useState<string[]>([]);
  const [confirmDeleteActId, setConfirmDeleteActId] = useState<string | null>(null);

  // Responsible editor state (with easy multi-society selection)
  const [editingRespId, setEditingRespId] = useState<string | null>(null);
  const [respNombre, setRespNombre] = useState('');
  const [respEmail, setRespEmail] = useState('');
  const [respCargo, setRespCargo] = useState('');
  const [respSocietyCodes, setRespSocietyCodes] = useState<string[]>([]);

  // Society editor state (country + responsibles + Destinatarios notification targets)
  const [editingSocId, setEditingSocId] = useState<string | null>(null);
  const [socCodigo, setSocCodigo] = useState('');
  const [socNombre, setSocNombre] = useState('');
  const [socPais, setSocPais] = useState<string>(DEFAULT_ACTIVITY_COUNTRY);
  const [socRespIds, setSocRespIds] = useState<string[]>([]);
  const [socNotificarA, setSocNotificarA] = useState<string[]>([]);

  // Notification recipient editor state (Destinatarios catalog + assigned societies)
  const [editingNotifId, setEditingNotifId] = useState<string | null>(null);
  const [notifNombre, setNotifNombre] = useState('');
  const [notifEmail, setNotifEmail] = useState('');
  const [notifSocietyCodes, setNotifSocietyCodes] = useState<string[]>([]);

  const activeResponsibles = useMemo(
    () => data.responsibles.filter((r) => r.activo),
    [data.responsibles]
  );

  const activeSocieties = useMemo(
    () => data.societies.filter((s) => s.activa),
    [data.societies]
  );

  const respById = useMemo(
    () => new Map(data.responsibles.map((r) => [r.id, r])),
    [data.responsibles]
  );

  const activeCountries = useMemo(() => {
    const set = new Set<string>();
    activeSocieties.forEach((s) => set.add(normalizeActivityCountry(s.pais)));
    if (set.size === 0) set.add(DEFAULT_ACTIVITY_COUNTRY);
    return Array.from(set);
  }, [activeSocieties]);

  const duePeriodKey = useMemo(
    () => getNextMonthPeriodKey(data.selectedPeriod),
    [data.selectedPeriod]
  );

  const actBusinessDayPreviews = useMemo(
    () =>
      activeCountries.map((country) =>
        computeBusinessDayDetailsForPeriod(data.selectedPeriod, actDiaSugerido, country)
      ),
    [activeCountries, data.selectedPeriod, actDiaSugerido]
  );

  const selectedSocHolidays = useMemo(
    () => getCountryHolidaysForPeriod(duePeriodKey, socPais),
    [duePeriodKey, socPais]
  );

  const activeNotificationRecipients = useMemo(
    () =>
      data.notificationRecipients
        .filter((r) => r.activo && r.email && r.email.includes('@'))
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')),
    [data.notificationRecipients]
  );

  const recipientNameByEmail = useMemo(() => {
    const map = new Map<string, string>();
    data.notificationRecipients.forEach((r) => {
      const em = normalizeEmail(r.email);
      if (em && r.nombre) map.set(em, r.nombre);
    });
    return map;
  }, [data.notificationRecipients]);

  const suitePermissionByEmail = useMemo(() => {
    const map = new Map<string, UserPermissionRecord>();
    suitePermissionRecords.forEach((rec) => {
      const em = normalizeEmail(rec.email);
      if (em) map.set(em, rec);
    });
    return map;
  }, [suitePermissionRecords]);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (openNewActivityTrigger > 0) {
      setSubTab('actividades');
      setEditingActivityId(null);
      setActNombre('');
      setActPeriodicidad('MENSUAL');
      setActMesesAplicables(getDefaultApplicableMonths('MENSUAL'));
      setActDiaSugerido(10);
      setActDescripcion('');
      setActExtraEmails('');
      setActAplicarATodos(false);
      setActEsProcesoAgrupado(false);
      setActRespBySoc({});
      setBrushRespIds(activeResponsibles[0] ? [activeResponsibles[0].id] : []);
      setShowActivityForm(true);
    }
  }, [openNewActivityTrigger, activeResponsibles]);

  // ---------- Activity CRUD ----------
  const startNewActivity = () => {
    setEditingActivityId(null);
    setActNombre('');
    setActPeriodicidad('MENSUAL');
    setActMesesAplicables(getDefaultApplicableMonths('MENSUAL'));
    setActDiaSugerido(10);
    setActDescripcion('');
    setActExtraEmails('');
    setActAplicarATodos(false);
    setActEsProcesoAgrupado(false);
    setActRespBySoc({});
    setBrushRespIds(activeResponsibles[0] ? [activeResponsibles[0].id] : []);
    setShowActivityForm(true);
  };

  const startEditActivity = (act: ActivityTemplate) => {
    setEditingActivityId(act.id);
    setActNombre(act.nombre);
    setActPeriodicidad(act.periodicidad);
    setActMesesAplicables(getEffectiveApplicableMonths(act));
    const parsedDay = Number(act.diaSugerido);
    setActDiaSugerido(Number.isFinite(parsedDay) ? Math.min(31, Math.max(0, Math.round(parsedDay))) : 10);
    setActDescripcion(act.descripcion || '');
    setActExtraEmails((act.notificarAdicionales || []).join(', '));
    setActAplicarATodos(Boolean(act.aplicarATodosResponsables));
    setActEsProcesoAgrupado(Boolean(act.esProcesoAgrupado));
    const normalizedMap: Record<string, string[]> = {};
    Object.entries(act.responsablesPorSociedad || {}).forEach(([socCode, val]) => {
      const ids = normalizeResponsibleIds(val);
      if (ids.length > 0) normalizedMap[socCode] = ids;
    });
    setActRespBySoc(normalizedMap);
    setBrushRespIds(activeResponsibles[0] ? [activeResponsibles[0].id] : []);
    setShowActivityForm(true);
  };

  const toggleApplicableMonth = (monthNum: number) => {
    setActMesesAplicables((prev) => {
      if (prev.includes(monthNum)) {
        const next = prev.filter((m) => m !== monthNum);
        return next.length > 0 ? next : prev;
      }
      return [...prev, monthNum].sort((a, b) => a - b);
    });
  };

  const toggleBrushResponsible = (respId: string) => {
    setBrushRespIds((prev) =>
      prev.includes(respId) ? prev.filter((id) => id !== respId) : [...prev, respId]
    );
  };

  const handleToggleSocietyInActivity = (socCode: string, socDefaultResps?: string[]) => {
    setActRespBySoc((prev) => {
      const current = prev[socCode] || [];
      if (brushRespIds.length === 0) {
        // When no specific responsible is toggled in toolbar, toggle society's default responsibles
        const defaults = normalizeResponsibleIds(socDefaultResps);
        if (current.length > 0) {
          const next = { ...prev };
          delete next[socCode];
          return next;
        }
        if (defaults.length > 0) {
          return { ...prev, [socCode]: defaults };
        }
        return prev;
      }

      const allBrushPresent = brushRespIds.every((id) => current.includes(id));
      let nextIds: string[];
      if (allBrushPresent) {
        nextIds = current.filter((id) => !brushRespIds.includes(id));
      } else {
        nextIds = Array.from(new Set([...current, ...brushRespIds]));
      }

      const next = { ...prev };
      if (nextIds.length > 0) {
        next[socCode] = nextIds;
      } else {
        delete next[socCode];
      }
      return next;
    });
  };

  const handleAssignBrushToAllSocieties = () => {
    if (brushRespIds.length === 0) return;
    setActRespBySoc((prev) => {
      const next = { ...prev };
      activeSocieties.forEach((soc) => {
        next[soc.codigo] = Array.from(new Set([...(next[soc.codigo] || []), ...brushRespIds]));
      });
      return next;
    });
  };

  const handleApplySocietyDefaultsToActivity = () => {
    const next: Record<string, string[]> = {};
    activeSocieties.forEach((soc) => {
      const defaults = normalizeResponsibleIds(soc.responsablesIds);
      if (defaults.length > 0) {
        next[soc.codigo] = defaults;
      }
    });
    setActRespBySoc(next);
  };

  const toggleActivitySocietyResponsible = (socCode: string, respId: string) => {
    setActRespBySoc((prev) => {
      const current = prev[socCode] || [];
      const nextIds = current.includes(respId)
        ? current.filter((id) => id !== respId)
        : [...current, respId];
      const next = { ...prev };
      if (nextIds.length > 0) {
        next[socCode] = nextIds;
      } else {
        delete next[socCode];
      }
      return next;
    });
  };

  const toggleActExtraEmail = (emailRaw: string) => {
    const clean = normalizeEmail(emailRaw);
    if (!clean || !clean.includes('@')) return;
    const current = actExtraEmails
      .split(/[,;\s]+/)
      .map((em) => normalizeEmail(em))
      .filter((em) => em.includes('@'));
    const next = current.includes(clean)
      ? current.filter((em) => em !== clean)
      : [...current, clean];
    setActExtraEmails(next.join(', '));
  };

  const handleSaveActivity = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = actNombre.trim().toUpperCase();
    if (!cleanName) return;

    const cleanExtras = actExtraEmails
      .split(/[,;\s]+/)
      .map((em) => normalizeEmail(em))
      .filter((em) => em.includes('@'));

    const cleanMap: Record<string, string[]> = {};
    Object.entries(actRespBySoc).forEach(([socCode, respIds]) => {
      const ids = normalizeResponsibleIds(respIds);
      if (ids.length > 0) cleanMap[socCode] = ids;
    });

    const resolvedMonths =
      actPeriodicidad === 'MENSUAL' || actPeriodicidad === 'SEMANAL'
        ? undefined
        : actMesesAplicables.length > 0
        ? [...actMesesAplicables].sort((a, b) => a - b)
        : getDefaultApplicableMonths(actPeriodicidad);

    const parsedDay = Number(actDiaSugerido);
    const normalizedDia = Number.isFinite(parsedDay)
      ? Math.min(31, Math.max(0, Math.round(parsedDay)))
      : 10;

    onUpdateWorkspace((prev) => {
      if (editingActivityId) {
        return {
          ...prev,
          activities: prev.activities.map((a) =>
            a.id === editingActivityId
              ? {
                  ...a,
                  nombre: cleanName,
                  periodicidad: actPeriodicidad,
                  mesesAplicables: resolvedMonths,
                  diaSugerido: normalizedDia,
                  descripcion: actDescripcion.trim(),
                  responsablesPorSociedad: cleanMap,
                  aplicarATodosResponsables: actAplicarATodos ? true : undefined,
                  esProcesoAgrupado: actEsProcesoAgrupado ? true : undefined,
                  notificarAdicionales: cleanExtras.length > 0 ? cleanExtras : undefined,
                }
              : a
          ),
        };
      }
      const newAct: ActivityTemplate = {
        id: `act-${Date.now()}`,
        nombre: cleanName,
        periodicidad: actPeriodicidad,
        ...(resolvedMonths ? { mesesAplicables: resolvedMonths } : {}),
        diaSugerido: normalizedDia,
        descripcion: actDescripcion.trim(),
        responsablesPorSociedad: cleanMap,
        aplicarATodosResponsables: actAplicarATodos ? true : undefined,
        esProcesoAgrupado: actEsProcesoAgrupado ? true : undefined,
        notificarAdicionales: cleanExtras.length > 0 ? cleanExtras : undefined,
        activa: true,
      };
      return {
        ...prev,
        activities: [...prev.activities, newAct],
      };
    });

    setShowActivityForm(false);
    setEditingActivityId(null);
  };

  // ---------- Responsible CRUD (Society-First Multi-Select) ----------
  const startEditResponsible = (r: ActivityResponsible) => {
    setEditingRespId(r.id);
    setRespNombre(r.nombre);
    setRespEmail(r.email);
    setRespCargo(r.cargo || '');
    const assignedSocs = data.societies
      .filter((s) => normalizeResponsibleIds(s.responsablesIds).includes(r.id))
      .map((s) => s.codigo);
    setRespSocietyCodes(assignedSocs);
  };

  const resetResponsibleForm = () => {
    setEditingRespId(null);
    setRespNombre('');
    setRespEmail('');
    setRespCargo('');
    setRespSocietyCodes([]);
  };

  const toggleRespSocietyCode = (socCode: string) => {
    setRespSocietyCodes((prev) =>
      prev.includes(socCode) ? prev.filter((c) => c !== socCode) : [...prev, socCode]
    );
  };

  const handleSaveResponsible = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = respNombre.trim();
    const cleanEmail = normalizeEmail(respEmail);
    if (!cleanName) return;

    const targetRespId = editingRespId || `resp-${Date.now()}`;
    const selectedSocSet = new Set(respSocietyCodes);

    onUpdateWorkspace((prev) => {
      const nextResponsibles = editingRespId
        ? prev.responsibles.map((r) =>
            r.id === editingRespId
              ? {
                  ...r,
                  nombre: cleanName,
                  email: cleanEmail,
                  cargo: respCargo.trim(),
                }
              : r
          )
        : [
            ...prev.responsibles,
            {
              id: targetRespId,
              nombre: cleanName,
              email: cleanEmail,
              cargo: respCargo.trim() || 'Analista',
              activo: true,
            },
          ];

      // Sync this responsible into/out of each society's responsablesIds
      const nextSocieties = prev.societies.map((soc) => {
        const curIds = normalizeResponsibleIds(soc.responsablesIds);
        const shouldHave = selectedSocSet.has(soc.codigo);
        if (shouldHave && !curIds.includes(targetRespId)) {
          return { ...soc, responsablesIds: [...curIds, targetRespId] };
        }
        if (!shouldHave && curIds.includes(targetRespId)) {
          return { ...soc, responsablesIds: curIds.filter((id) => id !== targetRespId) };
        }
        return soc;
      });

      return {
        ...prev,
        responsibles: nextResponsibles,
        societies: nextSocieties,
      };
    });

    resetResponsibleForm();
  };

  // ---------- Society CRUD (Country + Multiple Responsibles + Per-Society Destinatarios) ----------
  const startEditSociety = (soc: ActivitySociety) => {
    setEditingSocId(soc.id);
    setSocCodigo(soc.codigo);
    setSocNombre(soc.nombre);
    setSocPais(normalizeActivityCountry(soc.pais));
    setSocRespIds(normalizeResponsibleIds(soc.responsablesIds));
    setSocNotificarA(
      Array.from(
        new Set(
          (soc.notificarA || [])
            .map((em) => normalizeEmail(em))
            .filter((em) => em.includes('@'))
        )
      )
    );
  };

  const resetSocietyForm = () => {
    setEditingSocId(null);
    setSocCodigo('');
    setSocNombre('');
    setSocPais(DEFAULT_ACTIVITY_COUNTRY);
    setSocRespIds([]);
    setSocNotificarA([]);
  };

  const toggleSocResponsible = (respId: string) => {
    setSocRespIds((prev) =>
      prev.includes(respId) ? prev.filter((id) => id !== respId) : [...prev, respId]
    );
  };

  const toggleSocNotificarEmail = (emailRaw: string) => {
    const clean = normalizeEmail(emailRaw);
    if (!clean || !clean.includes('@')) return;
    setSocNotificarA((prev) =>
      prev.includes(clean) ? prev.filter((em) => em !== clean) : [...prev, clean]
    );
  };

  const handleSaveSociety = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = socCodigo.trim().toUpperCase().replace(/\s+/g, '_');
    const cleanName = socNombre.trim() || cleanCode;
    const cleanPais = normalizeActivityCountry(socPais);
    if (!cleanCode) return;
    const cleanRespIds = normalizeResponsibleIds(socRespIds);
    const cleanNotifyEmails = Array.from(
      new Set(socNotificarA.map((em) => normalizeEmail(em)).filter((em) => em.includes('@')))
    );

    onUpdateWorkspace((prev) => {
      if (editingSocId) {
        return {
          ...prev,
          societies: prev.societies.map((s) =>
            s.id === editingSocId
              ? {
                  ...s,
                  codigo: cleanCode,
                  nombre: cleanName,
                  pais: cleanPais,
                  responsablesIds: cleanRespIds,
                  notificarA: cleanNotifyEmails.length > 0 ? cleanNotifyEmails : undefined,
                }
              : s
          ),
        };
      }
      if (prev.societies.some((s) => s.codigo.toUpperCase() === cleanCode)) {
        return {
          ...prev,
          societies: prev.societies.map((s) =>
            s.codigo.toUpperCase() === cleanCode
              ? {
                  ...s,
                  nombre: cleanName,
                  pais: cleanPais,
                  responsablesIds: cleanRespIds,
                  notificarA: cleanNotifyEmails.length > 0 ? cleanNotifyEmails : undefined,
                  activa: true,
                }
              : s
          ),
        };
      }
      const nextSoc: ActivitySociety = {
        id: `soc-${cleanCode.toLowerCase()}-${Date.now().toString(36)}`,
        codigo: cleanCode,
        nombre: cleanName,
        pais: cleanPais,
        responsablesIds: cleanRespIds,
        ...(cleanNotifyEmails.length > 0 ? { notificarA: cleanNotifyEmails } : {}),
        activa: true,
      };
      return {
        ...prev,
        societies: [...prev.societies, nextSoc],
      };
    });

    resetSocietyForm();
  };

  // ---------- Destinatarios CRUD (Catalog of Notification Recipients + Per-Society Sync) ----------
  const startEditRecipient = (rec: ActivityNotificationRecipient) => {
    const norm = normalizeEmail(rec.email);
    setEditingNotifId(rec.id);
    setNotifNombre(rec.nombre);
    setNotifEmail(rec.email);
    const assignedSocs = data.societies
      .filter((s) => (s.notificarA || []).some((em) => normalizeEmail(em) === norm))
      .map((s) => s.codigo);
    setNotifSocietyCodes(assignedSocs);
  };

  const resetRecipientForm = () => {
    setEditingNotifId(null);
    setNotifNombre('');
    setNotifEmail('');
    setNotifSocietyCodes([]);
  };

  const toggleNotifSocietyCode = (socCode: string) => {
    setNotifSocietyCodes((prev) =>
      prev.includes(socCode) ? prev.filter((c) => c !== socCode) : [...prev, socCode]
    );
  };

  const handleSaveRecipient = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = normalizeEmail(notifEmail);
    if (!cleanEmail || !cleanEmail.includes('@')) return;
    const cleanName = notifNombre.trim() || cleanEmail.split('@')[0];
    const selectedSocSet = new Set(notifSocietyCodes);

    onUpdateWorkspace((prev) => {
      const prevEdited = editingNotifId
        ? prev.notificationRecipients.find((r) => r.id === editingNotifId)
        : undefined;
      const oldEmail = prevEdited ? normalizeEmail(prevEdited.email) : '';

      let nextRecipients: ActivityNotificationRecipient[];
      if (editingNotifId) {
        nextRecipients = prev.notificationRecipients.map((r) =>
          r.id === editingNotifId
            ? { ...r, nombre: cleanName, email: cleanEmail, tipo: 'designado' }
            : r
        );
      } else if (
        prev.notificationRecipients.some((r) => normalizeEmail(r.email) === cleanEmail)
      ) {
        nextRecipients = prev.notificationRecipients.map((r) =>
          normalizeEmail(r.email) === cleanEmail
            ? { ...r, nombre: cleanName, tipo: 'designado', activo: true }
            : r
        );
      } else {
        const nextRec: ActivityNotificationRecipient = {
          id: `notif-${Date.now()}`,
          nombre: cleanName,
          email: cleanEmail,
          tipo: 'designado',
          activo: true,
        };
        nextRecipients = [...prev.notificationRecipients, nextRec];
      }

      const nextSocieties = prev.societies.map((soc) => {
        const curEmails = Array.from(
          new Set(
            (soc.notificarA || [])
              .map((em) => normalizeEmail(em))
              .filter((em) => em.includes('@') && (!oldEmail || em !== oldEmail))
          )
        );
        const shouldHave = selectedSocSet.has(soc.codigo);
        const updatedEmails = shouldHave
          ? Array.from(new Set([...curEmails, cleanEmail]))
          : curEmails.filter((em) => em !== cleanEmail);
        return {
          ...soc,
          notificarA: updatedEmails.length > 0 ? updatedEmails : undefined,
        };
      });

      return {
        ...prev,
        notificationRecipients: nextRecipients,
        societies: nextSocieties,
      };
    });

    resetRecipientForm();
  };

  const tabs: {
    id: ActivitiesConfigSubTab;
    label: string;
    count: number;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    {
      id: 'actividades',
      label: 'Actividades',
      count: data.activities.length,
      icon: ClipboardList,
    },
    {
      id: 'sociedades',
      label: 'Sociedades',
      count: data.societies.length,
      icon: Building2,
    },
    {
      id: 'responsables',
      label: 'Responsables',
      count: data.responsibles.length,
      icon: Users,
    },
    {
      id: 'destinatarios',
      label: 'Destinatarios',
      count: activeNotificationRecipients.length,
      icon: Bell,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200/90 p-2 flex flex-wrap items-center gap-1.5">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-zinc-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-stone-100'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              <span
                className={`font-mono text-[11px] tabular-nums ${
                  active ? 'text-emerald-300' : 'text-slate-400'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: ACTIVIDADES */}
      {subTab === 'actividades' && (
        <section className="space-y-4">
          <div className="bg-white rounded-2xl border border-stone-200/90 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h3 className="text-base font-extrabold text-slate-900">
              Catálogo de Actividades
            </h3>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onOpenBulkImport && (
                  <button
                    type="button"
                    onClick={onOpenBulkImport}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-zinc-900 bg-white hover:bg-emerald-50 border border-stone-300 hover:border-emerald-500 rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Carga Masiva (Sheets / Excel)</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={startNewActivity}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nueva Actividad</span>
                </button>
              </div>
            )}
          </div>

          {showActivityForm && canEdit && (
            <form
              onSubmit={handleSaveActivity}
              className="bg-white rounded-2xl border-2 border-emerald-600/30 p-5 space-y-5 shadow-sm"
            >
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <h4 className="text-sm font-bold text-zinc-900">
                  {editingActivityId ? 'Editar Actividad' : 'Nueva Actividad'}
                </h4>
                <button
                  type="button"
                  onClick={() => setShowActivityForm(false)}
                  className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3.5">
                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Nombre de la actividad *
                  </label>
                  <input
                    type="text"
                    required
                    value={actNombre}
                    onChange={(e) => setActNombre(e.target.value)}
                    placeholder="Ej. CONCILIACIÓN CUENTA 2370"
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Periodicidad
                  </label>
                  <select
                    value={actPeriodicidad}
                    onChange={(e) => {
                      const nextPer = e.target.value as ActivityPeriodicity;
                      setActPeriodicidad(nextPer);
                      setActMesesAplicables(getDefaultApplicableMonths(nextPer));
                    }}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-medium text-slate-800 bg-white"
                  >
                    {ACTIVITY_PERIODICITY_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Día hábil (0 = mismo mes, 1-31 sig.)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={31}
                    value={actDiaSugerido}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '') {
                        setActDiaSugerido(0);
                        return;
                      }
                      const n = Math.min(31, Math.max(0, Math.round(Number(raw) || 0)));
                      setActDiaSugerido(n);
                    }}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 tabular-nums"
                  />
                </div>

                {actPeriodicidad !== 'MENSUAL' && actPeriodicidad !== 'SEMANAL' && (
                  <div className="md:col-span-4 rounded-xl border border-teal-200 bg-teal-50/40 p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-teal-950">
                        Meses de cierre en que se activa ({actPeriodicidad})
                      </span>
                      <span className="text-[11px] font-semibold text-teal-800">
                        {formatApplicableMonthsSummary(
                          { periodicidad: actPeriodicidad, mesesAplicables: actMesesAplicables },
                          true
                        )}
                      </span>
                    </div>
                    <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
                      {MONTHS_SHORT_ES.map((mName, idx) => {
                        const monthNum = idx + 1;
                        const active = actMesesAplicables.includes(monthNum);
                        return (
                          <button
                            key={monthNum}
                            type="button"
                            onClick={() => toggleApplicableMonth(monthNum)}
                            className={`py-1.5 px-2 text-[11px] font-bold rounded-lg border transition-colors cursor-pointer ${
                              active
                                ? 'bg-teal-700 text-white border-teal-700'
                                : 'bg-white text-slate-600 border-stone-200 hover:border-teal-400'
                            }`}
                          >
                            {mName}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="md:col-span-4 rounded-xl border border-emerald-200/80 bg-emerald-50/40 px-3.5 py-2 text-[11px] text-slate-700 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-900">
                    Vencimiento estimado (
                    {formatPeriodLabel(
                      Math.round(Number(actDiaSugerido)) === 0 ? data.selectedPeriod : duePeriodKey
                    )}
                    {Math.round(Number(actDiaSugerido)) === 0 ? ' · último hábil del mismo mes' : ''}
                    ):
                  </span>
                  <span className="font-mono font-semibold text-emerald-800">
                    {actBusinessDayPreviews
                      .map((p) => `${p.country} ${formatShortDateEs(p.dateYmd)}`)
                      .join(' · ')}
                  </span>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Nota breve (opcional)
                  </label>
                  <input
                    type="text"
                    value={actDescripcion}
                    onChange={(e) => setActDescripcion(e.target.value)}
                    placeholder="Detalle opcional"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  />
                </div>

                <div className="md:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Destinatarios adicionales en esta actividad (opcional)
                  </label>
                  <input
                    type="text"
                    value={actExtraEmails}
                    onChange={(e) => setActExtraEmails(e.target.value)}
                    placeholder="Selecciona destinatarios o escribe correos separados por coma"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 font-mono"
                  />
                  {activeNotificationRecipients.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {activeNotificationRecipients.map((rec) => {
                        const em = normalizeEmail(rec.email);
                        const selected = actExtraEmails
                          .split(/[,;\s]+/)
                          .map((x) => normalizeEmail(x))
                          .includes(em);
                        return (
                          <button
                            key={rec.id}
                            type="button"
                            onClick={() => toggleActExtraEmail(em)}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded-md border cursor-pointer ${
                              selected
                                ? 'bg-zinc-900 text-white border-zinc-900'
                                : 'bg-white text-slate-600 border-stone-200 hover:border-emerald-500'
                            }`}
                          >
                            {selected && <Check className="w-2.5 h-2.5 text-emerald-300" />}
                            <span>{rec.nombre}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="text-xs font-bold text-slate-800">
                    Tipo de proceso (Agrupación por sociedad)
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setActEsProcesoAgrupado(false)}
                      className={`px-3 py-2 text-left rounded-lg border text-xs transition-colors cursor-pointer ${
                        !actEsProcesoAgrupado
                          ? 'bg-zinc-900 text-white border-zinc-900 font-bold'
                          : 'bg-white text-slate-700 border-stone-200 hover:border-emerald-500 font-semibold'
                      }`}
                    >
                      <div>Desagrupado</div>
                      <div
                        className={`text-[10px] font-normal mt-0.5 ${
                          !actEsProcesoAgrupado ? 'text-emerald-300' : 'text-slate-500'
                        }`}
                      >
                        1 tarea por sociedad
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActEsProcesoAgrupado(true)}
                      className={`px-3 py-2 text-left rounded-lg border text-xs transition-colors cursor-pointer ${
                        actEsProcesoAgrupado
                          ? 'bg-emerald-700 text-white border-emerald-700 font-bold'
                          : 'bg-white text-slate-700 border-stone-200 hover:border-emerald-500 font-semibold'
                      }`}
                    >
                      <div>Agrupado</div>
                      <div
                        className={`text-[10px] font-normal mt-0.5 ${
                          actEsProcesoAgrupado ? 'text-emerald-100' : 'text-slate-500'
                        }`}
                      >
                        1 única tarea consolidada
                      </div>
                    </button>
                  </div>
                </div>

                <label className="flex items-center gap-2.5 p-3 rounded-xl border border-emerald-200 bg-emerald-50/40 cursor-pointer text-xs font-semibold text-emerald-950">
                  <input
                    type="checkbox"
                    checked={actAplicarATodos}
                    onChange={(e) => setActAplicarATodos(e.target.checked)}
                    className="rounded border-emerald-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span>
                    Asignar automáticamente a todos los responsables configurados en cada sociedad
                  </span>
                </label>
              </div>

              {/* Direct Per-Society Responsible Selection Grid */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-slate-800">
                      Quién debe cumplir por sociedad
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Marca directamente en cada sociedad quién o quiénes cumplen esta tarea.
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleApplySocietyDefaultsToActivity}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-900 bg-white hover:bg-emerald-50 border border-stone-200 rounded-lg cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3 text-emerald-700" />
                      <span>Cargar defaults por sociedad</span>
                    </button>
                    {brushRespIds.length > 0 && (
                      <button
                        type="button"
                        onClick={handleAssignBrushToAllSocieties}
                        className="px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg cursor-pointer"
                      >
                        Aplicar pincel a todas
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActRespBySoc({})}
                      className="px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded-lg cursor-pointer"
                    >
                      Limpiar
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-500">
                    Pincel rápido (opcional para aplicar a varias sociedades)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeResponsibles.map((r) => {
                      const active = brushRespIds.includes(r.id);
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => toggleBrushResponsible(r.id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer ${
                            active
                              ? 'bg-zinc-900 text-white border-zinc-900'
                              : 'bg-white text-slate-700 border-stone-200 hover:border-emerald-600/50'
                          }`}
                        >
                          {active && <Check className="w-3 h-3 text-emerald-300" />}
                          <span>{r.nombre}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-500">
                    Selección por sociedad ({Object.keys(actRespBySoc).length} con asignación)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {activeSocieties.map((soc) => {
                      const assignedIds = actRespBySoc[soc.codigo] || [];
                      const socDefaultIds = normalizeResponsibleIds(soc.responsablesIds).filter(
                        (id) => respById.get(id)?.activo
                      );
                      const candidateIds = Array.from(new Set([...socDefaultIds, ...assignedIds]));
                      const otherResponsibles = activeResponsibles.filter(
                        (r) => !candidateIds.includes(r.id)
                      );
                      const isAssigned = assignedIds.length > 0;

                      return (
                        <div
                          key={soc.id}
                          className={`rounded-xl border p-3 transition-all flex flex-col justify-between gap-2.5 ${
                            isAssigned
                              ? 'bg-emerald-50/70 border-emerald-600 shadow-2xs'
                              : 'bg-white border-stone-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                handleToggleSocietyInActivity(soc.codigo, soc.responsablesIds)
                              }
                              className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
                              title="Alternar responsables de esta sociedad"
                            >
                              <Building2
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  isAssigned ? 'text-emerald-700' : 'text-slate-400'
                                }`}
                              />
                              <span className="text-xs font-extrabold text-slate-900 truncate">
                                {soc.codigo}
                              </span>
                            </button>
                            <span className="text-[10px] font-bold tabular-nums text-slate-500">
                              {assignedIds.length > 0
                                ? `${assignedIds.length} asignado(s)`
                                : 'Sin asignar'}
                            </span>
                          </div>

                          {candidateIds.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {candidateIds.map((rid) => {
                                const r = respById.get(rid);
                                if (!r) return null;
                                const checked = assignedIds.includes(rid);
                                return (
                                  <button
                                    key={rid}
                                    type="button"
                                    onClick={() => toggleActivitySocietyResponsible(soc.codigo, rid)}
                                    className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer ${
                                      checked
                                        ? 'bg-emerald-700 text-white border-emerald-700'
                                        : 'bg-white text-slate-700 border-stone-200 hover:border-emerald-500'
                                    }`}
                                  >
                                    {checked && <Check className="w-3 h-3 shrink-0" />}
                                    <span className="truncate max-w-[140px]">{r.nombre}</span>
                                  </button>
                                );
                              })}
                            </div>
                          ) : (
                            <div className="text-[11px] text-slate-400">
                              Sin responsables predeterminados en esta sociedad
                            </div>
                          )}

                          {otherResponsibles.length > 0 && (
                            <select
                              aria-label={`Agregar otro responsable a ${soc.codigo}`}
                              value=""
                              onChange={(ev) => {
                                const picked = ev.target.value;
                                if (picked) toggleActivitySocietyResponsible(soc.codigo, picked);
                              }}
                              className="w-full rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 focus:outline-hidden focus:border-emerald-600"
                            >
                              <option value="">+ Agregar otro responsable...</option>
                              {otherResponsibles.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.nombre}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowActivityForm(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 rounded-xl hover:bg-slate-100 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{editingActivityId ? 'Guardar cambios' : 'Agregar actividad'}</span>
                </button>
              </div>
            </form>
          )}

          <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs min-w-[740px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-3">Actividad</th>
                    <th className="px-3 py-3">Periodicidad</th>
                    <th className="px-3 py-3">Día hábil</th>
                    <th className="px-3 py-3">Empresas asignadas</th>
                    <th className="px-3 py-3">Estado</th>
                    {canEdit && <th className="px-4 py-3 text-right">Acciones</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {data.activities.map((act) => {
                    const assignedSocs = Object.entries(act.responsablesPorSociedad || {})
                      .filter(([, val]) => normalizeResponsibleIds(val).length > 0)
                      .map(([code]) => code);
                    return (
                      <tr key={act.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">{act.nombre}</div>
                          {act.esProcesoAgrupado && (
                            <div className="text-[11px] font-semibold text-teal-700 mt-0.5">
                              Proceso agrupado (1 tarea única)
                            </div>
                          )}
                          {act.descripcion && (
                            <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">
                              {act.descripcion}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-emerald-700">{act.periodicidad}</div>
                          {act.periodicidad !== 'MENSUAL' && act.periodicidad !== 'SEMANAL' && (
                            <div className="text-[10px] font-medium text-teal-700 mt-0.5">
                              {formatApplicableMonthsSummary(act, true)}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {formatBusinessDayLabel(act.diaSugerido)}
                        </td>
                        <td className="px-3 py-3 text-slate-700">
                          {act.aplicarATodosResponsables === true ||
                          (act.aplicarATodosResponsables !== false && assignedSocs.length === 0) ? (
                            <span className="font-semibold text-emerald-800">
                              Todos los responsables
                            </span>
                          ) : assignedSocs.length === 0 ? (
                            <span className="text-slate-400">Sin sociedades asignadas</span>
                          ) : (
                            <span className="font-medium">{assignedSocs.join(', ')}</span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() =>
                              onUpdateWorkspace((prev) => ({
                                ...prev,
                                activities: prev.activities.map((a) =>
                                  a.id === act.id ? { ...a, activa: !a.activa } : a
                                ),
                              }))
                            }
                            className={`text-xs font-semibold cursor-pointer ${
                              act.activa ? 'text-emerald-700' : 'text-slate-400'
                            }`}
                          >
                            {act.activa ? 'Activa' : 'Inactiva'}
                          </button>
                        </td>
                        {canEdit && (
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => startEditActivity(act)}
                                className="p-1.5 text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 rounded-lg cursor-pointer"
                                title="Editar actividad"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              {confirmDeleteActId === act.id ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onUpdateWorkspace((prev) => ({
                                      ...prev,
                                      activities: prev.activities.filter((a) => a.id !== act.id),
                                    }));
                                    setConfirmDeleteActId(null);
                                  }}
                                  className="px-2 py-1 text-[11px] font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-lg cursor-pointer"
                                >
                                  Confirmar
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteActId(act.id)}
                                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                                  title="Eliminar actividad"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* TAB 2: SOCIEDADES (WITH 1 OR MULTIPLE RESPONSIBLES ON CREATE/EDIT) */}
      {subTab === 'sociedades' && (
        <section className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-extrabold text-slate-900">
                {editingSocId ? `Editar Sociedad (${socCodigo})` : 'Sociedades y Responsables'}
              </h3>
              <div className="flex items-center gap-2">
                {canEdit && onOpenBulkImport && !editingSocId && (
                  <button
                    type="button"
                    onClick={onOpenBulkImport}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-900 bg-white hover:bg-emerald-50 border border-stone-300 hover:border-emerald-500 rounded-xl whitespace-nowrap cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Carga Masiva</span>
                  </button>
                )}
                {editingSocId && (
                  <button
                    type="button"
                    onClick={resetSocietyForm}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Cancelar edición
                  </button>
                )}
              </div>
            </div>

            {canEdit && (
              <form onSubmit={handleSaveSociety} className="space-y-4 pt-2 border-t border-slate-100">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <input
                    type="text"
                    required
                    value={socCodigo}
                    onChange={(e) => setSocCodigo(e.target.value)}
                    placeholder="Código (ej. PREMEX) *"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 uppercase"
                  />
                  <input
                    type="text"
                    value={socNombre}
                    onChange={(e) => setSocNombre(e.target.value)}
                    placeholder="Razón social"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  />
                  <select
                    aria-label="País de la sociedad"
                    value={socPais}
                    onChange={(e) => setSocPais(e.target.value)}
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-800 bg-white"
                  >
                    {COUNTRY_HOLIDAY_OPTIONS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl cursor-pointer"
                  >
                    {editingSocId ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    <span>{editingSocId ? 'Guardar Sociedad' : 'Agregar Sociedad'}</span>
                  </button>
                </div>

                {selectedSocHolidays.length > 0 && (
                  <div className="text-[11px] text-slate-600">
                    <span className="font-semibold text-emerald-800">
                      Feriados ({formatPeriodLabel(duePeriodKey)}):
                    </span>{' '}
                    {selectedSocHolidays
                      .map((h) => `${formatShortDateEs(h.dateYmd)} (${h.name})`)
                      .join(' · ')}
                  </div>
                )}

                {/* Multi-Responsible Picker when creating/editing society */}
                <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-700">
                      Responsables de la sociedad ({socRespIds.length} seleccionado(s))
                    </span>
                    <div className="flex items-center gap-2 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setSocRespIds(activeResponsibles.map((r) => r.id))}
                        className="text-emerald-700 hover:underline cursor-pointer"
                      >
                        Todos
                      </button>
                      <span className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => setSocRespIds([])}
                        className="text-slate-500 hover:text-slate-800 hover:underline cursor-pointer"
                      >
                        Limpiar
                      </button>
                    </div>
                  </div>

                  {activeResponsibles.length === 0 ? (
                    <div className="text-xs text-slate-400">
                      Agrega responsables en la pestaña Responsables para asignarlos aquí.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {activeResponsibles.map((resp) => {
                        const checked = socRespIds.includes(resp.id);
                        return (
                          <button
                            key={resp.id}
                            type="button"
                            onClick={() => toggleSocResponsible(resp.id)}
                            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                              checked
                                ? 'bg-emerald-50/80 border-emerald-600 text-emerald-950'
                                : 'bg-white border-stone-200 text-slate-700 hover:border-stone-300'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-bold truncate">{resp.nombre}</div>
                              <div className="text-[10px] font-mono text-slate-500 truncate">
                                {resp.email || 'Sin correo'}
                              </div>
                            </div>
                            <span
                              className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                                checked
                                  ? 'bg-emerald-700 border-emerald-700 text-white'
                                  : 'border-stone-300 bg-white'
                              }`}
                            >
                              {checked && <Check className="w-3 h-3" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {/* Per-Society Destinatarios Picker (Strictly people created in Destinatarios) */}
                  <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-700 inline-flex items-center gap-1.5">
                        <Bell className="w-3.5 h-3.5 text-emerald-700" />
                        <span>
                          A quién notificar al cumplir actividades en esta sociedad ({socNotificarA.length} seleccionado(s))
                        </span>
                      </span>
                      {activeNotificationRecipients.length > 0 && (
                        <div className="flex items-center gap-2 text-[11px] font-semibold">
                          <button
                            type="button"
                            onClick={() =>
                              setSocNotificarA(
                                activeNotificationRecipients.map((r) => normalizeEmail(r.email))
                              )
                            }
                            className="text-emerald-700 hover:underline cursor-pointer"
                          >
                            Todos
                          </button>
                          <span className="text-slate-300">·</span>
                          <button
                            type="button"
                            onClick={() => setSocNotificarA([])}
                            className="text-slate-500 hover:text-slate-800 hover:underline cursor-pointer"
                          >
                            Limpiar
                          </button>
                        </div>
                      )}
                    </div>

                    {activeNotificationRecipients.length === 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <span>
                          No hay destinatarios creados aún. Crea las personas en la pestaña Destinatarios para asignarlas aquí.
                        </span>
                        <button
                          type="button"
                          onClick={() => setSubTab('destinatarios')}
                          className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
                        >
                          Ir a Destinatarios →
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {activeNotificationRecipients.map((rec) => {
                          const em = normalizeEmail(rec.email);
                          const checked = socNotificarA.includes(em);
                          return (
                            <button
                              key={rec.id}
                              type="button"
                              onClick={() => toggleSocNotificarEmail(em)}
                              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                                checked
                                  ? 'bg-zinc-900 border-zinc-900 text-white'
                                  : 'bg-white border-stone-200 text-slate-700 hover:border-emerald-600/50'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-bold truncate">{rec.nombre}</div>
                                <div
                                  className={`text-[10px] font-mono truncate ${
                                    checked ? 'text-emerald-200' : 'text-slate-500'
                                  }`}
                                >
                                  {em}
                                </div>
                              </div>
                              <span
                                className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                                  checked
                                    ? 'bg-emerald-600 border-emerald-500 text-white'
                                    : 'border-stone-300 bg-white'
                                }`}
                              >
                                {checked && <Check className="w-3 h-3" />}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </form>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs min-w-[820px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-3">Código</th>
                    <th className="px-3 py-3">Nombre</th>
                    <th className="px-3 py-3">País (Feriados)</th>
                    <th className="px-3 py-3">Responsables</th>
                    <th className="px-3 py-3">Notifica a (Destinatarios)</th>
                    <th className="px-3 py-3">Estado</th>
                    {canEdit && <th className="px-4 py-3 text-right">Acciones</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {data.societies.map((soc) => {
                    const assignedNames = normalizeResponsibleIds(soc.responsablesIds)
                      .map((id) => respById.get(id)?.nombre)
                      .filter(Boolean) as string[];
                    const socNotifyLabels = (soc.notificarA || [])
                      .map((raw) => {
                        const em = normalizeEmail(raw);
                        return recipientNameByEmail.get(em) || em;
                      })
                      .filter(Boolean);
                    const socCountry = normalizeActivityCountry(soc.pais);
                    const periodHolidays = getCountryHolidaysForPeriod(
                      duePeriodKey,
                      socCountry
                    );
                    return (
                      <tr key={soc.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-bold text-slate-900">{soc.codigo}</td>
                        <td className="px-3 py-3 text-slate-700">{soc.nombre}</td>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-zinc-900">{socCountry}</div>
                          <div className="text-[10px] text-slate-500">
                            {periodHolidays.length > 0
                              ? `${periodHolidays.length} feriado(s) en ${formatPeriodLabel(
                                  duePeriodKey
                                )}`
                              : `Sin feriados en ${formatPeriodLabel(duePeriodKey)}`}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-slate-700">
                          {assignedNames.length > 0 ? (
                            <span className="font-medium">{assignedNames.join(', ')}</span>
                          ) : (
                            <span className="text-slate-400">Sin asignar</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-slate-700 max-w-[230px]">
                          {socNotifyLabels.length > 0 ? (
                            <span className="font-medium text-emerald-900">
                              {socNotifyLabels.join(', ')}
                            </span>
                          ) : (
                            <span className="text-slate-400">Sin destinatarios</span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() =>
                              onUpdateWorkspace((prev) => ({
                                ...prev,
                                societies: prev.societies.map((s) =>
                                  s.id === soc.id ? { ...s, activa: !s.activa } : s
                                ),
                              }))
                            }
                            className={`font-semibold cursor-pointer ${
                              soc.activa ? 'text-emerald-700' : 'text-slate-400'
                            }`}
                          >
                            {soc.activa ? 'Visible' : 'Oculta'}
                          </button>
                        </td>
                        {canEdit && (
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => startEditSociety(soc)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 rounded-lg cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Editar</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: RESPONSABLES (SOCIETY-FIRST MULTI-SELECT SHOWING EMPRESAS) */}
      {subTab === 'responsables' && (
        <section className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200/90 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-extrabold text-slate-900">
                {editingRespId ? `Editar Responsable (${respNombre})` : 'Directorio de Responsables'}
              </h3>
              <div className="flex items-center gap-2">
                {canEdit && onOpenBulkImport && !editingRespId && (
                  <button
                    type="button"
                    onClick={onOpenBulkImport}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-900 bg-white hover:bg-emerald-50 border border-stone-300 hover:border-emerald-500 rounded-xl whitespace-nowrap cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Carga Masiva</span>
                  </button>
                )}
                {editingRespId && (
                  <button
                    type="button"
                    onClick={resetResponsibleForm}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Cancelar edición
                  </button>
                )}
              </div>
            </div>

            {canEdit && (
              <form
                onSubmit={handleSaveResponsible}
                className="space-y-4 pt-2 border-t border-slate-100"
              >
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <input
                    type="text"
                    required
                    value={respNombre}
                    onChange={(e) => setRespNombre(e.target.value)}
                    placeholder="Nombre completo *"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  />
                  <input
                    type="email"
                    required
                    value={respEmail}
                    onChange={(e) => setRespEmail(e.target.value)}
                    placeholder="correo@premexcorp.com *"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 font-mono"
                  />
                  <input
                    type="text"
                    value={respCargo}
                    onChange={(e) => setRespCargo(e.target.value)}
                    placeholder="Cargo"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl cursor-pointer"
                  >
                    {editingRespId ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    <span>{editingRespId ? 'Guardar' : 'Agregar'}</span>
                  </button>
                </div>

                {/* Easy Multi-Select Grid of EMPRESAS (Societies) */}
                <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-700">
                      Empresas asignadas ({respSocietyCodes.length} seleccionada(s))
                    </span>
                    <div className="flex items-center gap-2 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setRespSocietyCodes(activeSocieties.map((s) => s.codigo))}
                        className="text-emerald-700 hover:underline cursor-pointer"
                      >
                        Todas
                      </button>
                      <span className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => setRespSocietyCodes([])}
                        className="text-slate-500 hover:text-slate-800 hover:underline cursor-pointer"
                      >
                        Limpiar
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                    {activeSocieties.map((soc) => {
                      const checked = respSocietyCodes.includes(soc.codigo);
                      return (
                        <button
                          key={soc.id}
                          type="button"
                          onClick={() => toggleRespSocietyCode(soc.codigo)}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                            checked
                              ? 'bg-emerald-50/80 border-emerald-600 text-emerald-950'
                              : 'bg-white border-stone-200 text-slate-700 hover:border-stone-300'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Building2
                              className={`w-3.5 h-3.5 shrink-0 ${
                                checked ? 'text-emerald-700' : 'text-slate-400'
                              }`}
                            />
                            <span className="text-xs font-bold truncate">{soc.codigo}</span>
                          </div>
                          <span
                            className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                              checked
                                ? 'bg-emerald-700 border-emerald-700 text-white'
                                : 'border-stone-300 bg-white'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </form>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs min-w-[780px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-3">Responsable</th>
                    <th className="px-3 py-3">Correo</th>
                    <th className="px-3 py-3">Empresas</th>
                    <th className="px-3 py-3">Permiso Ajustes</th>
                    <th className="px-3 py-3">Catálogo</th>
                    {canEdit && <th className="px-4 py-3 text-right">Acciones</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {data.responsibles.map((r) => {
                    const socCodes = data.societies
                      .filter((s) => normalizeResponsibleIds(s.responsablesIds).includes(r.id))
                      .map((s) => s.codigo);
                    const permRec = r.email
                      ? suitePermissionByEmail.get(normalizeEmail(r.email))
                      : undefined;
                    const hasActividadesPerm = Boolean(
                      permRec &&
                        permRec.active &&
                        (permRec.role === 'admin' || permRec.allowedModules.includes('actividades'))
                    );
                    const isModuleAdmin = Boolean(
                      permRec &&
                        permRec.active &&
                        permRec.role !== 'consulta' &&
                        permRec.allowedModules.includes('actividades') &&
                        permRec.moduleCompanyAccess?.actividades?.isModuleAdmin === true
                    );
                    return (
                      <tr key={r.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">{r.nombre}</div>
                          {r.cargo && <div className="text-[11px] text-slate-500">{r.cargo}</div>}
                        </td>
                        <td className="px-3 py-3 font-mono text-slate-700">{r.email || '—'}</td>
                        <td className="px-3 py-3 text-slate-700">
                          {socCodes.length > 0 ? (
                            <span className="font-medium">{socCodes.join(', ')}</span>
                          ) : (
                            <span className="text-slate-400">Sin asignar</span>
                          )}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          {!r.email || !r.email.includes('@') ? (
                            <span className="text-slate-400">Sin correo</span>
                          ) : permRec?.role === 'admin' ? (
                            <span className="font-semibold text-emerald-700">Admin</span>
                          ) : isModuleAdmin ? (
                            <span className="font-semibold text-emerald-700">Admin Actividades</span>
                          ) : hasActividadesPerm ? (
                            <span className="font-semibold text-emerald-700">Habilitado</span>
                          ) : permRec && !permRec.active ? (
                            <span className="font-semibold text-rose-600">Inactivo en Ajustes</span>
                          ) : (
                            <span className="font-semibold text-amber-700">Sin permiso en Ajustes</span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() =>
                              onUpdateWorkspace((prev) => ({
                                ...prev,
                                responsibles: prev.responsibles.map((item) =>
                                  item.id === r.id ? { ...item, activo: !item.activo } : item
                                ),
                              }))
                            }
                            className={`font-semibold cursor-pointer ${
                              r.activo ? 'text-emerald-700' : 'text-slate-400'
                            }`}
                          >
                            {r.activo ? 'Activo' : 'Inactivo'}
                          </button>
                        </td>
                        {canEdit && (
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => startEditResponsible(r)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 rounded-lg cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Editar</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* TAB 4: DESTINATARIOS DE NOTIFICACIÓN POR SOCIEDAD */}
      {subTab === 'destinatarios' && (
        <section className="space-y-4">
          <div className="bg-white rounded-2xl border border-stone-200/90 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  {editingNotifId
                    ? `Editar Destinatario (${notifNombre})`
                    : 'Destinatarios y Ventana de Alerta'}
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Personas que reciben la notificación por Gmail cuando se cumplen actividades en sus sociedades asignadas.
                </p>
              </div>

              <div className="flex items-center gap-3">
                {editingNotifId && (
                  <button
                    type="button"
                    onClick={resetRecipientForm}
                    className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Cancelar edición
                  </button>
                )}
                <label className="inline-flex items-center gap-2.5 text-xs font-semibold text-slate-700">
                  <span>Días previos de alerta</span>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    disabled={!canEdit}
                    value={data.subtleReminderDaysBefore}
                    onChange={(e) =>
                      onUpdateWorkspace((prev) => ({
                        ...prev,
                        subtleReminderDaysBefore: Math.min(
                          30,
                          Math.max(0, Math.round(Number(e.target.value) || 0))
                        ),
                      }))
                    }
                    className="w-16 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-center tabular-nums text-slate-900"
                  />
                </label>
              </div>
            </div>

            {canEdit && (
              <form onSubmit={handleSaveRecipient} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    required
                    value={notifNombre}
                    onChange={(e) => setNotifNombre(e.target.value)}
                    placeholder="Nombre del destinatario *"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  />
                  <input
                    type="email"
                    required
                    value={notifEmail}
                    onChange={(e) => setNotifEmail(e.target.value)}
                    placeholder="correo@premexcorp.com *"
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 font-mono"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-zinc-900 hover:bg-emerald-700 rounded-xl cursor-pointer"
                  >
                    {editingNotifId ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {editingNotifId ? 'Guardar destinatario' : 'Agregar destinatario'}
                    </span>
                  </button>
                </div>

                <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-700">
                      Sociedades que notifica a este destinatario ({notifSocietyCodes.length} seleccionada(s))
                    </span>
                    <div className="flex items-center gap-2 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setNotifSocietyCodes(activeSocieties.map((s) => s.codigo))}
                        className="text-emerald-700 hover:underline cursor-pointer"
                      >
                        Todas
                      </button>
                      <span className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => setNotifSocietyCodes([])}
                        className="text-slate-500 hover:text-slate-800 hover:underline cursor-pointer"
                      >
                        Limpiar
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                    {activeSocieties.map((soc) => {
                      const checked = notifSocietyCodes.includes(soc.codigo);
                      return (
                        <button
                          key={soc.id}
                          type="button"
                          onClick={() => toggleNotifSocietyCode(soc.codigo)}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                            checked
                              ? 'bg-emerald-50/80 border-emerald-600 text-emerald-950'
                              : 'bg-white border-stone-200 text-slate-700 hover:border-stone-300'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Building2
                              className={`w-3.5 h-3.5 shrink-0 ${
                                checked ? 'text-emerald-700' : 'text-slate-400'
                              }`}
                            />
                            <span className="text-xs font-bold truncate">{soc.codigo}</span>
                          </div>
                          <span
                            className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${
                              checked
                                ? 'bg-emerald-700 border-emerald-700 text-white'
                                : 'border-stone-300 bg-white'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </form>
            )}

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-xs min-w-[700px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-2.5">Nombre</th>
                    <th className="px-3 py-2.5">Correo</th>
                    <th className="px-3 py-2.5">Sociedades asignadas</th>
                    <th className="px-3 py-2.5">Estado</th>
                    {canEdit && <th className="px-4 py-2.5 text-right">Acciones</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {data.notificationRecipients.length === 0 ? (
                    <tr>
                      <td
                        colSpan={canEdit ? 5 : 4}
                        className="px-4 py-6 text-center text-slate-500"
                      >
                        Sin destinatarios agregados. Agrega aquí a quienes se notificará cuando se cumplan actividades.
                      </td>
                    </tr>
                  ) : (
                    data.notificationRecipients.map((rec) => {
                      const recNorm = normalizeEmail(rec.email);
                      const recSocieties = data.societies
                        .filter((s) =>
                          (s.notificarA || []).some((em) => normalizeEmail(em) === recNorm)
                        )
                        .map((s) => s.codigo);
                      return (
                        <tr key={rec.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-bold text-slate-900">{rec.nombre}</td>
                          <td className="px-3 py-2.5 font-mono text-slate-700">{rec.email}</td>
                          <td className="px-3 py-2.5 text-slate-700">
                            {recSocieties.length > 0 ? (
                              <span className="font-medium text-emerald-900">
                                {recSocieties.join(', ')}
                              </span>
                            ) : (
                              <span className="text-slate-400">Sin sociedades asignadas</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              disabled={!canEdit}
                              onClick={() =>
                                onUpdateWorkspace((prev) => ({
                                  ...prev,
                                  notificationRecipients: prev.notificationRecipients.map((item) =>
                                    item.id === rec.id ? { ...item, activo: !item.activo } : item
                                  ),
                                }))
                              }
                              className={`font-semibold cursor-pointer ${
                                rec.activo ? 'text-emerald-700' : 'text-slate-400'
                              }`}
                            >
                              {rec.activo ? 'Activo' : 'Pausado'}
                            </button>
                          </td>
                          {canEdit && (
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => startEditRecipient(rec)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 rounded-lg cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>Editar</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateWorkspace((prev) => ({
                                      ...prev,
                                      notificationRecipients: prev.notificationRecipients.filter(
                                        (item) => item.id !== rec.id
                                      ),
                                      societies: prev.societies.map((soc) => {
                                        const cleaned = (soc.notificarA || []).filter(
                                          (em) => normalizeEmail(em) !== recNorm
                                        );
                                        return {
                                          ...soc,
                                          notificarA: cleaned.length > 0 ? cleaned : undefined,
                                        };
                                      }),
                                    }))
                                  }
                                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                                  title="Quitar destinatario"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
