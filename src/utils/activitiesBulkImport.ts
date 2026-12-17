import * as XLSX from 'xlsx';
import { safeReadXlsxWorkbook, safeSheetToJsonRows } from './safeXlsx';
import {
  ActivityExecutionRecord,
  ActivityPeriodicity,
  ActivityResponsible,
  ActivitySociety,
  ActivityTemplate,
  ActivitiesWorkspaceData,
} from '../types';
import { DEFAULT_ACTIVITY_COUNTRY, normalizeActivityCountry } from './countryHolidays';
import { normalizeEmail } from './permissions';
import { GROUPED_SOCIETY_CODE, isClosureExecutionId, makeExecutionId } from './activities';

export interface BulkSheetInput {
  title: string;
  rows: unknown[][];
}

export type BulkImportMode = 'replace' | 'merge';

export interface ParsedBulkDirectoryEntry {
  key: string;
  nombre: string;
  email: string;
  sourceTab: string;
}

export interface ParsedBulkSocietyPreview {
  codigo: string;
  nombre: string;
  pais: string;
  assignedResponsiblesCount: number;
  assignedActivitiesCount: number;
  isExisting: boolean;
}

export interface ParsedBulkResponsiblePreview {
  key: string;
  id: string;
  nombre: string;
  email: string;
  hasMissingEmail: boolean;
  assignedCellsCount: number;
  societies: string[];
  isExisting: boolean;
}

export interface ParsedBulkActivityPreview {
  id: string;
  nombre: string;
  periodicidad: ActivityPeriodicity;
  diaSugerido: number;
  defaultedDay: boolean;
  assignedSocietiesCount: number;
  sampleResponsibles: string[];
  isExisting: boolean;
}

export interface ActivitiesBulkImportResult {
  matrixSheetTitle: string;
  societies: ParsedBulkSocietyPreview[];
  responsibles: ParsedBulkResponsiblePreview[];
  activities: ParsedBulkActivityPreview[];
  totalAssignedCells: number;
  missingEmailKeys: string[];
  warnings: string[];
  nextWorkspace: ActivitiesWorkspaceData;
}

export const stripAccentsAndLower = (value: string): string =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export const normalizePersonKey = (name: string): string => stripAccentsAndLower(name);

export const normalizeActivityKey = (name: string): string => stripAccentsAndLower(name);

export const normalizeSocietyMatchKey = (codeOrName: string): string =>
  stripAccentsAndLower(codeOrName).replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();

export const normalizeSocietyCodeClean = (raw: string): string =>
  String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .slice(0, 40);

const slugifyId = (raw: string, fallback = 'item'): string => {
  const clean = stripAccentsAndLower(raw)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || fallback;
};

const cleanCellStr = (raw: unknown): string =>
  String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Parses copied spreadsheet text (TSV from Google Sheets/Excel or CSV) into a 2D cell grid,
 * preserving quoted fields that contain commas or line breaks.
 */
export const parseDelimitedTextToGrid = (rawText: string): string[][] => {
  const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!text.trim()) return [];

  // Prefer tab delimiter when tabs exist (Google Sheets & Excel clipboard format)
  const firstNonEmpty = text.split('\n').find((line) => line.trim().length > 0) || '';
  let delimiter = '\t';
  if (!firstNonEmpty.includes('\t')) {
    const semicolons = (firstNonEmpty.match(/;/g) || []).length;
    const commas = (firstNonEmpty.match(/,/g) || []).length;
    delimiter = semicolons >= commas && semicolons > 0 ? ';' : ',';
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }
  return rows;
};

export const readWorkbookFileToSheets = async (file: File): Promise<BulkSheetInput[]> => {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt')) {
    const text = await file.text();
    const rows = parseDelimitedTextToGrid(text);
    return [{ title: file.name.replace(/\.[^.]+$/, '') || 'Hoja 1', rows }];
  }

  const buffer = await file.arrayBuffer();
  const wb = safeReadXlsxWorkbook(buffer, { type: 'array' });
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const rows = safeSheetToJsonRows<unknown[]>(ws, {
      header: 1,
      defval: '',
      blankrows: false,
    });
    return { title: name, rows };
  });
};

const isNameHeader = (norm: string): boolean =>
  norm === 'nombre' ||
  norm === 'nombres' ||
  norm === 'usuario' ||
  norm === 'usuarios' ||
  norm === 'responsable' ||
  norm === 'responsables' ||
  norm === 'colaborador' ||
  norm === 'persona';

const isEmailHeader = (norm: string): boolean =>
  norm === 'correo' ||
  norm === 'correos' ||
  norm === 'correo electronico' ||
  norm === 'email' ||
  norm === 'e-mail' ||
  norm === 'mail';

interface DetectedDirectoryBlock {
  headerRowIdx: number;
  nameColIdx: number;
  emailColIdx: number;
  entries: ParsedBulkDirectoryEntry[];
}

