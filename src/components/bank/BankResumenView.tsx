import React, { useMemo, useState, useEffect } from 'react';
import {
  Building2,
  CheckCircle2,
  AlertTriangle,
  Search,
  UploadCloud,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Layers,
  Landmark,
  ArrowLeft,
  ArrowRight,
  X,
} from 'lucide-react';
import {
  BankAccount,
  BankMatchGroup,
  BankReconciliationSummary,
  BankSociety,
  BankStatementItem,
  BankTab,
  BookLedgerItem,
  SapOpenItem,
} from '../../types';
import {
  computeBankReconciliationSummary,
  formatBankMoney,
  getBankBrandMeta,
} from '../../utils/bankReconciliation';
import { AddReconcilingItemPayload, BankOfficialSheet } from './BankOfficialSheet';

interface BankResumenViewProps {
  societies: BankSociety[];
  accounts: BankAccount[];
  selectedAccountId: string;
  onSelectAccountId: (id: string) => void;
  focusTrigger?: number;
  summary: BankReconciliationSummary;
  sapOpenItems: SapOpenItem[];
  statementItems: BankStatementItem[];
  ledgerItems: BookLedgerItem[];
  matches: BankMatchGroup[];
  selectedMonth: string;
  onNavigateTab: (tab: BankTab) => void;
  onOpenAccountPartidas: (accountId: string) => void;
  onUpdateSaldoExtracto: (accountId: string, newExtracto: number) => void;
  onSyncExtractoToCta00: (accountId: string) => void;
  onUpdateMonthlyBalances: (
    accountId: string,
    patch: {
      saldoLibros: number;
      saldoExtracto: number;
      saldoCuenta00?: number;
      saldoCuenta01?: number;
      saldoCuenta02?: number;
      fechaCorte: string;
    }
  ) => void;
  onAddReconcilingItem: (accountId: string, payload: AddReconcilingItemPayload) => void;
  onDeleteLineItem: (source: 'sap' | 'bank' | 'ledger', itemId: string) => void;
  onOpenExportModal: (opts: {
    format: 'excel' | 'pdf';
    mode: 'individual' | 'masivo';
    societyKey?: string;
    accountId?: string;
  }) => void;
  onOpenEmailModal: (opts?: {
    societyKey?: string;
    accountId?: string;
  }) => void;
  isReadOnly?: boolean;
}

type CardStatusFilter = 'ALL' | 'DIFF' | 'OK';

const getAccountSocietyKey = (acc: BankAccount): string =>
  (acc.codigoSociedad || acc.sociedad || '').trim().toUpperCase();

