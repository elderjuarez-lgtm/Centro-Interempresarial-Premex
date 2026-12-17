import * as XLSX from 'xlsx';
import {
  ActivityExecutionRecord,
  ActivityGoogleTaskLink,
  ActivityNotificationRecipient,
  ActivityPeriodicity,
  ActivityResponsible,
  ActivitySociety,
  ActivityTemplate,
  ActivitiesWorkspaceData,
  EffectivePermissions,
  UserPermissionRecord,
} from '../types';
import { normalizeEmail } from './permissions';
import {
  BusinessDayResolution,
  getNextMonthPeriodKey,
  normalizeActivityCountry,
  resolveBusinessDayDateForPeriod,
} from './countryHolidays';

export const DEFAULT_START_PERIOD = '2026-11';
/** Día 20 de su mismo mes para habilitar el periodo (ej. Diciembre se activa el 20 de Diciembre) */
export const AUTO_ACTIVATION_DAY = 20;
export const GROUPED_SOCIETY_CODE = 'CONSOLIDADO';
export const CLOSURE_ACTIVITY_ID = '__CLOSURE_CONFIRMATION__';
export const CLOSURE_SOCIETY_CODE = 'CIERRE';
export const AUTO_TASKS_OPTIN_ACTIVITY_ID = '__AUTO_TASKS_OPTIN__';
export const PERIOD_DISPATCH_ACTIVITY_ID = '__PERIOD_ACTIVATION_DISPATCH__';

export const ACTIVITY_PERIODICITY_OPTIONS: { value: ActivityPeriodicity; label: string }[] = [
  { value: 'MENSUAL', label: 'Mensual' },
  { value: 'TRIMESTRAL', label: 'Trimestral' },
  { value: 'SEMESTRAL', label: 'Semestral' },
  { value: 'SEMANAL', label: 'Semanal' },
  { value: 'ANUAL', label: 'Anual' },
];

export const MONTHS_SHORT_ES = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
];

export const ALL_YEAR_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

export const getDefaultApplicableMonths = (periodicidad: ActivityPeriodicity): number[] => {
  switch (periodicidad) {
    case 'TRIMESTRAL':
      return [3, 6, 9, 12];
    case 'SEMESTRAL':
      return [6, 12];
    case 'ANUAL':
      return [12];
    case 'MENSUAL':
    case 'SEMANAL':
    default:
      return [...ALL_YEAR_MONTHS];
  }
};

export const normalizeApplicableMonths = (
  raw: unknown,
  periodicidad: ActivityPeriodicity
): number[] | undefined => {
  if (periodicidad === 'MENSUAL' || periodicidad === 'SEMANAL') {
    return undefined;
  }
  if (!Array.isArray(raw)) return undefined;
  const clean = Array.from(
    new Set(
      raw
        .map((m) => Math.round(Number(m)))
        .filter((m) => Number.isInteger(m) && m >= 1 && m <= 12)
    )
  ).sort((a, b) => a - b);
  return clean.length > 0 ? clean : undefined;
};

export const getEffectiveApplicableMonths = (
  activity: Pick<ActivityTemplate, 'periodicidad' | 'mesesAplicables'>
): number[] => {
  if (activity.periodicidad === 'MENSUAL' || activity.periodicidad === 'SEMANAL') {
    return ALL_YEAR_MONTHS;
  }
  const normalized = normalizeApplicableMonths(activity.mesesAplicables, activity.periodicidad);
  return normalized && normalized.length > 0
    ? normalized
    : getDefaultApplicableMonths(activity.periodicidad);
};

export const getMonthNumberFromPeriodKey = (periodKey: string): number | null => {
  const match = /^\d{4}-(\d{2})$/.exec(String(periodKey || '').trim());
  if (!match) return null;
  const m = Number(match[1]);
  return m >= 1 && m <= 12 ? m : null;
};

export const doesActivityApplyToPeriod = (
  activity: Pick<ActivityTemplate, 'periodicidad' | 'mesesAplicables'>,
  periodKey: string
): boolean => {
  if (activity.periodicidad === 'MENSUAL' || activity.periodicidad === 'SEMANAL') {
    return true;
  }
  const monthNum = getMonthNumberFromPeriodKey(periodKey);
  if (!monthNum) return true;
  return getEffectiveApplicableMonths(activity).includes(monthNum);
};

export const formatApplicableMonthsSummary = (
  activity: Pick<ActivityTemplate, 'periodicidad' | 'mesesAplicables'>,
  includeDueMonths = false
): string => {
  if (activity.periodicidad === 'MENSUAL') {
    return includeDueMonths ? 'Todos los meses (vence mes sig.)' : 'Cada mes';
  }
  if (activity.periodicidad === 'SEMANAL') {
    return includeDueMonths ? 'Semanal · todos los meses' : 'Semanal';
  }
  const months = getEffectiveApplicableMonths(activity);
  const closeNames = months.map((m) => MONTHS_SHORT_ES[m - 1]).join(' · ');
  if (!includeDueMonths) return closeNames;
  const dueNames = months.map((m) => MONTHS_SHORT_ES[m % 12]).join(' · ');
  return `${closeNames} (vence ${dueNames})`;
};

export const formatBusinessDayLabel = (diaSugerido: number, compact = false): string => {
  const n = Math.round(Number(diaSugerido));
  if (n === 0) {
    return compact ? 'Día 0 · Mismo mes' : 'Día 0 (Últ. hábil mismo mes)';
  }
  if (n >= 31) {
    return compact ? 'Último hábil' : 'Último día hábil';
  }
  return compact ? `Hábil #${n}` : `Día hábil #${n}`;
};

/**
 * Normalizes a legacy single responsibleId string or string[] into a deduplicated string[].
 */
export const normalizeResponsibleIds = (raw: unknown): string[] => {
  if (!raw) return [];
  if (typeof raw === 'string') {
    const clean = raw.trim();
    return clean ? [clean] : [];
  }
  if (Array.isArray(raw)) {
    const out: string[] = [];
    const seen = new Set<string>();
    raw.forEach((item) => {
      const clean = String(item || '').trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    });
    return out;
  }
  return [];
};

export const normalizeActivityTemplate = (template: ActivityTemplate): ActivityTemplate => {
  const cleanMap: Record<string, string[]> = {};
  if (template.responsablesPorSociedad && typeof template.responsablesPorSociedad === 'object') {
    Object.entries(template.responsablesPorSociedad).forEach(([socCode, val]) => {
      const cleanSoc = String(socCode || '').trim().toUpperCase();
      const ids = normalizeResponsibleIds(val);
      if (cleanSoc && ids.length > 0) {
        cleanMap[cleanSoc] = ids;
      }
    });
  }
  const normalizedMonths = normalizeApplicableMonths(
    template.mesesAplicables,
    template.periodicidad
  );
  return {
    ...template,
    responsablesPorSociedad: cleanMap,
    ...(normalizedMonths ? { mesesAplicables: normalizedMonths } : {}),
    ...(typeof template.aplicarATodosResponsables === 'boolean'
      ? { aplicarATodosResponsables: template.aplicarATodosResponsables }
      : {}),
    ...(typeof template.esProcesoAgrupado === 'boolean'
      ? { esProcesoAgrupado: template.esProcesoAgrupado }
      : {}),
  };
};

export const normalizeActivitySociety = (society: ActivitySociety): ActivitySociety => ({
  ...society,
  codigo: String(society.codigo || society.nombre || '').trim().toUpperCase(),
  nombre: String(society.nombre || society.codigo || '').trim(),
  pais: normalizeActivityCountry(society.pais),
  responsablesIds: normalizeResponsibleIds(society.responsablesIds),
  activa: society.activa !== false,
});