const extractDirectoryBlocksFromSheet = (sheet: BulkSheetInput): DetectedDirectoryBlock[] => {
  const blocks: DetectedDirectoryBlock[] = [];
  const maxScanRows = Math.min(sheet.rows.length, 30);
  const visitedCols = new Set<string>();

  for (let r = 0; r < maxScanRows; r++) {
    const row = sheet.rows[r] || [];
    for (let c = 0; c < row.length; c++) {
      const norm = stripAccentsAndLower(cleanCellStr(row[c]));
      if (!isNameHeader(norm)) continue;

      // Search adjacent columns (+1..+3) for the paired email header
      let emailColIdx = -1;
      for (let offset = 1; offset <= 3 && c + offset < row.length; offset++) {
        const candidateNorm = stripAccentsAndLower(cleanCellStr(row[c + offset]));
        if (isEmailHeader(candidateNorm)) {
          emailColIdx = c + offset;
          break;
        }
      }
      if (emailColIdx === -1) continue;

      const sig = `${c}:${emailColIdx}`;
      if (visitedCols.has(sig)) continue;
      visitedCols.add(sig);

      const entries: ParsedBulkDirectoryEntry[] = [];
      let emptyStreak = 0;
      for (let rr = r + 1; rr < sheet.rows.length; rr++) {
        const dataRow = sheet.rows[rr] || [];
        const rawName = cleanCellStr(dataRow[c]);
        const rawEmail = normalizeEmail(cleanCellStr(dataRow[emailColIdx]));

        if (!rawName && !rawEmail) {
          emptyStreak++;
          if (emptyStreak >= 4) break;
          continue;
        }
        emptyStreak = 0;

        if (!rawName) continue;
        // Stop if another header block starts
        if (isNameHeader(stripAccentsAndLower(rawName)) && isEmailHeader(stripAccentsAndLower(rawEmail))) {
          break;
        }

        entries.push({
          key: normalizePersonKey(rawName),
          nombre: rawName,
          email: rawEmail.includes('@') ? rawEmail : '',
          sourceTab: sheet.title,
        });
      }

      if (entries.length > 0) {
        blocks.push({
          headerRowIdx: r,
          nameColIdx: c,
          emailColIdx,
          entries,
        });
      }
    }
  }

  return blocks;
};

const parsePeriodicityValue = (raw: string): { value: ActivityPeriodicity; recognized: boolean } => {
  const norm = stripAccentsAndLower(raw).toUpperCase();
  if (!norm) return { value: 'MENSUAL', recognized: false };
  if (norm.includes('MENSUAL') || norm === 'MES') return { value: 'MENSUAL', recognized: true };
  if (norm.includes('TRIMEST')) return { value: 'TRIMESTRAL', recognized: true };
  if (norm.includes('SEMEST')) return { value: 'SEMESTRAL', recognized: true };
  if (norm.includes('SEMAN')) return { value: 'SEMANAL', recognized: true };
  if (norm.includes('ANUAL') || norm.includes('ANO') || norm.includes('YEAR')) {
    return { value: 'ANUAL', recognized: true };
  }
  return { value: 'MENSUAL', recognized: false };
};

const parseBusinessDayValue = (
  raw: string,
  periodicity: ActivityPeriodicity
): { dia: number; defaulted: boolean } => {
  const norm = stripAccentsAndLower(raw);
  if (!norm) {
    return {
      dia: periodicity === 'ANUAL' ? 31 : 10,
      defaulted: true,
    };
  }
  if (
    norm.includes('mismo mes') ||
    norm.includes('este mes') ||
    norm === 'dia 0' ||
    norm === '0'
  ) {
    return { dia: 0, defaulted: false };
  }
  if (
    norm.includes('ultimo') ||
    norm.includes('ultima') ||
    norm.includes('fin de mes') ||
    norm.includes('cierre de mes') ||
    norm.includes('final de mes')
  ) {
    return { dia: 31, defaulted: false };
  }
  const numMatch = /(\d{1,2})/.exec(norm);
  if (numMatch) {
    const n = Math.min(31, Math.max(0, Number(numMatch[1])));
    return { dia: n, defaulted: false };
  }
  return {
    dia: periodicity === 'ANUAL' ? 31 : 10,
    defaulted: true,
  };
};

const splitResponsibleCellNames = (rawCell: string): string[] => {
  const clean = cleanCellStr(rawCell);
  if (!clean) return [];
  const lower = stripAccentsAndLower(clean);
  if (
    lower === '-' ||
    lower === '—' ||
    lower === 'n/a' ||
    lower === 'na' ||
    lower === 'no aplica' ||
    lower === 'ninguno' ||
    lower === 'sin asignar'
  ) {
    return [];
  }

  return clean
    .split(/\s*(?:\/|;|\\n|\||&|\+|,)\s*/g)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => {
      const pLower = stripAccentsAndLower(part);
      return Boolean(part) && pLower !== '-' && pLower !== 'n/a' && pLower !== 'na';
    });
};

const isActivityColHeader = (norm: string): boolean =>
  norm === 'actividad' ||
  norm === 'actividades' ||
  norm.startsWith('nombre de actividad') ||
  norm === 'tarea' ||
  norm === 'tareas';

const isPeriodicityColHeader = (norm: string): boolean =>
  norm.startsWith('periodicid') || norm === 'frecuencia';