export const BankResumenView: React.FC<BankResumenViewProps> = ({
  societies,
  accounts,
  selectedAccountId,
  onSelectAccountId,
  focusTrigger = 0,
  summary,
  sapOpenItems,
  statementItems,
  ledgerItems,
  matches,
  selectedMonth,
  onNavigateTab,
  onOpenAccountPartidas,
  onUpdateSaldoExtracto,
  onSyncExtractoToCta00,
  onUpdateMonthlyBalances,
  onAddReconcilingItem,
  onDeleteLineItem,
  onOpenExportModal,
  isReadOnly = false,
}) => {
  const [selectedSocietyKey, setSelectedSocietyKey] = useState<string>('ALL');
  const [societySearch, setSocietySearch] = useState('');
  const [bankSearch, setBankSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<CardStatusFilter>('ALL');
  const [isAccountFocused, setIsAccountFocused] = useState<boolean>(() => accounts.length === 1);
  const [isConsolidatedOpen, setIsConsolidatedOpen] = useState(false);
  const [batchDrafts, setBatchDrafts] = useState<Record<string, string>>({});

  // Compute summaries for every visible account for the active period
  const allAccountSummaries = useMemo(() => {
    return accounts.map((acc) => ({
      account: acc,
      summary: computeBankReconciliationSummary(
        acc,
        statementItems,
        ledgerItems,
        matches,
        selectedMonth,
        sapOpenItems
      ),
    }));
  }, [accounts, statementItems, ledgerItems, matches, selectedMonth, sapOpenItems]);

  // Unified society list combining BankSociety catalog + any societies referenced by accounts
  const societyButtons = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        codigoSociedad: string;
        nombre: string;
        pais: string;
        moneda: string;
        totalAccounts: number;
        squaredAccounts: number;
        diffAccounts: number;
      }
    >();

    societies.forEach((s) => {
      const key = s.codigoSociedad.trim().toUpperCase();
      map.set(key, {
        key,
        codigoSociedad: s.codigoSociedad,
        nombre: s.nombre,
        pais: s.pais,
        moneda: s.moneda,
        totalAccounts: 0,
        squaredAccounts: 0,
        diffAccounts: 0,
      });
    });

    allAccountSummaries.forEach(({ account, summary: accSum }) => {
      const key = getAccountSocietyKey(account);
      if (!map.has(key)) {
        map.set(key, {
          key,
          codigoSociedad: account.codigoSociedad || '',
          nombre: account.sociedad,
          pais: account.pais,
          moneda: account.moneda,
          totalAccounts: 0,
          squaredAccounts: 0,
          diffAccounts: 0,
        });
      }
      const entry = map.get(key)!;
      entry.totalAccounts += 1;
      if (Math.abs(accSum.diferenciaNeta) <= 1) {
        entry.squaredAccounts += 1;
      } else {
        entry.diffAccounts += 1;
      }
    });

    return Array.from(map.values()).filter((s) => s.totalAccounts > 0 || societies.length > 0);
  }, [societies, allAccountSummaries]);

  const filteredSocietyButtons = useMemo(() => {
    const q = societySearch.trim().toLowerCase();
    if (!q) return societyButtons;
    return societyButtons.filter(
      (s) =>
        s.nombre.toLowerCase().includes(q) ||
        s.codigoSociedad.toLowerCase().includes(q) ||
        s.pais.toLowerCase().includes(q) ||
        s.moneda.toLowerCase().includes(q)
    );
  }, [societyButtons, societySearch]);

  const selectedSocietyMeta = useMemo(
    () => societyButtons.find((s) => s.key === selectedSocietyKey) || null,
    [societyButtons, selectedSocietyKey]
  );

  // Accounts filtered by society
  const societyScopedSummaries = useMemo(() => {
    if (selectedSocietyKey === 'ALL') return allAccountSummaries;
    return allAccountSummaries.filter(
      ({ account }) => getAccountSocietyKey(account) === selectedSocietyKey
    );
  }, [allAccountSummaries, selectedSocietyKey]);

  // Accounts filtered by search + status filter for the interactive cards grid
  const visibleBankCards = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    return societyScopedSummaries.filter(({ account, summary: s }) => {
      const isOk = Math.abs(s.diferenciaNeta) <= 1;
      if (statusFilter === 'OK' && !isOk) return false;
      if (statusFilter === 'DIFF' && isOk) return false;
      if (!q) return true;
      return (
        account.banco.toLowerCase().includes(q) ||
        account.numeroCuenta.toLowerCase().includes(q) ||
        account.sociedad.toLowerCase().includes(q) ||
        (account.codigoSociedad || '').toLowerCase().includes(q) ||
        (account.cuentaMayor00 || '').toLowerCase().includes(q) ||
        (account.productoCuenta || '').toLowerCase().includes(q)
      );
    });
  }, [societyScopedSummaries, bankSearch, statusFilter]);

  // External focus trigger (Header dropdown, Cuentas "Abrir", or SAP import)
  useEffect(() => {
    if (focusTrigger <= 0) return;
    const targetAcc = accounts.find((a) => a.id === selectedAccountId);
    if (targetAcc) {
      const socKey = getAccountSocietyKey(targetAcc);
      if (socKey) setSelectedSocietyKey(socKey);
      setIsAccountFocused(true);
    }
  }, [focusTrigger, selectedAccountId, accounts]);

  // Auto-focus if only 1 account exists
  useEffect(() => {
    if (accounts.length === 1) {
      setIsAccountFocused(true);
    }
  }, [accounts.length]);

  // When user switches Society filter, ensure an account from that society is selected
  useEffect(() => {
    if (selectedSocietyKey === 'ALL') return;
    const stillVisible = societyScopedSummaries.some(
      ({ account }) => account.id === selectedAccountId
    );
    if (!stillVisible && societyScopedSummaries.length > 0) {
      onSelectAccountId(societyScopedSummaries[0].account.id);
    }
  }, [selectedSocietyKey, societyScopedSummaries, selectedAccountId, onSelectAccountId]);

  const scopeStats = useMemo(() => {
    const total = societyScopedSummaries.length;
    const squared = societyScopedSummaries.filter(
      ({ summary: s }) => Math.abs(s.diferenciaNeta) <= 1
    ).length;
    return { total, squared, pending: total - squared };
  }, [societyScopedSummaries]);

  const activeAccount = summary.account;

  const handleSelectSociety = (key: string) => {
    setSelectedSocietyKey(key);
    setSocietySearch('');
    setBankSearch('');
    if (key !== 'ALL') {
      const matching = allAccountSummaries.filter(
        ({ account }) => getAccountSocietyKey(account) === key
      );
      if (matching.length === 1) {
        onSelectAccountId(matching[0].account.id);
        setIsAccountFocused(true);
        return;
      }
    }
    setIsAccountFocused(false);
  };

  const handleFocusAccount = (acc: BankAccount) => {
    onSelectAccountId(acc.id);
    const socKey = getAccountSocietyKey(acc);
    if (socKey) {
      setSelectedSocietyKey(socKey);
    }
    setBankSearch('');
    setIsAccountFocused(true);
  };

  const handleBackToAccountList = () => {
    setIsAccountFocused(false);
  };

  const handleBackToSocietyList = () => {
    setSelectedSocietyKey('ALL');
    setSocietySearch('');
    setBankSearch('');
    setStatusFilter('ALL');
    setIsAccountFocused(false);
  };

  const commitBatchExtracto = (accId: string, currentVal: number) => {
    const raw = batchDrafts[accId];
    if (raw === undefined) return;
    const parsed = Number(raw);
    setBatchDrafts((prev) => {
      const next = { ...prev };
      delete next[accId];
      return next;
    });
    if (!Number.isFinite(parsed)) return;
    const rounded = Math.round(parsed * 100) / 100;
    if (Math.abs(rounded - currentVal) > 0.001) {
      onUpdateSaldoExtracto(accId, rounded);
    }
  };

  if (accounts.length === 0) {
    return (
      <div className="bg-white rounded-2xl border border-stone-200 p-10 text-center space-y-4">
        <div className="w-12 h-12 rounded-xl bg-teal-50 text-teal-800 flex items-center justify-center mx-auto">
          <Landmark className="w-6 h-6" />
        </div>
        <div>
          <h3 className="text-base font-bold text-slate-900">
            Aún no hay cuentas bancarias configuradas
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
            Carga el Balance SAP o configura tus sociedades y cuentas bancarias para iniciar.
          </p>
        </div>
        {!isReadOnly && (
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => onNavigateTab('carga')}
              className="inline-flex items-center gap-2 px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
            >
              <UploadCloud className="w-4 h-4" />
              <span>Cargar Balance / Partidas SAP</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('cuentas')}
              className="inline-flex items-center gap-2 px-4 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
            >
              <Building2 className="w-4 h-4" />
              <span>Configurar Sociedades y Cuentas</span>
            </button>
          </div>
        )}
      </div>
    );
  }

  const activeAccountIsOk = Math.abs(summary.diferenciaNeta) <= 1;
  const activeAccountBrand = activeAccount ? getBankBrandMeta(activeAccount.banco) : null;

  return (
    <div className="space-y-5">
      {/* ======================================================================== */}
      {/* MODO EXPLORACIÓN: Selección progresiva de Sociedad -> Cuenta Bancaria     */}
      {/* ======================================================================== */}
      {!isAccountFocused && (
        <>
          {/* BLOQUE 1: Selector / Buscador de Sociedad */}
          <section className="bg-white rounded-2xl border border-stone-200/90 p-4 sm:p-5 space-y-4 print:hidden">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                  <Building2 className="w-3.5 h-3.5 text-teal-700" />
                  <span>
                    {selectedSocietyKey === 'ALL'
                      ? '1. Busca o selecciona una Sociedad'
                      : 'Sociedad seleccionada'}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                  <span>
                    <strong className="text-slate-900 font-mono tabular-nums">
                      {scopeStats.total}
                    </strong>{' '}
                    cuenta(s)
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-emerald-700 font-semibold">
                    <strong className="font-mono tabular-nums">{scopeStats.squared}</strong>{' '}
                    cuadrada(s)
                  </span>
                  {scopeStats.pending > 0 && (
                    <>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-rose-700 font-semibold">
                        <strong className="font-mono tabular-nums">{scopeStats.pending}</strong> con
                        diferencia
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
                {activeAccount && (
                  <button
                    type="button"
                    onClick={() => handleFocusAccount(activeAccount)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Ver conciliación: {activeAccount.banco}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
                {!isReadOnly && (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('carga')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#141820] hover:bg-teal-800 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>Cargar Balance / Partidas</span>
                  </button>
                )}
              </div>
            </div>

            {selectedSocietyKey !== 'ALL' && selectedSocietyMeta ? (
              /* Cuando ya se seleccionó una sociedad, se ocultan las demás sociedades */
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-stone-50 border border-stone-200">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#141820] text-white flex items-center justify-center font-mono font-bold text-xs shrink-0">
                    {selectedSocietyMeta.codigoSociedad || 'SOC'}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate">
                      {selectedSocietyMeta.nombre}
                    </div>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2">
                      <span>{selectedSocietyMeta.pais}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{selectedSocietyMeta.moneda}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {selectedSocietyMeta.squaredAccounts}/{selectedSocietyMeta.totalAccounts}{' '}
                        cuadradas
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleBackToSocietyList}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-stone-100 border border-stone-300 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-teal-700" />
                  <span>Cambiar sociedad</span>
                </button>
              </div>
            ) : (
              /* Lista y buscador de sociedades cuando aún no se elige una específica */
              <div className="space-y-3">
                {societyButtons.length > 4 && (
                  <div className="relative max-w-sm">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={societySearch}
                      onChange={(e) => setSocietySearch(e.target.value)}
                      placeholder="Buscar sociedad por código SAP o nombre..."
                      className="w-full pl-9 pr-8 py-2 text-xs bg-stone-50 border border-stone-200 rounded-xl focus:outline-hidden focus:bg-white focus:border-teal-700"
                    />
                    {societySearch && (
                      <button
                        type="button"
                        onClick={() => setSocietySearch('')}
                        aria-label="Limpiar búsqueda de sociedad"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectSociety('ALL')}
                    className="px-3.5 py-2 rounded-xl border text-xs font-semibold transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 bg-[#141820] text-white border-[#141820]"
                  >
                    <span>Todas las sociedades</span>
                    <span className="font-mono tabular-nums text-[11px] text-teal-200">
                      {accounts.length}
                    </span>
                  </button>

                  {filteredSocietyButtons.map((soc) => {
                    const hasIssues = soc.diffAccounts > 0;
                    return (
                      <button
                        key={soc.key}
                        type="button"
                        onClick={() => handleSelectSociety(soc.key)}
                        className="px-3.5 py-2 rounded-xl border border-stone-200 bg-white text-slate-700 hover:border-teal-700 hover:bg-stone-50 text-xs font-medium transition-all flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {soc.codigoSociedad && (
                          <span className="font-mono font-bold text-[11px] text-teal-700">
                            {soc.codigoSociedad}
                          </span>
                        )}
                        <span className="truncate max-w-[190px]">{soc.nombre}</span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-400">
                          {soc.totalAccounts}
                        </span>
                        {hasIssues ? (
                          <span
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700"
                            title={`${soc.diffAccounts} cuenta(s) con diferencia`}
                          >
                            <AlertTriangle className="w-3 h-3" />
                            <span className="font-mono tabular-nums">{soc.diffAccounts} dif.</span>
                          </span>
                        ) : (
                          <CheckCircle2
                            className="w-3.5 h-3.5 text-emerald-600 shrink-0"
                            aria-label="Todas las cuentas cuadradas"
                          />
                        )}
                      </button>
                    );
                  })}

                  {filteredSocietyButtons.length === 0 && (
                    <span className="text-xs text-slate-500 py-1">
                      No hay sociedades que coincidan con "{societySearch}".
                    </span>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* BLOQUE 2: Buscador y Tarjetas de Cuentas Bancarias */}
          <section className="space-y-3 print:hidden">
            <div className="bg-white rounded-2xl border border-stone-200/90 p-4 space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                    <Landmark className="w-3.5 h-3.5 text-teal-700" />
                    <span>
                      {selectedSocietyMeta
                        ? `2. Selecciona una cuenta bancaria de ${selectedSocietyMeta.nombre}`
                        : '2. Busca o selecciona una Cuenta Bancaria'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Al seleccionar una cuenta, se ocultarán las demás y se mostrará directamente el
                    resultado de la conciliación.
                  </p>
                </div>

                <div className="inline-flex bg-stone-100 p-0.5 rounded-xl text-xs self-start lg:self-auto shrink-0">
                  {(
                    [
                      { id: 'ALL', label: `Todas (${societyScopedSummaries.length})` },
                      { id: 'DIFF', label: `Con diferencia (${scopeStats.pending})` },
                      { id: 'OK', label: `Cuadradas (${scopeStats.squared})` },
                    ] as { id: CardStatusFilter; label: string }[]
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStatusFilter(f.id)}
                      className={`px-3 py-1.5 rounded-lg font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        statusFilter === f.id
                          ? 'bg-white text-teal-800 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={bankSearch}
                    onChange={(e) => setBankSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && visibleBankCards.length === 1) {
                        e.preventDefault();
                        handleFocusAccount(visibleBankCards[0].account);
                      }
                    }}
                    placeholder="Buscar banco, número de cuenta, raíz SAP o producto..."
                    className="w-full pl-9 pr-8 py-2 text-xs bg-stone-50 border border-stone-200 rounded-xl focus:outline-hidden focus:bg-white focus:border-teal-700"
                  />
                  {bankSearch && (
                    <button
                      type="button"
                      onClick={() => setBankSearch('')}
                      aria-label="Limpiar búsqueda de cuenta"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <select
                  aria-label="Seleccionar cuenta bancaria directamente"
                  value=""
                  onChange={(e) => {
                    const target = accounts.find((a) => a.id === e.target.value);
                    if (target) handleFocusAccount(target);
                  }}
                  className="w-full px-3 py-2 text-xs font-medium text-slate-800 bg-stone-50 border border-stone-200 rounded-xl focus:outline-hidden focus:bg-white focus:border-teal-700 cursor-pointer"
                >
                  <option value="">
                    Abrir cuenta directamente ({visibleBankCards.length} disponibles)...
                  </option>
                  {visibleBankCards.map(({ account: acc, summary: accSum }) => {
                    const isOk = Math.abs(accSum.diferenciaNeta) <= 1;
                    return (
                      <option key={acc.id} value={acc.id}>
                        {acc.codigoSociedad ? `${acc.codigoSociedad} · ` : ''}
                        {acc.banco} · {acc.numeroCuenta} ({acc.moneda}) —{' '}
                        {isOk ? 'Cuadrada' : 'Con diferencia'}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            {visibleBankCards.length === 0 ? (
              <div className="bg-white rounded-2xl border border-stone-200 px-6 py-10 text-center space-y-2">
                <p className="text-xs font-medium text-slate-600">
                  No se encontraron cuentas bancarias con los filtros actuales.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setBankSearch('');
                    setStatusFilter('ALL');
                  }}
                  className="text-xs font-semibold text-teal-700 hover:underline cursor-pointer"
                >
                  Limpiar filtros de búsqueda
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
                {visibleBankCards.map(({ account: acc, summary: accSum }) => {
                  const isOk = Math.abs(accSum.diferenciaNeta) <= 1;
                  const brand = getBankBrandMeta(acc.banco);

                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => handleFocusAccount(acc)}
                      className="group text-left rounded-2xl border border-stone-200 bg-white hover:border-teal-700 hover:bg-teal-50/25 p-4 transition-all duration-150 cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center font-extrabold text-xs tracking-tight shrink-0 ${brand.badgeBg} ${brand.badgeText}`}
                          >
                            {brand.monogram}
                          </div>
                          <div className="min-w-0">
                            <div
                              className="text-xs font-bold leading-snug truncate text-slate-900 group-hover:text-teal-800"
                              title={acc.banco}
                            >
                              {acc.banco}
                            </div>
                            <div className="text-[11px] font-mono truncate mt-0.5 text-slate-500">
                              {acc.codigoSociedad ? `Soc. ${acc.codigoSociedad} · ` : ''}
                              {acc.cuentaMayor00 || acc.numeroCuenta} · {acc.moneda}
                            </div>
                          </div>
                        </div>

                        <div
                          className="shrink-0 mt-0.5"
                          title={
                            isOk
                              ? 'Conciliación cuadrada'
                              : `Diferencia: ${formatBankMoney(accSum.diferenciaNeta, acc.moneda, true)}`
                          }
                        >
                          {isOk ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          ) : (
                            <AlertTriangle className="w-4 h-4 text-rose-600" />
                          )}
                        </div>
                      </div>

                      <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-end justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                            Saldo Extracto
                          </div>
                          <div className="text-sm font-bold font-mono tabular-nums truncate mt-0.5 text-slate-900">
                            {formatBankMoney(accSum.saldoExtracto, acc.moneda)}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                            {isOk ? 'Estado' : 'Diferencia'}
                          </div>
                          <div
                            className={`text-xs font-bold font-mono tabular-nums mt-0.5 ${
                              isOk ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {isOk
                              ? 'Cuadrada'
                              : formatBankMoney(accSum.diferenciaNeta, acc.moneda, true)}
                          </div>
                        </div>
                      </div>

                      <div className="mt-2.5 pt-2 border-t border-slate-100/80 flex items-center justify-between text-[11px] text-slate-500">
                        <span className="truncate">{acc.sociedad}</span>
                        <span className="font-semibold text-teal-700 inline-flex items-center gap-1 shrink-0">
                          <span>Ver conciliación</span>
                          <ArrowRight className="w-3 h-3 transition-transform group-hover:translate-x-0.5" />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* ======================================================================== */}
      {/* MODO ENFOQUE: Solo Sociedad + Cuenta seleccionada y Resultado directo    */}
      {/* ======================================================================== */}
      {isAccountFocused && activeAccount && (
        <>
          {/* Barra compacta de contexto activo (oculta las demás sociedades y cuentas) */}
          <section className="bg-white rounded-2xl border border-stone-200/90 px-4 sm:px-5 py-3.5 print:hidden">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {activeAccountBrand && (
                  <div className="w-10 h-10 rounded-xl bg-[#141820] text-white flex items-center justify-center font-extrabold text-xs tracking-tight shrink-0">
                    {activeAccountBrand.monogram}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                    <span className="font-semibold text-slate-800">
                      {activeAccount.codigoSociedad
                        ? `${activeAccount.codigoSociedad} · ${activeAccount.sociedad}`
                        : activeAccount.sociedad}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">
                      Cta {activeAccount.numeroCuenta} · {activeAccount.moneda}
                    </span>
                    {activeAccount.cuentaMayor00 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">SAP {activeAccount.cuentaMayor00}</span>
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-0.5">
                    <h3 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                      {activeAccount.banco}
                    </h3>
                    <span aria-hidden="true" className="text-slate-300">
                      ·
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-bold ${
                        activeAccountIsOk ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {activeAccountIsOk ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {activeAccountIsOk
                          ? 'Conciliación cuadrada'
                          : `Diferencia: ${formatBankMoney(
                              summary.diferenciaNeta,
                              activeAccount.moneda,
                              true
                            )}`}
                      </span>
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {societyScopedSummaries.length > 1 && (
                  <select
                    aria-label="Cambiar rápidamente de cuenta en esta sociedad"
                    value={activeAccount.id}
                    onChange={(e) => {
                      const next = accounts.find((a) => a.id === e.target.value);
                      if (next) handleFocusAccount(next);
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-stone-50 border border-stone-200 rounded-xl focus:outline-hidden focus:border-teal-700 max-w-[230px] truncate cursor-pointer"
                  >
                    {societyScopedSummaries.map(({ account: acc, summary: s }) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.banco} · {acc.numeroCuenta} (
                        {Math.abs(s.diferenciaNeta) <= 1 ? 'Cuadrada' : 'Con dif.'})
                      </option>
                    ))}
                  </select>
                )}

                {accounts.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={handleBackToAccountList}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-stone-100 border border-stone-300 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 text-teal-700" />
                      <span>Cambiar cuenta</span>
                    </button>

                    {societyButtons.length > 1 && (
                      <button
                        type="button"
                        onClick={handleBackToSocietyList}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Building2 className="w-3.5 h-3.5 text-teal-700" />
                        <span>Otra sociedad</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </section>

          {/* Franja de Resultado Ejecutivo (4 métricas clave antes de la hoja oficial) */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 print:hidden">
            <div className="bg-white rounded-2xl border border-stone-200/90 px-4 py-3">
              <div className="text-[11px] font-semibold text-slate-500">
                Saldo en Libros (SAP)
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-1 truncate">
                {formatBankMoney(summary.saldoLibros, activeAccount.moneda)}
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5 truncate">
                Conciliado: {formatBankMoney(summary.saldoConciliadoLibros, activeAccount.moneda)}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-stone-200/90 px-4 py-3">
              <div className="text-[11px] font-semibold text-slate-500">Saldo en Extracto</div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-1 truncate">
                {formatBankMoney(summary.saldoExtracto, activeAccount.moneda)}
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5 truncate">
                Conciliado:{' '}
                {formatBankMoney(summary.saldoConciliadoExtracto, activeAccount.moneda)}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-stone-200/90 px-4 py-3">
              <div className="text-[11px] font-semibold text-slate-500">
                Partidas Conciliatorias
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-1">
                {summary.officialLines.masNotasDebito.length +
                  summary.officialLines.menosNotasCredito.length +
                  summary.officialLines.menosCheques.length +
                  summary.officialLines.masConsignaciones.length}
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5 truncate">
                Libros:{' '}
                {summary.officialLines.masNotasDebito.length +
                  summary.officialLines.menosNotasCredito.length}{' '}
                · Extracto:{' '}
                {summary.officialLines.menosCheques.length +
                  summary.officialLines.masConsignaciones.length}
              </div>
            </div>

            <div
              className={`rounded-2xl border px-4 py-3 ${
                activeAccountIsOk
                  ? 'bg-emerald-50/50 border-emerald-200'
                  : 'bg-rose-50/60 border-rose-200'
              }`}
            >
              <div className="text-[11px] font-semibold text-slate-600">
                Resultado de Conciliación
              </div>
              <div
                className={`text-base font-bold font-mono tabular-nums mt-1 truncate ${
                  activeAccountIsOk ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {activeAccountIsOk
                  ? 'Cuadrada'
                  : formatBankMoney(summary.diferenciaNeta, activeAccount.moneda, true)}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                {activeAccountIsOk
                  ? 'Libros y extracto conciliados'
                  : 'Diferencia pendiente por revisar'}
              </div>
            </div>
          </section>

          {/* BLOQUE 3: Entregable Oficial CONCILIACION DE BANCOS */}
          <BankOfficialSheet
            summary={summary}
            selectedMonth={selectedMonth}
            isReadOnly={isReadOnly}
            onUpdateSaldoExtracto={onUpdateSaldoExtracto}
            onSyncExtractoToCta00={onSyncExtractoToCta00}
            onUpdateMonthlyBalances={onUpdateMonthlyBalances}
            onAddReconcilingItem={onAddReconcilingItem}
            onDeleteLineItem={onDeleteLineItem}
            onOpenAccountPartidas={onOpenAccountPartidas}
            onOpenPrintPreview={() =>
              onOpenExportModal({
                format: 'pdf',
                mode: 'individual',
                societyKey: selectedSocietyKey,
                accountId: activeAccount?.id,
              })
            }
            onExportOfficialExcel={() =>
              onOpenExportModal({
                format: 'excel',
                mode: 'individual',
                societyKey: selectedSocietyKey,
                accountId: activeAccount?.id,
              })
            }
          />

          {/* BLOQUE 4: Auditoría de Subcuentas SAP (00 / 01 / 02) + Cuadro Consolidado Desplegable */}
          <section className="space-y-4 print:hidden">
            {/* 3 Compact SAP Subaccount Audit Strip */}
            <div className="bg-white rounded-2xl border border-stone-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-stone-100 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-teal-700" />
                  <h3 className="text-sm font-bold text-slate-900">
                    Auditoría Contable SAP · Subcuentas 00 / 01 / 02
                  </h3>
                </div>
                <span className="text-xs text-slate-500 font-mono">
                  {activeAccount.raizContable
                    ? `Raíz ${activeAccount.raizContable} · ${activeAccount.sociedad}`
                    : activeAccount.sociedad}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-100">
                {/* Subcuenta 00 */}
                <div className="p-4 sm:p-5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Subcuenta 00 · Principal
                      </div>
                      <div className="text-xs font-mono font-semibold text-slate-800">
                        {activeAccount.cuentaMayor00 ||
                          activeAccount.codigoContable ||
                          'No asignada'}
                      </div>
                    </div>
                    {Math.abs(summary.diffSubcuenta00) <= 0.01 ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    )}
                  </div>

                  <div className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Balance Cta 00:</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900">
                        {formatBankMoney(summary.saldoCuenta00, activeAccount.moneda)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Saldo Extracto:</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900">
                        {formatBankMoney(summary.saldoExtracto, activeAccount.moneda)}
                      </span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        Math.abs(summary.diffSubcuenta00) <= 0.01
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                      }`}
                    >
                      Dif: {formatBankMoney(summary.diffSubcuenta00, activeAccount.moneda, true)}
                    </span>
                    {!isReadOnly && Math.abs(summary.diffSubcuenta00) > 0.01 && (
                      <button
                        type="button"
                        onClick={() => onSyncExtractoToCta00(activeAccount.id)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Igualar</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Subcuenta 01 */}
                <div className="p-4 sm:p-5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Subcuenta 01 · Ingresos Pend.
                      </div>
                      <div className="text-xs font-mono font-semibold text-slate-800">
                        {activeAccount.cuentaMayor01 || 'No asignada'}
                      </div>
                    </div>
                    {Math.abs(summary.diffSubcuenta01) <= 1 ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    )}
                  </div>

                  <div className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Balance Cta 01:</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900">
                        {formatBankMoney(summary.saldoCuenta01, activeAccount.moneda)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Partidas FBL3N (01):</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900">
                        {formatBankMoney(summary.sumSapItems01, activeAccount.moneda)}
                      </span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        Math.abs(summary.diffSubcuenta01) <= 1
                          ? 'text-emerald-700'
                          : 'text-rose-700'
                      }`}
                    >
                      Dif: {formatBankMoney(summary.diffSubcuenta01, activeAccount.moneda, true)}
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                      {summary.scopedSapItems.filter((i) => i.subcuentaTipo === '01').length}{' '}
                      partida(s)
                    </span>
                  </div>
                </div>

                {/* Subcuenta 02 */}
                <div className="p-4 sm:p-5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Subcuenta 02 · Egresos Pend.
                      </div>
                      <div className="text-xs font-mono font-semibold text-slate-800">
                        {activeAccount.cuentaMayor02 || 'No asignada'}
                      </div>
                    </div>
                    {Math.abs(summary.diffSubcuenta02) <= 1 ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    )}
                  </div>

                  <div className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Balance Cta 02:</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900">
                        {formatBankMoney(summary.saldoCuenta02, activeAccount.moneda)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Partidas FBL3N (02):</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900">
                        {formatBankMoney(summary.sumSapItems02, activeAccount.moneda)}
                      </span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        Math.abs(summary.diffSubcuenta02) <= 1
                          ? 'text-emerald-700'
                          : 'text-rose-700'
                      }`}
                    >
                      Dif: {formatBankMoney(summary.diffSubcuenta02, activeAccount.moneda, true)}
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                      {summary.scopedSapItems.filter((i) => i.subcuentaTipo === '02').length}{' '}
                      partida(s)
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Collapsible Consolidated Center Table with Inline Batch Extracto Editing */}
            <div className="bg-white rounded-2xl border border-stone-200/90 overflow-hidden">
              <button
                type="button"
                onClick={() => setIsConsolidatedOpen((v) => !v)}
                className="w-full px-5 py-3.5 flex items-center justify-between gap-3 bg-stone-50/80 hover:bg-stone-100/70 transition-colors text-left cursor-pointer"
              >
                <div className="text-sm font-bold text-slate-900">
                  Cuadro Consolidado ({societyScopedSummaries.length} cuentas)
                </div>
                <div className="flex items-center gap-2 text-xs font-semibold text-teal-700 shrink-0">
                  <span>{isConsolidatedOpen ? 'Ocultar tabla' : 'Desplegar tabla'}</span>
                  {isConsolidatedOpen ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </div>
              </button>

              {isConsolidatedOpen && (
                <div className="overflow-x-auto border-t border-stone-200">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="bg-stone-50 text-[11px] font-bold uppercase tracking-wider text-slate-500 border-b border-stone-200">
                      <tr>
                        <th className="py-2.5 px-3">Sociedad / Banco</th>
                        <th className="py-2.5 px-3 font-mono">Cta 00</th>
                        <th className="py-2.5 px-3 text-right">Saldo Libros</th>
                        <th className="py-2.5 px-3 text-right">Saldo Extracto (Editable)</th>
                        <th className="py-2.5 px-3 text-right">Conc. Libros</th>
                        <th className="py-2.5 px-3 text-right">Conc. Extracto</th>
                        <th className="py-2.5 px-3 text-right">Diferencia</th>
                        <th className="py-2.5 px-3 text-center">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {societyScopedSummaries.map(({ account: acc, summary: rowSum }) => {
                        const isOk = Math.abs(rowSum.diferenciaNeta) <= 1;
                        const isRowActive = acc.id === activeAccount.id;
                        const draftVal =
                          batchDrafts[acc.id] !== undefined
                            ? batchDrafts[acc.id]
                            : String(rowSum.saldoExtracto);

                        return (
                          <tr
                            key={acc.id}
                            className={`hover:bg-stone-50/80 ${
                              isRowActive ? 'bg-teal-50/45' : ''
                            }`}
                          >
                            <td className="py-2.5 px-3">
                              <button
                                type="button"
                                onClick={() => handleFocusAccount(acc)}
                                className="text-left group cursor-pointer"
                              >
                                <div className="font-bold text-slate-900 group-hover:text-teal-700">
                                  {acc.banco}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  {acc.codigoSociedad ? `${acc.codigoSociedad} · ` : ''}
                                  {acc.sociedad} · {acc.numeroCuenta} ({acc.moneda})
                                </div>
                              </button>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-slate-700">
                              <div>{acc.cuentaMayor00 || acc.codigoContable || '-'}</div>
                              <div className="text-[10px] text-slate-400 tabular-nums">
                                {formatBankMoney(rowSum.saldoCuenta00, acc.moneda)}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                              {formatBankMoney(rowSum.saldoLibros, acc.moneda)}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {isReadOnly ? (
                                <span className="font-mono tabular-nums font-semibold text-slate-900">
                                  {formatBankMoney(rowSum.saldoExtracto, acc.moneda)}
                                </span>
                              ) : (
                                <input
                                  type="number"
                                  step="any"
                                  value={draftVal}
                                  onChange={(e) =>
                                    setBatchDrafts((prev) => ({
                                      ...prev,
                                      [acc.id]: e.target.value,
                                    }))
                                  }
                                  onBlur={() => commitBatchExtracto(acc.id, rowSum.saldoExtracto)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.currentTarget.blur();
                                    } else if (e.key === 'Escape') {
                                      setBatchDrafts((prev) => {
                                        const next = { ...prev };
                                        delete next[acc.id];
                                        return next;
                                      });
                                    }
                                  }}
                                  aria-label={`Saldo Extracto de ${acc.banco}`}
                                  className="w-36 px-2 py-1 text-right font-mono tabular-nums font-semibold bg-[#C4D79B]/25 border border-stone-300 rounded-lg focus:outline-hidden focus:border-teal-700 focus:bg-white"
                                />
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                              {formatBankMoney(rowSum.saldoConciliadoLibros, acc.moneda)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                              {formatBankMoney(rowSum.saldoConciliadoExtracto, acc.moneda)}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right font-mono tabular-nums font-bold ${
                                isOk ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {isOk
                                ? 'Cuadrada'
                                : formatBankMoney(rowSum.diferenciaNeta, acc.moneda, true)}
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <div className="flex items-center justify-center gap-1.5">
                                {!isReadOnly &&
                                  rowSum.hasSapSubaccounts &&
                                  !rowSum.saldoExtractoMatchesCta00 && (
                                    <button
                                      type="button"
                                      onClick={() => onSyncExtractoToCta00(acc.id)}
                                      title="Igualar Saldo Extracto a Subcuenta 00"
                                      className="px-2 py-1 text-[11px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-md cursor-pointer"
                                    >
                                      = Cta 00
                                    </button>
                                  )}
                                <button
                                  type="button"
                                  onClick={() => handleFocusAccount(acc)}
                                  className="px-2 py-1 text-[11px] font-semibold text-teal-700 hover:bg-teal-50 rounded-md cursor-pointer"
                                >
                                  Ver hoja
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
};