export const INITIAL_ACTIVITY_SOCIETIES: ActivitySociety[] = [
  {
    id: 'soc-premex',
    codigo: 'PREMEX',
    nombre: 'PREMEX',
    pais: 'Colombia',
    responsablesIds: ['resp-diana', 'resp-ana'],
    activa: true,
  },
  {
    id: 'soc-adiquim',
    codigo: 'ADIQUIM',
    nombre: 'ADIQUIM',
    pais: 'Colombia',
    responsablesIds: ['resp-alejandro', 'resp-diana', 'resp-ana'],
    activa: true,
  },
  {
    id: 'soc-nutreo',
    codigo: 'NUTREO',
    nombre: 'NUTREO',
    pais: 'Colombia',
    responsablesIds: ['resp-kelly', 'resp-ana'],
    activa: true,
  },
  {
    id: 'soc-alura',
    codigo: 'ALURA',
    nombre: 'ALURA',
    pais: 'Colombia',
    responsablesIds: ['resp-ana'],
    activa: true,
  },
  {
    id: 'soc-asimetrix',
    codigo: 'ASIMETRIX',
    nombre: 'ASIMETRIX',
    pais: 'Colombia',
    responsablesIds: ['resp-kelly', 'resp-diana', 'resp-ana'],
    activa: true,
  },
  {
    id: 'soc-prizma',
    codigo: 'PRIZMA',
    nombre: 'PRIZMA',
    pais: 'Colombia',
    responsablesIds: ['resp-kelly', 'resp-diana', 'resp-ana'],
    activa: true,
  },
  {
    id: 'soc-mesage',
    codigo: 'MESAGE',
    nombre: 'MESAGE',
    pais: 'Colombia',
    responsablesIds: ['resp-ana'],
    activa: true,
  },
];

export const INITIAL_ACTIVITY_RESPONSIBLES: ActivityResponsible[] = [
  {
    id: 'resp-diana',
    nombre: 'Diana Rubiano',
    email: 'diana.rubiano@premexcorp.com',
    cargo: 'Analista Contable',
    activo: true,
  },
  {
    id: 'resp-alejandro',
    nombre: 'Alejandro Atheortua',
    email: 'alejandro.atheortua@premexcorp.com',
    cargo: 'Analista Contable',
    activo: true,
  },
  {
    id: 'resp-kelly',
    nombre: 'Kelly Marín',
    email: 'kelly.marin@premexcorp.com',
    cargo: 'Analista Contable',
    activo: true,
  },
  {
    id: 'resp-ana',
    nombre: 'Ana Isabel Uribe',
    email: 'ana.isabel.uribe@premexcorp.com',
    cargo: 'Analista Tesorería y Contabilidad',
    activo: true,
  },
];

export const INITIAL_ACTIVITY_TEMPLATES: ActivityTemplate[] = [
  {
    id: 'act-01',
    nombre: 'DIFERENCIA EN CAMBIO PROVISIONADO',
    periodicidad: 'MENSUAL',
    diaSugerido: 5,
    descripcion: '',
    responsablesPorSociedad: {
      PREMEX: ['resp-diana'],
    },
    activa: true,
  },
  {
    id: 'act-02',
    nombre: 'INVENTARIO EN TRANSITO',
    periodicidad: 'MENSUAL',
    diaSugerido: 6,
    descripcion: '',
    responsablesPorSociedad: {
      PREMEX: ['resp-diana'],
      ADIQUIM: ['resp-alejandro'],
      NUTREO: ['resp-kelly'],
      ALURA: ['resp-ana'],
      ASIMETRIX: ['resp-kelly'],
      PRIZMA: ['resp-kelly'],
    },
    activa: true,
  },
  {
    id: 'act-03',
    nombre: 'DIFERENCIA EN CAMBIO CAJAS EN ME',
    periodicidad: 'MENSUAL',
    diaSugerido: 7,
    descripcion: '',
    responsablesPorSociedad: {
      PREMEX: ['resp-diana'],
      ADIQUIM: ['resp-alejandro'],
      NUTREO: ['resp-kelly'],
      ALURA: ['resp-ana'],
      ASIMETRIX: ['resp-kelly'],
      PRIZMA: ['resp-kelly'],
    },
    activa: true,
  },
  {
    id: 'act-04',
    nombre: 'EJECUCIÓN DEPRECIACIÓN',
    periodicidad: 'MENSUAL',
    diaSugerido: 8,
    descripcion: '',
    responsablesPorSociedad: {
      PREMEX: ['resp-diana'],
      ADIQUIM: ['resp-diana'],
      NUTREO: ['resp-ana'],
      ASIMETRIX: ['resp-diana'],
      PRIZMA: ['resp-diana'],
    },
    activa: true,
  },
  {
    id: 'act-05',
    nombre: 'EJECUCIÓN AMORTIZACIÓN DIFERIDOS',
    periodicidad: 'MENSUAL',
    diaSugerido: 9,
    descripcion: '',
    responsablesPorSociedad: {
      PREMEX: ['resp-diana'],
      ADIQUIM: ['resp-alejandro'],
    },
    activa: true,
  },
  {
    id: 'act-06',
    nombre: 'CONCILIACIÓN BANCARIA',
    periodicidad: 'MENSUAL',
    diaSugerido: 10,
    descripcion: '',
    responsablesPorSociedad: {
      PREMEX: ['resp-ana'],
      ADIQUIM: ['resp-ana'],
      NUTREO: ['resp-ana'],
      ALURA: ['resp-ana'],
      ASIMETRIX: ['resp-ana'],
      PRIZMA: ['resp-ana'],
      MESAGE: ['resp-ana'],
    },
    activa: true,
  },
  {
    id: 'act-07',
    nombre: 'GESTIÓN ANTICIPOS',
    periodicidad: 'TRIMESTRAL',
    diaSugerido: 15,
    descripcion: '',
    responsablesPorSociedad: {},
    activa: true,
  },
  {
    id: 'act-08',
    nombre: 'CONCILIACIÓN PRESTAMOS EMPLEADOS',
    periodicidad: 'TRIMESTRAL',
    diaSugerido: 15,
    descripcion: '',
    responsablesPorSociedad: {},
    activa: true,
  },
  {
    id: 'act-09',
    nombre: 'CONCILIACIÓN CUENTA 2370',
    periodicidad: 'MENSUAL',
    diaSugerido: 12,
    descripcion: '',
    responsablesPorSociedad: {},
    activa: true,
  },
  {
    id: 'act-10',
    nombre: 'CONCILIACIÓN CONSOLIDADOS DE NÓMINA (CUENTA 25)',
    periodicidad: 'TRIMESTRAL',
    diaSugerido: 18,
    descripcion: '',
    responsablesPorSociedad: {},
    activa: true,
  },
  {
    id: 'act-11',
    nombre: 'CONCILIACIÓN MODULO INVENTARIOS - CONTABILIDAD',
    periodicidad: 'TRIMESTRAL',
    diaSugerido: 20,
    descripcion: '',
    responsablesPorSociedad: {},
    activa: true,
  },
  {
    id: 'act-12',
    nombre: 'CONCILIACIÓN MODULO ACTIVOS FIJOS - CONTABILIDAD',
    periodicidad: 'MENSUAL',
    diaSugerido: 14,
    descripcion: '',
    responsablesPorSociedad: {},
    activa: true,
  },
];

export const INITIAL_ACTIVITY_NOTIFICATION_RECIPIENTS: ActivityNotificationRecipient[] = [];

const MONTHS_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

export const getCurrentPeriodKey = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const current = `${y}-${m}`;
  return current < DEFAULT_START_PERIOD ? DEFAULT_START_PERIOD : current;
};