const isDaysColHeader = (norm: string): boolean =>
  norm.startsWith('dia habil') ||
  norm.startsWith('dias habil') ||
  norm === 'dia' ||
  norm === 'dias' ||
  norm.includes('dia sugerido');

const isBandHeader = (norm: string): boolean =>
  norm.includes('sociedad/responsable') ||
  norm.includes('sociedad / responsable') ||
  norm.includes('sociedades');

interface MatrixLayoutDetection {
  actCol: number;
  perCol: number;
  diasCol: number;
  societyHeaderRowIdx: number;
  dataStartRowIdx: number;
  societyCols: { colIdx: number; codigo: string; nombre: string }[];
}

const detectMatrixLayout = (
  rows: unknown[][],
  directoryBlocksOnSheet: DetectedDirectoryBlock[]
): MatrixLayoutDetection | null => {
  const excludedCols = new Set<number>();
  directoryBlocksOnSheet.forEach((b) => {
    excludedCols.add(b.nameColIdx);
    excludedCols.add(b.emailColIdx);
  });

  const maxHeaderScan = Math.min(rows.length, 20);
  for (let r = 0; r < maxHeaderScan; r++) {
    const row = rows[r] || [];
    let actCol = -1;
    let perCol = -1;
    let diasCol = -1;
    let hasBand = false;

    for (let c = 0; c < row.length; c++) {
      const norm = stripAccentsAndLower(cleanCellStr(row[c]));
      if (!norm) continue;
      if (actCol === -1 && isActivityColHeader(norm)) actCol = c;
      else if (perCol === -1 && isPeriodicityColHeader(norm)) perCol = c;
      else if (diasCol === -1 && isDaysColHeader(norm)) diasCol = c;
      else if (isBandHeader(norm)) hasBand = true;
    }

    if (actCol === -1) continue;

    // Inspect row r + 1 in case PERIODICIDAD / DIAS HABILES or society columns sit on the second header row
    const nextRow = rows[r + 1] || [];
    let perColNext = -1;
    let diasColNext = -1;
    for (let c = 0; c < nextRow.length; c++) {
      const norm = stripAccentsAndLower(cleanCellStr(nextRow[c]));
      if (!norm) continue;
      if (perColNext === -1 && isPeriodicityColHeader(norm)) perColNext = c;
      else if (diasColNext === -1 && isDaysColHeader(norm)) diasColNext = c;
    }

    const effectivePerCol = perCol !== -1 ? perCol : perColNext !== -1 ? perColNext : actCol + 1;
    const effectiveDiasCol =
      diasCol !== -1 ? diasCol : diasColNext !== -1 ? diasColNext : effectivePerCol + 1;
    const startSocCol = Math.max(actCol, effectivePerCol, effectiveDiasCol) + 1;

    const collectSocietiesOnRow = (targetRowIdx: number) => {
      const targetRow = rows[targetRowIdx] || [];
      const found: { colIdx: number; codigo: string; nombre: string }[] = [];
      let blankGapAfterFirst = 0;

      for (let c = startSocCol; c < targetRow.length; c++) {
        if (excludedCols.has(c)) {
          // Stop once we enter the side-by-side NOMBRE/CORREO directory table
          if (found.length > 0) break;
          continue;
        }
        const raw = cleanCellStr(targetRow[c]);
        const norm = stripAccentsAndLower(raw);

        if (!raw) {
          if (found.length > 0) {
            blankGapAfterFirst++;
            // Check if a directory block starts right after this blank separator
            const dirRightHere = directoryBlocksOnSheet.some(
              (b) => b.nameColIdx === c + 1 || b.nameColIdx === c + 2
            );
            if (dirRightHere || blankGapAfterFirst >= 2) break;
          }
          continue;
        }

        blankGapAfterFirst = 0;
        if (isNameHeader(norm) || isEmailHeader(norm) || isBandHeader(norm)) {
          if (found.length > 0) break;
          continue;
        }

        const codigo = normalizeSocietyCodeClean(raw);
        if (codigo) {
          found.push({
            colIdx: c,
            codigo,
            nombre: codigo,
          });
        }
      }
      return found;
    };

    const nextRowSocieties = r + 1 < rows.length ? collectSocietiesOnRow(r + 1) : [];
    const sameRowSocieties = collectSocietiesOnRow(r);

    // Merged 2-row header: Row r has ACTIVIDADES + SOCIEDAD/RESPONSABLE, Row r+1 has individual society names
    const useNextRowAsSocietyHeaders =
      (hasBand && nextRowSocieties.length > 0) ||
      (sameRowSocieties.length === 0 && nextRowSocieties.length > 0) ||
      (nextRowSocieties.length > sameRowSocieties.length && !cleanCellStr(nextRow[actCol]));

    const societyHeaderRowIdx = useNextRowAsSocietyHeaders ? r + 1 : r;
    const societyCols = useNextRowAsSocietyHeaders ? nextRowSocieties : sameRowSocieties;
    const dataStartRowIdx = Math.max(
      r + 1,
      societyHeaderRowIdx + 1,
      perColNext !== -1 || diasColNext !== -1 ? r + 2 : r + 1
    );

    if (societyCols.length > 0) {
      return {
        actCol,
        perCol: effectivePerCol,
        diasCol: effectiveDiasCol,
        societyHeaderRowIdx,
        dataStartRowIdx,
        societyCols,
      };
    }
  }

  return null;
};

export const detectLikelyMatrixSheetIndex = (sheets: BulkSheetInput[]): number => {
  for (let i = 0; i < sheets.length; i++) {
    const dirBlocks = extractDirectoryBlocksFromSheet(sheets[i]);
    if (detectMatrixLayout(sheets[i].rows, dirBlocks)) {
      return i;
    }
  }
  return 0;
};

export const parseActivitiesBulkSource = (params: {
  sheets: BulkSheetInput[];
  preferredMatrixSheetIndex?: number;
  extraDirectoryRows?: unknown[][];
  existingWorkspace: ActivitiesWorkspaceData;
  mode: BulkImportMode;
  responsibleEmailOverrides?: Record<string, string>;
  societyCountryOverrides?: Record<string, string>;
}): ActivitiesBulkImportResult => {
  const {
    sheets,
    extraDirectoryRows,
    existingWorkspace,
    mode,
    responsibleEmailOverrides = {},
    societyCountryOverrides = {},
  } = params;

  if (sheets.length === 0) {
    throw new Error('No se encontraron hojas o filas para analizar.');
  }

  const preferredIdx =
    typeof params.preferredMatrixSheetIndex === 'number' &&
    params.preferredMatrixSheetIndex >= 0 &&
    params.preferredMatrixSheetIndex < sheets.length
      ? params.preferredMatrixSheetIndex
      : detectLikelyMatrixSheetIndex(sheets);

  const matrixSheet = sheets[preferredIdx];
  const matrixSheetDirBlocks = extractDirectoryBlocksFromSheet(matrixSheet);
  const layout = detectMatrixLayout(matrixSheet.rows, matrixSheetDirBlocks);

  if (!layout) {
    throw new Error(
      `No se detectó la estructura de matriz en "${matrixSheet.title}". Asegúrate de incluir las columnas ACTIVIDADES, PERIODICIDAD, DIAS HABILES y las columnas de sociedades.`
    );
  }

  // 1. Gather NOMBRE -> CORREO directory across ALL sheets + optional secondary pasted table
  const directoryMap = new Map<string, ParsedBulkDirectoryEntry>();
  const registerDirEntries = (entries: ParsedBulkDirectoryEntry[]) => {
    entries.forEach((entry) => {
      if (!entry.key) return;
      const existing = directoryMap.get(entry.key);
      if (!existing || (!existing.email && entry.email)) {
        directoryMap.set(entry.key, entry);
      }
    });
  };

  sheets.forEach((sheet) => {
    extractDirectoryBlocksFromSheet(sheet).forEach((b) => registerDirEntries(b.entries));
  });

  if (extraDirectoryRows && extraDirectoryRows.length > 0) {
    const extraSheet: BulkSheetInput = { title: 'Directorio pegado', rows: extraDirectoryRows };
    const blocks = extractDirectoryBlocksFromSheet(extraSheet);
    if (blocks.length > 0) {
      blocks.forEach((b) => registerDirEntries(b.entries));
    } else {
      // Fallback: treat 2-column pasted rows without headers as [Nombre, Correo]
      const fallbackEntries: ParsedBulkDirectoryEntry[] = [];
      extraDirectoryRows.forEach((r) => {
        const c0 = cleanCellStr(r[0]);
        const c1 = normalizeEmail(cleanCellStr(r[1]));
        if (c0 && c1.includes('@') && !isNameHeader(stripAccentsAndLower(c0))) {
          fallbackEntries.push({
            key: normalizePersonKey(c0),
            nombre: c0,
            email: c1,
            sourceTab: 'Directorio pegado',
          });
        }
      });
      registerDirEntries(fallbackEntries);
    }
  }

  const warnings: string[] = [];

  // Map existing workspace catalog for smart ID/metadata preservation
  const existingSocByMatchKey = new Map<string, ActivitySociety>();
  existingWorkspace.societies.forEach((s) => {
    existingSocByMatchKey.set(normalizeSocietyMatchKey(s.codigo), s);
    existingSocByMatchKey.set(normalizeSocietyMatchKey(s.nombre), s);
  });

  const existingRespByKey = new Map<string, ActivityResponsible>();
  const existingRespByEmail = new Map<string, ActivityResponsible>();
  existingWorkspace.responsibles.forEach((r) => {
    const nk = normalizePersonKey(r.nombre);
    if (nk) existingRespByKey.set(nk, r);
    const em = normalizeEmail(r.email);
    if (em) existingRespByEmail.set(em, r);
  });

  const existingActByKey = new Map<string, ActivityTemplate>();
  existingWorkspace.activities.forEach((a) => {
    existingActByKey.set(normalizeActivityKey(a.nombre), a);
  });

  // 2. Deduplicate society columns cleanly
  const dedupedSocietyCols: { colIdx: number; codigo: string; nombre: string; pais: string; isExisting: boolean; existingSoc?: ActivitySociety }[] = [];
  const seenSocMatch = new Set<string>();
  layout.societyCols.forEach((col) => {
    const matchKey = normalizeSocietyMatchKey(col.codigo);
    if (!matchKey || seenSocMatch.has(matchKey)) return;
    seenSocMatch.add(matchKey);

    const existingSoc = existingSocByMatchKey.get(matchKey);
    const canonicalCode = existingSoc
      ? normalizeSocietyCodeClean(existingSoc.codigo)
      : col.codigo;
    const overridePais = societyCountryOverrides[canonicalCode];
    const pais = normalizeActivityCountry(overridePais || existingSoc?.pais || DEFAULT_ACTIVITY_COUNTRY);

    dedupedSocietyCols.push({
      colIdx: col.colIdx,
      codigo: canonicalCode,
      nombre: existingSoc?.nombre || col.nombre,
      pais,
      isExisting: Boolean(existingSoc),
      existingSoc,
    });
  });

  // 3. Parse all activity rows & collect referenced people
  interface RawParsedRow {
    nombre: string;
    periodicidad: ActivityPeriodicity;
    diaSugerido: number;
    defaultedDay: boolean;
    cellsBySociety: Record<string, string[]>; // societyCode -> personKeys[]
  }

  const parsedRows: RawParsedRow[] = [];
  const discoveredPeople = new Map<
    string,
    {
      key: string;
      nombre: string;
      email: string;
      assignedCellsCount: number;
      societies: Set<string>;
    }
  >();

  // Pre-seed all people present in the NOMBRE/CORREO directory so unused responsibles are still imported cleanly
  directoryMap.forEach((dirEntry) => {
    const overrideEmail = normalizeEmail(responsibleEmailOverrides[dirEntry.key] || '');
    const email = (overrideEmail.includes('@') ? overrideEmail : '') || dirEntry.email;
    discoveredPeople.set(dirEntry.key, {
      key: dirEntry.key,
      nombre: dirEntry.nombre,
      email,
      assignedCellsCount: 0,
      societies: new Set<string>(),
    });
  });

  const registerPerson = (rawName: string, societyCode?: string): string => {
    const key = normalizePersonKey(rawName);
    const dirMatch = directoryMap.get(key);
    const existingByName = existingRespByKey.get(key);
    const existingByDirEmail = dirMatch?.email ? existingRespByEmail.get(dirMatch.email) : undefined;
    const matchedExisting = existingByDirEmail || existingByName;

    const overrideEmail = normalizeEmail(responsibleEmailOverrides[key] || '');
    const resolvedEmail =
      (overrideEmail.includes('@') ? overrideEmail : '') ||
      dirMatch?.email ||
      normalizeEmail(matchedExisting?.email || '');

    const current = discoveredPeople.get(key);
    if (current) {
      if (societyCode) {
        current.assignedCellsCount += 1;
        current.societies.add(societyCode);
      }
      if (!current.email && resolvedEmail) {
        current.email = resolvedEmail;
      }
      return key;
    }

    const displayNombre = dirMatch?.nombre || rawName;
    discoveredPeople.set(key, {
      key,
      nombre: displayNombre,
      email: resolvedEmail,
      assignedCellsCount: societyCode ? 1 : 0,
      societies: societyCode ? new Set([societyCode]) : new Set(),
    });
    return key;
  };

  let blankDaysCount = 0;
  let unrecognizedPeriodicityCount = 0;
  let zeroAssignmentRowsCount = 0;

  for (let r = layout.dataStartRowIdx; r < matrixSheet.rows.length; r++) {
    const row = matrixSheet.rows[r] || [];
    const rawActivityName = cleanCellStr(row[layout.actCol]);
    if (!rawActivityName) continue;

    // Skip repeated header rows if user pasted multiple header blocks
    const normAct = stripAccentsAndLower(rawActivityName);
    if (isActivityColHeader(normAct)) continue;

    const periodicityRaw = cleanCellStr(row[layout.perCol]);
    const periodicityRes = parsePeriodicityValue(periodicityRaw);
    if (periodicityRaw && !periodicityRes.recognized) {
      unrecognizedPeriodicityCount++;
    }

    const daysRaw = cleanCellStr(row[layout.diasCol]);
    const dayRes = parseBusinessDayValue(daysRaw, periodicityRes.value);
    if (dayRes.defaulted) {
      blankDaysCount++;
    }

    const cellsBySociety: Record<string, string[]> = {};
    let rowAssignedCount = 0;

    dedupedSocietyCols.forEach((socCol) => {
      const rawCell = cleanCellStr(row[socCol.colIdx]);
      if (!rawCell) return;
      const personNames = splitResponsibleCellNames(rawCell);
      if (personNames.length === 0) return;

      const keys: string[] = [];
      personNames.forEach((pName) => {
        const pKey = registerPerson(pName, socCol.codigo);
        if (!keys.includes(pKey)) keys.push(pKey);
      });

      if (keys.length > 0) {
        cellsBySociety[socCol.codigo] = keys;
        rowAssignedCount++;
      }
    });

    if (rowAssignedCount === 0) {
      zeroAssignmentRowsCount++;
    }

    parsedRows.push({
      nombre: rawActivityName.toUpperCase().slice(0, 180),
      periodicidad: periodicityRes.value,
      diaSugerido: dayRes.dia,
      defaultedDay: dayRes.defaulted,
      cellsBySociety,
    });
  }

  if (parsedRows.length === 0) {
    throw new Error('No se encontraron filas de actividades válidas debajo del encabezado.');
  }

  if (blankDaysCount > 0) {
    warnings.push(
      `${blankDaysCount} actividad(es) tenían la columna DÍAS HÁBILES vacía y tomaron valor por defecto (31 / Último hábil para ANUAL, 10 para las demás).`
    );
  }
  if (unrecognizedPeriodicityCount > 0) {
    warnings.push(
      `${unrecognizedPeriodicityCount} actividad(es) tenían una periodicidad no estándar y se asignaron como MENSUAL.`
    );
  }
  if (zeroAssignmentRowsCount > 0) {
    warnings.push(
      `${zeroAssignmentRowsCount} actividad(es) no tienen ningún responsable asignado en las columnas de sociedades (quedarán visibles solo para administradores hasta asignarles responsables).`
    );
  }

  // 4. Materialize Responsibles (assign deterministic or preserved IDs)
  const usedRespIds = new Set<string>();
  const keyToRespId = new Map<string, string>();
  const parsedResponsiblesPreview: ParsedBulkResponsiblePreview[] = [];
  const nextResponsiblesImported: ActivityResponsible[] = [];

  Array.from(discoveredPeople.values()).forEach((person, idx) => {
    const existing =
      (person.email ? existingRespByEmail.get(person.email) : undefined) ||
      existingRespByKey.get(person.key);

    let respId = existing?.id || `resp-${slugifyId(person.nombre, `u${idx + 1}`)}`;
    while (usedRespIds.has(respId)) {
      respId = `${respId}-${idx + 1}`;
    }
    usedRespIds.add(respId);
    keyToRespId.set(person.key, respId);

    const record: ActivityResponsible = {
      id: respId,
      nombre: person.nombre.slice(0, 120),
      email: normalizeEmail(person.email).slice(0, 160),
      cargo: existing?.cargo || 'Analista Contable',
      ...(existing?.notificarA?.length ? { notificarA: existing.notificarA } : {}),
      activo: true,
    };

    nextResponsiblesImported.push(record);
    parsedResponsiblesPreview.push({
      key: person.key,
      id: respId,
      nombre: record.nombre,
      email: record.email,
      hasMissingEmail: !record.email || !record.email.includes('@'),
      assignedCellsCount: person.assignedCellsCount,
      societies: Array.from(person.societies),
      isExisting: Boolean(existing),
    });
  });

  const missingEmailKeys = parsedResponsiblesPreview
    .filter((r) => r.hasMissingEmail)
    .map((r) => r.key);
  if (missingEmailKeys.length > 0) {
    warnings.push(
      `${missingEmailKeys.length} responsable(s) no tienen correo asignado en la tabla NOMBRE/CORREO. Puedes completarlo directamente en la vista previa antes de aplicar.`
    );
  }

  // 5. Materialize Societies (with society-level default responsibles derived strictly from matrix columns)
  const usedSocIds = new Set<string>();
  const nextSocietiesImported: ActivitySociety[] = [];
  const parsedSocietiesPreview: ParsedBulkSocietyPreview[] = [];

  dedupedSocietyCols.forEach((socCol, idx) => {
    const respIdsInSoc = new Set<string>();
    let activitiesInSocCount = 0;
    parsedRows.forEach((row) => {
      const pKeys = row.cellsBySociety[socCol.codigo] || [];
      if (pKeys.length > 0) {
        activitiesInSocCount++;
        pKeys.forEach((pk) => {
          const rid = keyToRespId.get(pk);
          if (rid) respIdsInSoc.add(rid);
        });
      }
    });

    let socId =
      socCol.existingSoc?.id || `soc-${slugifyId(socCol.codigo, `s${idx + 1}`)}`;
    while (usedSocIds.has(socId)) {
      socId = `${socId}-${idx + 1}`;
    }
    usedSocIds.add(socId);

    const societyRec: ActivitySociety = {
      id: socId,
      codigo: socCol.codigo,
      nombre: socCol.nombre.slice(0, 120),
      pais: socCol.pais,
      responsablesIds: Array.from(respIdsInSoc),
      ...(socCol.existingSoc?.notificarA?.length
        ? { notificarA: socCol.existingSoc.notificarA }
        : {}),
      activa: true,
    };

    nextSocietiesImported.push(societyRec);
    parsedSocietiesPreview.push({
      codigo: societyRec.codigo,
      nombre: societyRec.nombre,
      pais: socCol.pais,
      assignedResponsiblesCount: respIdsInSoc.size,
      assignedActivitiesCount: activitiesInSocCount,
      isExisting: socCol.isExisting,
    });
  });

  // 6. Materialize Activities (strictly `aplicarATodosResponsables: false` so unassigned cells stay unassigned)
  const usedActIds = new Set<string>();
  const respNameById = new Map(nextResponsiblesImported.map((r) => [r.id, r.nombre]));
  const nextActivitiesImported: ActivityTemplate[] = [];
  const parsedActivitiesPreview: ParsedBulkActivityPreview[] = [];
  let totalAssignedCells = 0;

  parsedRows.forEach((row, idx) => {
    const actMatchKey = normalizeActivityKey(row.nombre);
    const existingAct = existingActByKey.get(actMatchKey);

    let actId = existingAct?.id || `act-${slugifyId(row.nombre, `a${idx + 1}`)}`;
    while (usedActIds.has(actId)) {
      actId = `${actId}-${idx + 1}`;
    }
    usedActIds.add(actId);

    const responsablesPorSociedad: Record<string, string[]> = {};
    const sampleRespNames = new Set<string>();
    let assignedSocCount = 0;

    Object.entries(row.cellsBySociety).forEach(([socCode, pKeys]) => {
      const rIds = pKeys
        .map((pk) => keyToRespId.get(pk))
        .filter((id): id is string => Boolean(id));
      if (rIds.length > 0) {
        responsablesPorSociedad[socCode] = rIds;
        assignedSocCount++;
        totalAssignedCells++;
        rIds.forEach((rid) => {
          const nm = respNameById.get(rid);
          if (nm) sampleRespNames.add(nm);
        });
      }
    });

    const template: ActivityTemplate = {
      id: actId,
      nombre: row.nombre,
      periodicidad: row.periodicidad,
      diaSugerido: row.diaSugerido,
      descripcion: existingAct?.descripcion || '',
      responsablesPorSociedad,
      aplicarATodosResponsables: false,
      ...(typeof existingAct?.esProcesoAgrupado === 'boolean'
        ? { esProcesoAgrupado: existingAct.esProcesoAgrupado }
        : {}),
      ...(existingAct?.notificarAdicionales?.length
        ? { notificarAdicionales: existingAct.notificarAdicionales }
        : {}),
      activa: true,
    };

    nextActivitiesImported.push(template);
    parsedActivitiesPreview.push({
      id: template.id,
      nombre: template.nombre,
      periodicidad: template.periodicidad,
      diaSugerido: template.diaSugerido,
      defaultedDay: row.defaultedDay,
      assignedSocietiesCount: assignedSocCount,
      sampleResponsibles: Array.from(sampleRespNames).slice(0, 4),
      isExisting: Boolean(existingAct),
    });
  });

  // 7. Merge or Replace against existingWorkspace cleanly, preserving valid executions
  let finalSocieties: ActivitySociety[];
  let finalResponsibles: ActivityResponsible[];
  let finalActivities: ActivityTemplate[];

  if (mode === 'replace') {
    finalSocieties = nextSocietiesImported;
    finalResponsibles = nextResponsiblesImported;
    finalActivities = nextActivitiesImported;
  } else {
    // Merge Responsibles
    const mergedResps = [...existingWorkspace.responsibles];
    const respIdxById = new Map<string, number>();
    mergedResps.forEach((r, i) => respIdxById.set(r.id, i));
    nextResponsiblesImported.forEach((imp) => {
      const existingIdx = respIdxById.get(imp.id);
      if (existingIdx !== undefined) {
        mergedResps[existingIdx] = {
          ...mergedResps[existingIdx],
          nombre: imp.nombre,
          email: imp.email || mergedResps[existingIdx].email,
          activo: true,
        };
      } else {
        respIdxById.set(imp.id, mergedResps.length);
        mergedResps.push(imp);
      }
    });
    finalResponsibles = mergedResps;

    // Merge Societies
    const mergedSocs = [...existingWorkspace.societies];
    const socIdxByMatch = new Map<string, number>();
    mergedSocs.forEach((s, i) => socIdxByMatch.set(normalizeSocietyMatchKey(s.codigo), i));
    nextSocietiesImported.forEach((imp) => {
      const existingIdx = socIdxByMatch.get(normalizeSocietyMatchKey(imp.codigo));
      if (existingIdx !== undefined) {
        const prevSoc = mergedSocs[existingIdx];
        const mergedIds = Array.from(
          new Set([...(prevSoc.responsablesIds || []), ...(imp.responsablesIds || [])])
        );
        mergedSocs[existingIdx] = {
          ...prevSoc,
          pais: societyCountryOverrides[imp.codigo] ? imp.pais : prevSoc.pais || imp.pais,
          responsablesIds: mergedIds,
          activa: true,
        };
      } else {
        socIdxByMatch.set(normalizeSocietyMatchKey(imp.codigo), mergedSocs.length);
        mergedSocs.push(imp);
      }
    });
    finalSocieties = mergedSocs;

    // Merge Activities
    const mergedActs = [...existingWorkspace.activities];
    const actIdxByKey = new Map<string, number>();
    mergedActs.forEach((a, i) => actIdxByKey.set(normalizeActivityKey(a.nombre), i));
    nextActivitiesImported.forEach((imp) => {
      const existingIdx = actIdxByKey.get(normalizeActivityKey(imp.nombre));
      if (existingIdx !== undefined) {
        const prevAct = mergedActs[existingIdx];
        mergedActs[existingIdx] = {
          ...prevAct,
          periodicidad: imp.periodicidad,
          diaSugerido: imp.diaSugerido,
          aplicarATodosResponsables: false,
          responsablesPorSociedad: {
            ...(prevAct.responsablesPorSociedad || {}),
            ...imp.responsablesPorSociedad,
          },
          activa: true,
        };
      } else {
        actIdxByKey.set(normalizeActivityKey(imp.nombre), mergedActs.length);
        mergedActs.push(imp);
      }
    });
    finalActivities = mergedActs;
  }

  // Enforce Firestore document array limits
  if (finalSocieties.length > 100) {
    warnings.push(`Se limitaron las sociedades a 100 (límite de nube).`);
    finalSocieties = finalSocieties.slice(0, 100);
  }
  if (finalResponsibles.length > 200) {
    warnings.push(`Se limitaron los responsables a 200 (límite de nube).`);
    finalResponsibles = finalResponsibles.slice(0, 200);
  }
  if (finalActivities.length > 200) {
    warnings.push(`Se limitaron las actividades a 200 (límite de nube).`);
    finalActivities = finalActivities.slice(0, 200);
  }

  // Preserve matching executions & closures
  const validActIds = new Set(finalActivities.map((a) => a.id));
  const validSocCodes = new Set(finalSocieties.map((s) => s.codigo));
  const preservedExecutions: Record<string, ActivityExecutionRecord> = {};
  Object.entries(existingWorkspace.executions || {}).forEach(([execId, rec]) => {
    if (isClosureExecutionId(execId)) {
      preservedExecutions[execId] = rec;
      return;
    }
    if (mode === 'merge') {
      preservedExecutions[execId] = rec;
      return;
    }
    if (
      validActIds.has(rec.activityId) &&
      (validSocCodes.has(rec.societyCode) || rec.societyCode === GROUPED_SOCIETY_CODE)
    ) {
      preservedExecutions[
        makeExecutionId(rec.periodKey, rec.activityId, rec.societyCode)
      ] = rec;
    }
  });

  const nextWorkspace: ActivitiesWorkspaceData = {
    ...existingWorkspace,
    societies: finalSocieties,
    responsibles: finalResponsibles,
    activities: finalActivities,
    executions: preservedExecutions,
    hasUnsavedChanges: true,
  };

  return {
    matrixSheetTitle: matrixSheet.title,
    societies: parsedSocietiesPreview,
    responsibles: parsedResponsiblesPreview,
    activities: parsedActivitiesPreview,
    totalAssignedCells,
    missingEmailKeys,
    warnings,
    nextWorkspace,
  };
};