export const formatPeriodLabel = (periodKey: string): string => {
  const match = /^(\d{4})-(\d{2})$/.exec(String(periodKey || '').trim());
  if (!match) return periodKey || 'Periodo actual';
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return periodKey;
  return `${MONTHS_ES[monthIdx]} ${year}`;
};

export interface RecentPeriodOption {
  key: string;
  label: string;
  isActive: boolean;
  activationDateIso: string;
}

export interface PeriodActivationStatus {
  isActive: boolean;
  isInitialPeriod: boolean;
  activationDateIso: string;
  daysUntilActivation: number;
  statusLabel: string;
}

/**
 * Evaluates the same-month Day-20 period activation rule:
 * - Noviembre 2026 (`DEFAULT_START_PERIOD`) is the initial baseline period and is always active.
 * - Each subsequent period `YYYY-MM` activates automatically on day 20 of that SAME month
 *   (e.g. Diciembre `2026-12` activates on `2026-12-20`) with regular deadlines in the next month,
 *   while `diaSugerido === 0` sets the deadline on the last business day of the same enabled month.
 */
export const getPeriodActivationStatus = (
  periodKey: string,
  referenceDate: Date = new Date()
): PeriodActivationStatus => {
  const cleanKey = /^\d{4}-\d{2}$/.test(String(periodKey || '').trim())
    ? String(periodKey).trim()
    : DEFAULT_START_PERIOD;

  if (cleanKey <= DEFAULT_START_PERIOD) {
    return {
      isActive: true,
      isInitialPeriod: true,
      activationDateIso: `${DEFAULT_START_PERIOD}-01`,
      daysUntilActivation: 0,
      statusLabel: `Periodo inicial activo · cada nuevo mes se habilita el día ${AUTO_ACTIVATION_DAY} de su mismo mes`,
    };
  }

  const activationDateIso = `${cleanKey}-${String(AUTO_ACTIVATION_DAY).padStart(2, '0')}`;
  const todayYmd = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(
    2,
    '0'
  )}-${String(referenceDate.getDate()).padStart(2, '0')}`;
  const todayDt = new Date(`${todayYmd}T00:00:00`);
  const actDt = new Date(`${activationDateIso}T00:00:00`);
  const diffDays = Number.isNaN(actDt.getTime())
    ? 0
    : Math.round((actDt.getTime() - todayDt.getTime()) / (1000 * 60 * 60 * 24));
  const isActive = diffDays <= 0;

  return {
    isActive,
    isInitialPeriod: false,
    activationDateIso,
    daysUntilActivation: Math.max(0, diffDays),
    statusLabel: isActive
      ? `Habilitado automáticamente desde el ${formatShortDateEs(activationDateIso)}`
      : `Se habilita el ${formatShortDateEs(activationDateIso)} (en ${diffDays} ${
          diffDays === 1 ? 'día' : 'días'
        })`,
  };
};

export const buildRecentPeriodOptions = (
  selectedPeriodKey?: string,
  referenceDate: Date = new Date()
): RecentPeriodOption[] => {
  const startMatch = /^(\d{4})-(\d{2})$/.exec(DEFAULT_START_PERIOD);
  const startYear = startMatch ? Number(startMatch[1]) : 2026;
  const startMonth = startMatch ? Number(startMatch[2]) - 1 : 10; // Nov 2026

  const options: RecentPeriodOption[] = [];
  const seen = new Set<string>();

  // Always start from Noviembre 2026 forward (18 months)
  for (let offset = 0; offset < 18; offset++) {
    const d = new Date(startYear, startMonth + offset, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const act = getPeriodActivationStatus(key, referenceDate);
    seen.add(key);
    options.push({
      key,
      label: formatPeriodLabel(key),
      isActive: act.isActive,
      activationDateIso: act.activationDateIso,
    });
  }

  if (selectedPeriodKey && /^\d{4}-\d{2}$/.test(selectedPeriodKey) && !seen.has(selectedPeriodKey)) {
    const act = getPeriodActivationStatus(selectedPeriodKey, referenceDate);
    options.push({
      key: selectedPeriodKey,
      label: formatPeriodLabel(selectedPeriodKey),
      isActive: act.isActive,
      activationDateIso: act.activationDateIso,
    });
    options.sort((a, b) => a.key.localeCompare(b.key));
  }

  return options;
};

export const getAllActivePeriodOptions = (
  selectedPeriodKey?: string,
  referenceDate: Date = new Date()
): RecentPeriodOption[] =>
  buildRecentPeriodOptions(selectedPeriodKey, referenceDate).filter((o) => o.isActive);

export const getLatestAutoActivatedPeriod = (
  referenceDate: Date = new Date()
): RecentPeriodOption | null => {
  const active = getAllActivePeriodOptions(undefined, referenceDate);
  if (active.length === 0) return null;
  return active[active.length - 1];
};

export const makeExecutionId = (
  periodKey: string,
  activityId: string,
  societyCode: string
): string => `${periodKey}__${activityId}__${societyCode}`;

export const makeClosureExecutionId = (periodKey: string, userEmail: string): string =>
  `closure__${periodKey}__${emailToTaskMapKey(userEmail) || 'general'}`;

export const makeAutoTasksOptInExecutionId = (userEmail: string): string =>
  `gtask_optin__${emailToTaskMapKey(userEmail) || 'general'}`;

export const makePeriodDispatchExecutionId = (periodKey: string): string =>
  `dispatch__${periodKey}`;

export const isClosureExecutionId = (executionId?: string | null): boolean =>
  String(executionId || '').startsWith('closure__');

export const isSystemMetaExecutionId = (executionId?: string | null): boolean => {
  const raw = String(executionId || '');
  return (
    raw.startsWith('closure__') ||
    raw.startsWith('gtask_optin__') ||
    raw.startsWith('dispatch__')
  );
};

/**
 * Computes the N-th business day (`día hábil`) date for closing `periodKey` (YYYY-MM).
 * - If `diaSugerido === 0`: resolves to the LAST business day of the SAME enabled month (`periodKey`).
 * - If `diaSugerido >= 1`: counts business days in the FOLLOWING month (`getNextMonthPeriodKey(periodKey)`),
 *   excluding Saturdays, Sundays, and official public holidays of the company's country.
 */
export const computeBusinessDayDetailsForPeriod = (
  periodKey: string,
  diaSugerido: number,
  country?: string | null
): BusinessDayResolution => {
  const numericDay = Math.round(Number(diaSugerido));
  if (numericDay === 0) {
    const sameMonthResolution = resolveBusinessDayDateForPeriod(periodKey, 31, country);
    return {
      ...sameMonthResolution,
      requestedBusinessDay: 0,
    };
  }
  const duePeriodKey = getNextMonthPeriodKey(periodKey);
  return resolveBusinessDayDateForPeriod(duePeriodKey, numericDay, country);
};

export const computeSuggestedDateForPeriod = (
  periodKey: string,
  diaSugerido: number,
  country?: string | null
): string => computeBusinessDayDetailsForPeriod(periodKey, diaSugerido, country).dateYmd;

export const formatShortDateEs = (isoOrYmd?: string): string => {
  if (!isoOrYmd) return '—';
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoOrYmd.trim());
  if (ymd) {
    return `${ymd[3]}/${ymd[2]}/${ymd[1]}`;
  }
  try {
    return new Date(isoOrYmd).toLocaleDateString('es-CO', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return isoOrYmd;
  }
};

export const formatDateTimeEs = (iso?: string | null): string => {
  if (!iso) return 'Sin registro';
  try {
    return new Date(iso).toLocaleString('es-CO', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch {
    return iso;
  }
};

export type ActivityTrafficLight = 'realizada' | 'vencida' | 'proxima' | 'pendiente';

export const getTodayYmd = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
};

export const diffDaysFromToday = (targetYmd: string): number => {
  const today = new Date(`${getTodayYmd()}T00:00:00`);
  const target = new Date(`${targetYmd}T00:00:00`);
  if (Number.isNaN(target.getTime())) return 0;
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
};

export const getExecutionTrafficLight = (
  exec: Pick<ActivityExecutionRecord, 'estado' | 'fechaSugerida'>,
  subtleReminderDaysBefore = 3
): ActivityTrafficLight => {
  if (exec.estado === 'realizada') return 'realizada';
  const daysLeft = diffDaysFromToday(exec.fechaSugerida);
  if (daysLeft < 0) return 'vencida';
  if (daysLeft <= Math.max(0, subtleReminderDaysBefore)) return 'proxima';
  return 'pendiente';
};

export interface MaterializedActivityAssignment {
  executionId: string;
  periodKey: string;
  activity: ActivityTemplate;
  society: ActivitySociety;
  /** Primary (first) responsible for backward compatibility */
  responsible: ActivityResponsible;
  /** All responsibles assigned to this activity × society cell (1 or more) */
  responsibles: ActivityResponsible[];
  /** Formatted label joining all responsible names */
  responsibleNamesLabel: string;
  execution: ActivityExecutionRecord;
  trafficLight: ActivityTrafficLight;
  daysLeft: number;
  /** True when auto-activated for all responsibles without manual cell assignment */
  isAutoAssignedAll?: boolean;
  /** True when the period has reached or passed the automatic day-20 activation date */
  isPeriodActivated?: boolean;
  /** True when `activity.esProcesoAgrupado` consolidated all applicable societies into 1 single task */
  isGroupedProcess?: boolean;
  /** Original societies covered when `isGroupedProcess` is true */
  groupedSocieties?: ActivitySociety[];
  /** Business day resolution metadata (country, N-th business day, skipped official holidays) */
  businessDayInfo: BusinessDayResolution;
}

export const assignmentIncludesEmail = (
  assignment: MaterializedActivityAssignment,
  userEmail?: string | null
): boolean => {
  const norm = normalizeEmail(userEmail || '');
  if (!norm) return false;
  return assignment.responsibles.some((r) => normalizeEmail(r.email) === norm);
};

export const assignmentIncludesResponsibleId = (
  assignment: MaterializedActivityAssignment,
  responsibleId: string
): boolean => assignment.responsibles.some((r) => r.id === responsibleId);

export const emailToTaskMapKey = (email?: string | null): string => {
  const norm = normalizeEmail(email || '');
  if (!norm) return '';
  return norm.replace(/[^a-z0-9]/g, '_').slice(0, 160);
};

export const getGoogleTaskLinkForEmail = (
  exec: ActivityExecutionRecord,
  userEmail?: string | null
): ActivityGoogleTaskLink | null => {
  const key = emailToTaskMapKey(userEmail);
  if (key && exec.googleTasksByEmail?.[key]?.taskId && exec.googleTasksByEmail?.[key]?.taskListId) {
    return exec.googleTasksByEmail[key];
  }
  const normEmail = normalizeEmail(userEmail || '');
  if (
    exec.googleTaskId &&
    exec.googleTaskListId &&
    (!exec.googleTaskOwnerEmail || normalizeEmail(exec.googleTaskOwnerEmail) === normEmail)
  ) {
    return {
      taskId: exec.googleTaskId,
      taskListId: exec.googleTaskListId,
      syncedAtIso: exec.googleTaskSyncedAtIso || new Date().toISOString(),
    };
  }
  return null;
};

export const hasAnyGoogleTaskLink = (exec: ActivityExecutionRecord): boolean => {
  if (exec.googleTaskId) return true;
  if (exec.googleTasksByEmail && Object.keys(exec.googleTasksByEmail).length > 0) return true;
  return false;
};

export const withUpdatedGoogleTaskLink = (
  exec: ActivityExecutionRecord,
  userEmail: string,
  link: ActivityGoogleTaskLink
): ActivityExecutionRecord => {
  const key = emailToTaskMapKey(userEmail);
  const nextByEmail = {
    ...(exec.googleTasksByEmail || {}),
    ...(key ? { [key]: link } : {}),
  };
  return {
    ...exec,
    googleTaskId: link.taskId,
    googleTaskListId: link.taskListId,
    googleTaskOwnerEmail: normalizeEmail(userEmail) || exec.googleTaskOwnerEmail,
    googleTaskSyncedAtIso: link.syncedAtIso,
    ...(Object.keys(nextByEmail).length > 0 ? { googleTasksByEmail: nextByEmail } : {}),
  };
};

/**
 * Resolves effective responsible IDs for a given activity × society cell.
 * - If `aplicarATodosResponsables` is enabled OR the activity has no manual society assignments,
 *   tasks automatically activate for all active responsibles of the society (or all active
 *   responsibles in the catalog if the society has none) without requiring manual per-cell assignment.
 * - Otherwise uses the explicit multi-user assignment configured for that society.
 */
export const getEffectiveResponsibleIdsForCell = (
  activity: ActivityTemplate,
  society: ActivitySociety,
  allActiveResponsibleIds: string[]
): { ids: string[]; isAutoAssignedAll: boolean } => {
  const explicitIds = normalizeResponsibleIds(activity.responsablesPorSociedad?.[society.codigo]);
  const hasAnyManualAssignment = Object.values(activity.responsablesPorSociedad || {}).some(
    (val) => normalizeResponsibleIds(val).length > 0
  );

  if (
    activity.aplicarATodosResponsables === true ||
    (activity.aplicarATodosResponsables !== false && !hasAnyManualAssignment)
  ) {
    const societyDefaultIds = normalizeResponsibleIds(society.responsablesIds).filter((id) =>
      allActiveResponsibleIds.includes(id)
    );
    const merged = normalizeResponsibleIds([...explicitIds, ...societyDefaultIds]);
    return { ids: merged, isAutoAssignedAll: true };
  }

  return { ids: explicitIds, isAutoAssignedAll: false };
};

/**
 * Resolves all active activity × society assignments for a given period,
 * filtering activities by periodicity applicability (e.g. Mensual applies every month,
 * Trimestral applies on quarter closes Mar/Jun/Sep/Dic, with due dates in the following month)
 * and supporting multi-user assignment + automatic day-20 pre-activation.
 */
export const materializePeriodAssignments = (
  data: Pick<
    ActivitiesWorkspaceData,
    'selectedPeriod' | 'societies' | 'responsibles' | 'activities' | 'executions' | 'subtleReminderDaysBefore'
  >,
  periodOverride?: string
): MaterializedActivityAssignment[] => {
  const periodKey = periodOverride || data.selectedPeriod || getCurrentPeriodKey();
  const activationStatus = getPeriodActivationStatus(periodKey);
  const respById = new Map(data.responsibles.map((r) => [r.id, r]));
  const allActiveResponsibleIds = data.responsibles
    .filter((r) => r.activo)
    .map((r) => r.id);
  const activeSocieties = data.societies.filter((s) => s.activa);
  const results: MaterializedActivityAssignment[] = [];

  data.activities
    .filter((a) => a.activa && doesActivityApplyToPeriod(a, periodKey))
    .forEach((activity) => {
      if (activity.esProcesoAgrupado) {
        const coveredSocieties: ActivitySociety[] = [];
        const uniqueRespIds: string[] = [];
        const seenRespIds = new Set<string>();
        let anyAutoAssignedAll = false;

        activeSocieties.forEach((society) => {
          const { ids: respIds, isAutoAssignedAll } = getEffectiveResponsibleIdsForCell(
            activity,
            society,
            allActiveResponsibleIds
          );
          if (respIds.length === 0) return;
          const validIds = respIds.filter((id) => Boolean(respById.get(id)));
          if (validIds.length === 0) return;
          coveredSocieties.push(society);
          if (isAutoAssignedAll) anyAutoAssignedAll = true;
          validIds.forEach((id) => {
            if (!seenRespIds.has(id)) {
              seenRespIds.add(id);
              uniqueRespIds.push(id);
            }
          });
        });

        if (coveredSocieties.length === 0 || uniqueRespIds.length === 0) return;
        const resolvedResponsibles = uniqueRespIds
          .map((id) => respById.get(id))
          .filter((r): r is ActivityResponsible => Boolean(r));
        if (resolvedResponsibles.length === 0) return;

        const primary = resolvedResponsibles[0];
        const responsibleNamesLabel = resolvedResponsibles.map((r) => r.nombre).join(', ');
        const executionId = makeExecutionId(periodKey, activity.id, GROUPED_SOCIETY_CODE);
        const existing = data.executions[executionId];
        const businessDayInfo = computeBusinessDayDetailsForPeriod(
          periodKey,
          activity.diaSugerido,
          coveredSocieties[0]?.pais
        );
        const computedDate = businessDayInfo.dateYmd;
        const mergedNotifyEmails = collectSocietyNotifyEmails(coveredSocieties);
        const groupedSociety: ActivitySociety = {
          id: `soc-grouped-${activity.id}`,
          codigo: GROUPED_SOCIETY_CODE,
          nombre: coveredSocieties.map((s) => s.codigo).join(', '),
          pais: coveredSocieties[0]?.pais,
          responsablesIds: resolvedResponsibles.map((r) => r.id),
          ...(mergedNotifyEmails.length > 0 ? { notificarA: mergedNotifyEmails } : {}),
          activa: true,
        };

        const execution: ActivityExecutionRecord = existing
          ? {
              ...existing,
              responsibleId: primary.id,
              responsibleName: responsibleNamesLabel,
              responsibleEmail: primary.email,
              responsibleIds: resolvedResponsibles.map((r) => r.id),
              responsibleNames: resolvedResponsibles.map((r) => r.nombre),
              responsibleEmails: resolvedResponsibles.map((r) => r.email).filter(Boolean),
              fechaSugerida:
                existing.estado === 'realizada'
                  ? existing.fechaSugerida || computedDate
                  : computedDate,
            }
          : {
              id: executionId,
              periodKey,
              activityId: activity.id,
              societyCode: GROUPED_SOCIETY_CODE,
              responsibleId: primary.id,
              responsibleName: responsibleNamesLabel,
              responsibleEmail: primary.email,
              responsibleIds: resolvedResponsibles.map((r) => r.id),
              responsibleNames: resolvedResponsibles.map((r) => r.nombre),
              responsibleEmails: resolvedResponsibles.map((r) => r.email).filter(Boolean),
              fechaSugerida: computedDate,
              estado: 'pendiente',
            };

        const trafficLight = getExecutionTrafficLight(execution, data.subtleReminderDaysBefore);
        const daysLeft = diffDaysFromToday(execution.fechaSugerida);

        results.push({
          executionId,
          periodKey,
          activity,
          society: groupedSociety,
          responsible: primary,
          responsibles: resolvedResponsibles,
          responsibleNamesLabel,
          execution,
          trafficLight,
          daysLeft,
          isAutoAssignedAll: anyAutoAssignedAll,
          isPeriodActivated: activationStatus.isActive,
          isGroupedProcess: true,
          groupedSocieties: coveredSocieties,
          businessDayInfo,
        });
        return;
      }

      activeSocieties.forEach((society) => {
        const { ids: respIds, isAutoAssignedAll } = getEffectiveResponsibleIdsForCell(
          activity,
          society,
          allActiveResponsibleIds
        );
        if (respIds.length === 0) return;

        const resolvedResponsibles = respIds
          .map((id) => respById.get(id))
          .filter((r): r is ActivityResponsible => Boolean(r));
        if (resolvedResponsibles.length === 0) return;

        const primary = resolvedResponsibles[0];
        const responsibleNamesLabel = resolvedResponsibles.map((r) => r.nombre).join(', ');
        const executionId = makeExecutionId(periodKey, activity.id, society.codigo);
        const existing = data.executions[executionId];
        const businessDayInfo = computeBusinessDayDetailsForPeriod(
          periodKey,
          activity.diaSugerido,
          society.pais
        );
        const computedDate = businessDayInfo.dateYmd;

        const execution: ActivityExecutionRecord = existing
          ? {
              ...existing,
              responsibleId: primary.id,
              responsibleName: responsibleNamesLabel,
              responsibleEmail: primary.email,
              responsibleIds: resolvedResponsibles.map((r) => r.id),
              responsibleNames: resolvedResponsibles.map((r) => r.nombre),
              responsibleEmails: resolvedResponsibles.map((r) => r.email).filter(Boolean),
              fechaSugerida:
                existing.estado === 'realizada'
                  ? existing.fechaSugerida || computedDate
                  : computedDate,
            }
          : {
              id: executionId,
              periodKey,
              activityId: activity.id,
              societyCode: society.codigo,
              responsibleId: primary.id,
              responsibleName: responsibleNamesLabel,
              responsibleEmail: primary.email,
              responsibleIds: resolvedResponsibles.map((r) => r.id),
              responsibleNames: resolvedResponsibles.map((r) => r.nombre),
              responsibleEmails: resolvedResponsibles.map((r) => r.email).filter(Boolean),
              fechaSugerida: computedDate,
              estado: 'pendiente',
            };

        const trafficLight = getExecutionTrafficLight(execution, data.subtleReminderDaysBefore);
        const daysLeft = diffDaysFromToday(execution.fechaSugerida);

        results.push({
          executionId,
          periodKey,
          activity,
          society,
          responsible: primary,
          responsibles: resolvedResponsibles,
          responsibleNamesLabel,
          execution,
          trafficLight,
          daysLeft,
          isAutoAssignedAll,
          isPeriodActivated: activationStatus.isActive,
          businessDayInfo,
        });
      });
    });

  return results;
};

export const isActivitiesLeadPermissions = (
  permissions: Pick<EffectivePermissions, 'isAdmin' | 'isActividadesAdmin' | 'userType'>
): boolean =>
  permissions.isAdmin || permissions.isActividadesAdmin || permissions.userType === 'autorizador';

export const isEmailActiveInActivitiesCatalog = (
  data: Pick<ActivitiesWorkspaceData, 'responsibles'>,
  userEmail?: string | null
): boolean => {
  const norm = normalizeEmail(userEmail || '');
  if (!norm) return false;
  return data.responsibles.some((r) => r.activo && normalizeEmail(r.email) === norm);
};

/**
 * Enforces double-control visibility for Panel de Actividades:
 * - Premex 360 Administrators and Panel de Actividades Admins (`isActividadesAdmin`) see the complete
 *   workspace (all societies, activities, responsibles) and can edit catalogs.
 * - Non-admin users MUST have BOTH:
 *     1. `actividades` permission enabled in Ajustes, AND
 *     2. Their email created and active in `data.responsibles`.
 * - Area / Company Leads (`userType === 'autorizador'`) without `isActividadesAdmin` see ONLY
 *   the societies explicitly selected in Ajustes (`scope === 'selected'`) or their catalog-assigned
 *   societies when `scope === 'all'` — never unassigned companies.
 * - Regular users passing double control see ONLY the societies and activities assigned to their email.
 */
export const filterActivitiesWorkspaceForUser = (
  data: ActivitiesWorkspaceData,
  permissions: EffectivePermissions,
  userEmail: string | null
): ActivitiesWorkspaceData => {
  if (permissions.isAdmin || permissions.isActividadesAdmin) {
    return data;
  }

  const normEmail = normalizeEmail(userEmail || permissions.email || '');
  const hasPermissionInAjustes = permissions.canAccessModule('actividades');
  const isRegisteredInCatalog = isEmailActiveInActivitiesCatalog(data, normEmail);

  if (!hasPermissionInAjustes || !isRegisteredInCatalog) {
    return {
      ...data,
      societies: [],
      responsibles: [],
      activities: [],
    };
  }

  const allActiveResponsibleIds = data.responsibles
    .filter((r) => r.activo)
    .map((r) => r.id);
  const activeSocieties = data.societies.filter((s) => s.activa);
  const hasExplicitCompanyRestriction =
    permissions.getModuleCompanyScope('actividades') === 'selected';

  const matchedRespIds = new Set(
    normEmail
      ? data.responsibles
          .filter((r) => r.activo && normalizeEmail(r.email) === normEmail)
          .map((r) => r.id)
      : []
  );

  if (permissions.userType === 'autorizador') {
    const societyCodesFromActivities = new Set<string>();
    if (!hasExplicitCompanyRestriction) {
      data.activities
        .filter((a) => a.activa)
        .forEach((act) => {
          activeSocieties.forEach((soc) => {
            const { ids } = getEffectiveResponsibleIdsForCell(
              act,
              soc,
              allActiveResponsibleIds
            );
            if (ids.some((id) => matchedRespIds.has(id))) {
              societyCodesFromActivities.add(soc.codigo.trim().toUpperCase());
            }
          });
        });
    }

    const visibleSocieties = activeSocieties.filter((soc) => {
      if (hasExplicitCompanyRestriction) {
        return (
          permissions.isCompanyAllowed(soc.codigo, 'actividades') ||
          permissions.isCompanyAllowed(soc.nombre, 'actividades')
        );
      }
      const assignedOnSociety = normalizeResponsibleIds(soc.responsablesIds).some((id) =>
        matchedRespIds.has(id)
      );
      const assignedOnAnyActivity = societyCodesFromActivities.has(
        soc.codigo.trim().toUpperCase()
      );
      return assignedOnSociety || assignedOnAnyActivity;
    });

    const visibleCodes = new Set(
      visibleSocieties.map((s) => s.codigo.trim().toUpperCase())
    );
    const involvedResponsibleIds = new Set<string>(matchedRespIds);
    const visibleActivities: ActivityTemplate[] = [];

    visibleSocieties.forEach((soc) => {
      normalizeResponsibleIds(soc.responsablesIds).forEach((id) =>
        involvedResponsibleIds.add(id)
      );
    });

    data.activities
      .filter((a) => a.activa)
      .forEach((act) => {
        const prunedMap: Record<string, string[]> = {};
        let hasAnyVisibleCell = false;

        visibleSocieties.forEach((soc) => {
          const { ids } = getEffectiveResponsibleIdsForCell(
            act,
            soc,
            allActiveResponsibleIds
          );
          if (ids.length > 0) {
            hasAnyVisibleCell = true;
            ids.forEach((id) => involvedResponsibleIds.add(id));
            if (!act.aplicarATodosResponsables) {
              prunedMap[soc.codigo] = ids;
            }
          }
        });

        if (hasAnyVisibleCell) {
          if (act.aplicarATodosResponsables) {
            const keptMap: Record<string, string[]> = {};
            Object.entries(act.responsablesPorSociedad || {}).forEach(([code, val]) => {
              if (visibleCodes.has(code.trim().toUpperCase())) {
                keptMap[code] = normalizeResponsibleIds(val);
              }
            });
            visibleActivities.push({
              ...act,
              responsablesPorSociedad: keptMap,
            });
          } else {
            visibleActivities.push({
              ...act,
              aplicarATodosResponsables: false,
              responsablesPorSociedad: prunedMap,
            });
          }
        }
      });

    const visibleResponsibles = data.responsibles.filter(
      (r) =>
        involvedResponsibleIds.has(r.id) ||
        (normEmail && normalizeEmail(r.email) === normEmail)
    );

    return {
      ...data,
      societies: visibleSocieties,
      responsibles: visibleResponsibles,
      activities: visibleActivities,
    };
  }

  if (matchedRespIds.size === 0) {
    return {
      ...data,
      societies: [],
      responsibles: [],
      activities: [],
    };
  }

  const societyCodesFromActivities = new Set<string>();
  data.activities
    .filter((a) => a.activa)
    .forEach((act) => {
      activeSocieties.forEach((soc) => {
        const { ids } = getEffectiveResponsibleIdsForCell(act, soc, allActiveResponsibleIds);
        if (ids.some((id) => matchedRespIds.has(id))) {
          societyCodesFromActivities.add(soc.codigo.trim().toUpperCase());
        }
      });
    });

  const activeActivitiesCount = data.activities.filter((a) => a.activa).length;

  const visibleSocieties = activeSocieties.filter((soc) => {
    const assignedOnSociety = normalizeResponsibleIds(soc.responsablesIds).some((id) =>
      matchedRespIds.has(id)
    );
    const assignedOnAnyActivity = societyCodesFromActivities.has(soc.codigo.trim().toUpperCase());
    if (activeActivitiesCount > 0) {
      if (!assignedOnAnyActivity) return false;
    } else if (!assignedOnSociety) {
      return false;
    }

    if (hasExplicitCompanyRestriction) {
      return (
        permissions.isCompanyAllowed(soc.codigo, 'actividades') ||
        permissions.isCompanyAllowed(soc.nombre, 'actividades')
      );
    }
    return true;
  });

  const visibleActivities: ActivityTemplate[] = [];
  data.activities
    .filter((a) => a.activa)
    .forEach((act) => {
      const prunedMap: Record<string, string[]> = {};
      visibleSocieties.forEach((soc) => {
        const { ids } = getEffectiveResponsibleIdsForCell(act, soc, allActiveResponsibleIds);
        if (ids.some((id) => matchedRespIds.has(id))) {
          prunedMap[soc.codigo] = ids;
        }
      });
      if (Object.keys(prunedMap).length > 0) {
        visibleActivities.push({
          ...act,
          aplicarATodosResponsables: false,
          responsablesPorSociedad: prunedMap,
        });
      }
    });

  const neededRespIds = new Set<string>(matchedRespIds);
  visibleActivities.forEach((act) => {
    Object.values(act.responsablesPorSociedad || {}).forEach((ids) => {
      normalizeResponsibleIds(ids).forEach((id) => neededRespIds.add(id));
    });
  });

  return {
    ...data,
    societies: visibleSocieties,
    responsibles: data.responsibles.filter((r) => neededRespIds.has(r.id)),
    activities: visibleActivities,
  };
};

/**
 * Collects all deduplicated Destinatario emails configured on one or more societies (`society.notificarA`).
 */
export const collectSocietyNotifyEmails = (
  societies: ActivitySociety[]
): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  societies.forEach((soc) => {
    (soc.notificarA || []).forEach((raw) => {
      const em = normalizeEmail(raw);
      if (em && em.includes('@') && !seen.has(em)) {
        seen.add(em);
        out.push(em);
      }
    });
  });
  return out;
};

/**
 * Legacy helper preserved for backwards-compatible imports.
 */
export const collectResponsibleNotifyEmails = (
  responsibles: ActivityResponsible[]
): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  responsibles.forEach((resp) => {
    (resp.notificarA || []).forEach((raw) => {
      const em = normalizeEmail(raw);
      if (em && em.includes('@') && !seen.has(em)) {
        seen.add(em);
        out.push(em);
      }
    });
  });
  return out;
};

/**
 * Resolves completion/closure notification recipients strictly by Society:
 * 1. Destinatarios configured on the activity's society (`society.notificarA`),
 *    filtering against active entries in `notificationRecipients` when present in the catalog,
 * 2. Optional activity-level extra recipients (`activity.notificarAdicionales`).
 */
export const resolveCompletionNotificationRecipients = (params: {
  notificationRecipients: ActivityNotificationRecipient[];
  societyNotifyEmails?: string[];
  allResponsibles?: ActivityResponsible[];
  activityExtraEmails?: string[];
  /** Deprecated — ignored; notifications are configured per society */
  responsibleNotifyEmails?: string[];
  /** Deprecated — ignored */
  notifyAdminsAutomatically?: boolean;
  /** Deprecated — ignored */
  suitePermissionRecords?: UserPermissionRecord[];
}): { email: string; nombre: string; origen: string }[] => {
  const byEmail = new Map<string, { email: string; nombre: string; origen: string }>();

  const recipientByEmail = new Map<string, ActivityNotificationRecipient>();
  params.notificationRecipients.forEach((r) => {
    const em = normalizeEmail(r.email);
    if (em && em.includes('@')) {
      recipientByEmail.set(em, r);
    }
  });

  const nameByEmail = new Map<string, string>();
  (params.allResponsibles || []).forEach((r) => {
    const em = normalizeEmail(r.email);
    if (em && r.nombre) nameByEmail.set(em, r.nombre);
  });
  params.notificationRecipients.forEach((r) => {
    const em = normalizeEmail(r.email);
    if (em && r.nombre) nameByEmail.set(em, r.nombre);
  });

  // 1. Per-society configured Destinatarios (`society.notificarA`)
  (params.societyNotifyEmails || []).forEach((raw) => {
    const em = normalizeEmail(raw);
    if (!em || !em.includes('@') || byEmail.has(em)) return;
    const catalogRec = recipientByEmail.get(em);
    if (catalogRec && catalogRec.activo === false) return;
    byEmail.set(em, {
      email: em,
      nombre: catalogRec?.nombre || nameByEmail.get(em) || em,
      origen: 'Destinatario de la sociedad',
    });
  });

  // 2. Optional activity-specific recipients
  (params.activityExtraEmails || []).forEach((raw) => {
    const em = normalizeEmail(raw);
    if (em && em.includes('@') && !byEmail.has(em)) {
      const catalogRec = recipientByEmail.get(em);
      if (catalogRec && catalogRec.activo === false) return;
      byEmail.set(em, {
        email: em,
        nombre: nameByEmail.get(em) || em,
        origen: 'Destinatario de actividad',
      });
    }
  });

  return Array.from(byEmail.values());
};

export const exportActivitiesMatrixToExcel = (
  data: ActivitiesWorkspaceData,
  assignments: MaterializedActivityAssignment[]
): void => {
  const activeSocieties = data.societies.filter((s) => s.activa);
  const respById = new Map(data.responsibles.map((r) => [r.id, r]));
  const allActiveResponsibleIds = data.responsibles
    .filter((r) => r.activo)
    .map((r) => r.id);
  const assignMap = new Map(assignments.map((a) => [a.executionId, a]));
  const periodLabel = formatPeriodLabel(data.selectedPeriod);

  const matrixHeader = [
    'ACTIVIDADES',
    'PERIODICIDAD',
    'DÍA HÁBIL SUG.',
    ...activeSocieties.map((s) => `${s.codigo} (${normalizeActivityCountry(s.pais)})`),
  ];

  const matrixRows: (string | number)[][] = [
    [`PANEL DE ACTIVIDADES PREMEX — ${periodLabel.toUpperCase()}`],
    [],
    ['', '', '', 'SOCIEDAD / RESPONSABLE Y ESTADO'],
    matrixHeader,
  ];

  data.activities
    .filter((a) => a.activa && doesActivityApplyToPeriod(a, data.selectedPeriod))
    .forEach((act) => {
      const row: (string | number)[] = [
        act.esProcesoAgrupado ? `${act.nombre} [AGRUPADA]` : act.nombre,
        act.periodicidad,
        formatBusinessDayLabel(act.diaSugerido),
      ];
      if (act.esProcesoAgrupado) {
        const groupedItem = assignMap.get(
          makeExecutionId(data.selectedPeriod, act.id, GROUPED_SOCIETY_CODE)
        );
        activeSocieties.forEach((soc) => {
          const { ids: respIds } = getEffectiveResponsibleIdsForCell(
            act,
            soc,
            allActiveResponsibleIds
          );
          if (respIds.length === 0) {
            row.push('');
            return;
          }
          const names =
            groupedItem?.responsibleNamesLabel ||
            respIds
              .map((id) => respById.get(id)?.nombre)
              .filter(Boolean)
              .join(', ');
          const dateTag = formatShortDateEs(
            groupedItem?.execution.fechaSugerida ||
              computeSuggestedDateForPeriod(data.selectedPeriod, act.diaSugerido, soc.pais)
          );
          const statusTag = groupedItem?.execution.estado === 'realizada' ? 'REALIZADA' : 'PENDIENTE';
          row.push(`[AGRUPADO] ${names} (${dateTag}) [${statusTag}]`);
        });
      } else {
        activeSocieties.forEach((soc) => {
          const { ids: respIds } = getEffectiveResponsibleIdsForCell(
            act,
            soc,
            allActiveResponsibleIds
          );
          if (respIds.length === 0) {
            row.push('');
            return;
          }
          const execId = makeExecutionId(data.selectedPeriod, act.id, soc.codigo);
          const item = assignMap.get(execId);
          const names =
            item?.responsibleNamesLabel ||
            respIds
              .map((id) => respById.get(id)?.nombre)
              .filter(Boolean)
              .join(', ');
          const dateTag = formatShortDateEs(
            item?.execution.fechaSugerida ||
              computeSuggestedDateForPeriod(data.selectedPeriod, act.diaSugerido, soc.pais)
          );
          const statusTag = item?.execution.estado === 'realizada' ? 'REALIZADA' : 'PENDIENTE';
          row.push(`${names} (${dateTag}) [${statusTag}]`);
        });
      }
      matrixRows.push(row);
    });

  const wsMatrix = XLSX.utils.aoa_to_sheet(matrixRows);
  wsMatrix['!cols'] = [
    { wch: 46 },
    { wch: 15 },
    { wch: 24 },
    ...activeSocieties.map(() => ({ wch: 32 })),
  ];

  const detailRows = assignments.map((item) => ({
    Periodo: periodLabel,
    Actividad: item.activity.nombre,
    Periodicidad: item.activity.periodicidad,
    Sociedad:
      item.isGroupedProcess && item.groupedSocieties?.length
        ? `CONSOLIDADO (${item.groupedSocieties.map((s) => s.codigo).join(', ')})`
        : item.society.codigo,
    País: normalizeActivityCountry(item.society.pais),
    'Día Hábil': formatBusinessDayLabel(item.activity.diaSugerido),
    Responsables: item.responsibleNamesLabel,
    Correos: item.responsibles.map((r) => r.email).filter(Boolean).join(', '),
    'Fecha Sugerida': formatShortDateEs(item.execution.fechaSugerida),
    Estado: item.execution.estado === 'realizada' ? 'REALIZADA' : 'PENDIENTE',
    'Fecha Confirmación': item.execution.completadaAtIso
      ? formatDateTimeEs(item.execution.completadaAtIso)
      : '',
    'Confirmada Por': item.execution.completadaPorNombre || '',
    Origen:
      item.execution.origenConfirmacion === 'google_tasks'
        ? 'Google Tasks'
        : item.execution.origenConfirmacion === 'panel'
        ? 'Panel de Actividades'
        : '',
    'Google Tasks': item.execution.googleTaskId ? 'Vinculada' : 'Sin vincular',
    Comentario: item.execution.comentarioCierre || '',
  }));

  const wsDetail = XLSX.utils.json_to_sheet(detailRows);
  wsDetail['!cols'] = [
    { wch: 18 },
    { wch: 42 },
    { wch: 14 },
    { wch: 14 },
    { wch: 16 },
    { wch: 14 },
    { wch: 30 },
    { wch: 36 },
    { wch: 15 },
    { wch: 14 },
    { wch: 20 },
    { wch: 24 },
    { wch: 20 },
    { wch: 14 },
    { wch: 36 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMatrix, 'Matriz Actividades');
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Seguimiento Detallado');
  XLSX.writeFile(wb, `Premex_Panel_Actividades_${data.selectedPeriod}.xlsx`);
};

export type TasksAdoptionStatus = 'asignadas' | 'parcial' | 'sin_asignar';

export interface TasksAdoptionReportRow {
  responsibleId: string;
  responsibleName: string;
  responsibleEmail: string;
  societies: string[];
  items: MaterializedActivityAssignment[];
  missingItems: MaterializedActivityAssignment[];
  totalCount: number;
  syncedCount: number;
  missingCount: number;
  completedCount: number;
  closureSynced: boolean;
  lastSyncedAtIso?: string;
  lastReminderIso?: string;
  remindersSentCount: number;
  status: TasksAdoptionStatus;
}

export const buildTasksAdoptionReport = (
  data: Pick<ActivitiesWorkspaceData, 'selectedPeriod' | 'responsibles' | 'executions'>,
  assignments: MaterializedActivityAssignment[]
): TasksAdoptionReportRow[] => {
  const rows: TasksAdoptionReportRow[] = [];

  data.responsibles
    .filter((r) => r.activo)
    .forEach((resp) => {
      const respItems = assignments.filter(
        (item) =>
          assignmentIncludesResponsibleId(item, resp.id) ||
          assignmentIncludesEmail(item, resp.email)
      );
      if (respItems.length === 0) return;

      const societiesSet = new Set<string>();
      const missingItems: MaterializedActivityAssignment[] = [];
      let syncedCount = 0;
      let completedCount = 0;
      let lastSyncedAtIso: string | undefined;
      let lastReminderIso: string | undefined;
      let remindersSentCount = 0;

      respItems.forEach((item) => {
        if (item.groupedSocieties && item.groupedSocieties.length > 0) {
          item.groupedSocieties.forEach((s) => societiesSet.add(s.codigo));
        } else {
          societiesSet.add(item.society.codigo);
        }
        if (item.execution.estado === 'realizada') {
          completedCount++;
        }

        const link = resp.email
          ? getGoogleTaskLinkForEmail(item.execution, resp.email)
          : null;
        if (link) {
          syncedCount++;
          if (link.syncedAtIso && (!lastSyncedAtIso || link.syncedAtIso > lastSyncedAtIso)) {
            lastSyncedAtIso = link.syncedAtIso;
          }
        } else {
          missingItems.push(item);
        }

        if (
          item.execution.ultimoRecordatorioIso &&
          (!lastReminderIso || item.execution.ultimoRecordatorioIso > lastReminderIso)
        ) {
          lastReminderIso = item.execution.ultimoRecordatorioIso;
        }
        if ((item.execution.recordatoriosEnviadosCount || 0) > remindersSentCount) {
          remindersSentCount = item.execution.recordatoriosEnviadosCount || 0;
        }
      });

      let closureSynced = false;
      if (resp.email && resp.email.includes('@')) {
        const closureExec =
          data.executions[makeClosureExecutionId(data.selectedPeriod, resp.email)];
        const closureLink = closureExec
          ? getGoogleTaskLinkForEmail(closureExec, resp.email)
          : null;
        if (closureLink) {
          closureSynced = true;
          if (
            closureLink.syncedAtIso &&
            (!lastSyncedAtIso || closureLink.syncedAtIso > lastSyncedAtIso)
          ) {
            lastSyncedAtIso = closureLink.syncedAtIso;
          }
        }
      }

      const totalCount = respItems.length;
      const missingCount = Math.max(0, totalCount - syncedCount);
      const status: TasksAdoptionStatus =
        syncedCount >= totalCount ? 'asignadas' : syncedCount > 0 ? 'parcial' : 'sin_asignar';

      rows.push({
        responsibleId: resp.id,
        responsibleName: resp.nombre,
        responsibleEmail: resp.email,
        societies: Array.from(societiesSet).sort(),
        items: respItems,
        missingItems,
        totalCount,
        syncedCount,
        missingCount,
        completedCount,
        closureSynced,
        lastSyncedAtIso,
        lastReminderIso,
        remindersSentCount,
        status,
      });
    });

  const statusOrder: Record<TasksAdoptionStatus, number> = {
    sin_asignar: 0,
    parcial: 1,
    asignadas: 2,
  };

  return rows.sort((a, b) => {
    const orderDiff = statusOrder[a.status] - statusOrder[b.status];
    if (orderDiff !== 0) return orderDiff;
    if (b.missingCount !== a.missingCount) return b.missingCount - a.missingCount;
    return a.responsibleName.localeCompare(b.responsibleName, 'es');
  });
};

export const exportTasksAdoptionReportToExcel = (
  periodKey: string,
  rows: TasksAdoptionReportRow[]
): void => {
  const periodLabel = formatPeriodLabel(periodKey);
  const sheetRows = rows.map((r) => ({
    Periodo: periodLabel,
    Responsable: r.responsibleName,
    Correo: r.responsibleEmail || 'Sin correo',
    Sociedades: r.societies.join(', '),
    'Estado Google Tasks':
      r.status === 'asignadas'
        ? 'Ya asignadas'
        : r.status === 'parcial'
        ? 'Parcial'
        : 'Sin asignarse',
    'Cargadas en Tasks': r.syncedCount,
    'Total Asignadas': r.totalCount,
    'Faltan por Cargar': r.missingCount,
    'Actividades Cumplidas': r.completedCount,
    'Tarea Cierre [CIERRE]': r.closureSynced ? 'Cargada' : 'Pendiente',
    'Última Carga Tasks': r.lastSyncedAtIso ? formatDateTimeEs(r.lastSyncedAtIso) : 'Sin cargar',
    'Último Recordatorio': r.lastReminderIso ? formatDateTimeEs(r.lastReminderIso) : 'Sin aviso',
    'Avisos Enviados': r.remindersSentCount,
  }));

  const ws = XLSX.utils.json_to_sheet(
    sheetRows.length > 0
      ? sheetRows
      : [
          {
            Periodo: periodLabel,
            Responsable: 'Sin registros en este periodo',
            Correo: '',
            Sociedades: '',
            'Estado Google Tasks': '',
            'Cargadas en Tasks': 0,
            'Total Asignadas': 0,
            'Faltan por Cargar': 0,
            'Actividades Cumplidas': 0,
            'Tarea Cierre [CIERRE]': '',
            'Última Carga Tasks': '',
            'Último Recordatorio': '',
            'Avisos Enviados': 0,
          },
        ]
  );
  ws['!cols'] = [
    { wch: 18 },
    { wch: 28 },
    { wch: 34 },
    { wch: 28 },
    { wch: 20 },
    { wch: 18 },
    { wch: 16 },
    { wch: 18 },
    { wch: 20 },
    { wch: 20 },
    { wch: 22 },
    { wch: 22 },
    { wch: 16 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Asignacion Google Tasks');
  XLSX.writeFile(wb, `Premex_Reporte_Google_Tasks_${periodKey}.xlsx`);
};