export const downloadActivitiesBulkTemplate = (): void => {
  const rows: string[][] = [
    [
      'ACTIVIDADES',
      'PERIODICIDAD',
      'DIAS HABILES',
      'SOCIEDAD/RESPONSABLE',
      '',
      '',
      '',
      '',
      '',
      '',
    ],
    ['', '', '', 'PREMEX', 'ADIQUIM', 'NUTREO', '', 'NOMBRE', 'CORREO'],
    [
      'REGISTRO DE GASTOS WM',
      'MENSUAL',
      '2 Dias habiles',
      'Alejandra Valencia',
      'Veronica Atehortua',
      'Laura Franco',
      '',
      'Alejandra Valencia',
      'apoyocontable@premexcorp.com',
    ],
    [
      'REGISTRO DE TARJETAS DE CREDITO',
      'MENSUAL',
      '2 Dias habiles',
      'Leydi Gomez/Laura Franco',
      'Alejandro Atehortua',
      'Kelly Marín',
      '',
      'Veronica Atehortua',
      'veronica.atehortua@premexcorp.com',
    ],
    [
      'EJECUCIÓN DEPRECIACIÓN',
      'MENSUAL',
      'Ultimo dia habil del mes',
      'Diana Rubiano',
      'Diana Rubiano',
      'Diana Rubiano',
      '',
      'Laura Franco',
      'laura.franco@premexcorp.com',
    ],
    [
      'METRICAS',
      'SEMESTRAL',
      '7 Dias habiles',
      'Diana Rubiano',
      'Alejandro Atehortua',
      'Kelly Marín',
      '',
      'Diana Rubiano',
      'diana.rubiano@premexcorp.com',
    ],
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [
    { wch: 36 },
    { wch: 15 },
    { wch: 24 },
    { wch: 24 },
    { wch: 24 },
    { wch: 24 },
    { wch: 4 },
    { wch: 24 },
    { wch: 34 },
  ];
  ws['!merges'] = [{ s: { r: 0, c: 3 }, e: { r: 0, c: 5 } }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Matriz Actividades');
  XLSX.writeFile(wb, 'Plantilla_Carga_Masiva_Actividades.xlsx');
};
