// Demonstrações financeiras das companhias abertas (DFP anual e ITR trimestral da CVM)
// transformadas em um resumo por empresa: receita, EBIT, EBITDA, lucro, dividendos pagos,
// patrimônio líquido e dívida líquida, em 12 meses (TTM) sempre que houver ITR mais recente.

import { Row, digits, fold, toNumber } from './csv';

export type Statement = 'DRE' | 'BPA' | 'BPP' | 'DFC';

export interface Line {
  code: string;
  label: string;
  value: number; // em R$ (já multiplicado pela escala)
  start?: string; // início do período (só contas de resultado e fluxo de caixa)
  end: string;
  order: 'ultimo' | 'penultimo';
}

export interface Filing {
  cdCvm: string;
  cnpj: string;
  name: string;
  refer: string; // data de referência do documento (DT_REFER)
  version: number;
  consolidated: boolean;
  lines: Record<Statement, Line[]>;
}

const depth = (code: string) => code.split('.').length;

/** Só guardamos as contas que os indicadores usam, para não estourar memória com os arquivos grandes. */
export function isRelevant(statement: Statement, code: string): boolean {
  switch (statement) {
    case 'DRE':
      return code.startsWith('3.') && depth(code) <= 3;
    case 'BPA':
      return code === '1' || code === '1.01.01' || code === '1.01.02';
    case 'BPP':
      return code.startsWith('2.') && depth(code) <= 3;
    case 'DFC':
      return (code.startsWith('6.01.01.') && depth(code) === 4) || (code.startsWith('6.03.') && depth(code) === 3);
  }
}

const SCALE: Record<string, number> = { UNIDADE: 1, MIL: 1_000 };

/**
 * Agrupa as linhas de um arquivo de demonstração (já filtradas por `isRelevant`) em documentos,
 * mantendo só a versão mais recente de cada empresa e data de referência.
 */
export function addStatementRows(
  filings: Map<string, Filing>,
  statement: Statement,
  rows: Row[],
  consolidated: boolean
): void {
  // Versão mais recente por empresa + data, considerando apenas este arquivo
  const latest = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.CD_CVM}|${r.DT_REFER}`;
    const v = Number(r.VERSAO) || 0;
    if ((latest.get(key) ?? -1) < v) latest.set(key, v);
  }

  for (const r of rows) {
    const version = Number(r.VERSAO) || 0;
    if (latest.get(`${r.CD_CVM}|${r.DT_REFER}`) !== version) continue;
    if (fold(r.MOEDA) !== 'REAL') continue;
    const scale = SCALE[fold(r.ESCALA_MOEDA)];
    const raw = toNumber(r.VL_CONTA);
    if (!scale || raw == null) continue;
    const ordem = fold(r.ORDEM_EXERC);
    const order = ordem.startsWith('ULT') ? 'ultimo' : ordem.startsWith('PEN') ? 'penultimo' : null;
    if (!order) continue;

    const key = `${r.CD_CVM}|${r.DT_REFER}|${consolidated ? 'con' : 'ind'}`;
    let filing = filings.get(key);
    if (!filing) {
      filing = {
        cdCvm: r.CD_CVM,
        cnpj: digits(r.CNPJ_CIA),
        name: r.DENOM_CIA,
        refer: r.DT_REFER,
        version,
        consolidated,
        lines: { DRE: [], BPA: [], BPP: [], DFC: [] },
      };
      filings.set(key, filing);
    }
    filing.lines[statement].push({
      code: r.CD_CONTA,
      label: r.DS_CONTA,
      value: raw * scale,
      start: r.DT_INI_EXERC || undefined,
      end: r.DT_FIM_EXERC,
      order,
    });
  }
}

/**
 * Um documento por empresa e data: o consolidado quando existe, senão o individual
 * (empresas sem controladas só publicam o individual).
 */
export function pickFilings(filings: Map<string, Filing>): Map<string, Filing[]> {
  const chosen = new Map<string, Filing>();
  for (const f of filings.values()) {
    if (f.lines.DRE.length === 0) continue;
    const key = `${f.cdCvm}|${f.refer}`;
    const prev = chosen.get(key);
    if (!prev || (f.consolidated && !prev.consolidated)) chosen.set(key, f);
  }
  const byCompany = new Map<string, Filing[]>();
  for (const f of chosen.values()) {
    const list = byCompany.get(f.cdCvm) ?? [];
    list.push(f);
    byCompany.set(f.cdCvm, list);
  }
  for (const list of byCompany.values()) list.sort((a, b) => a.refer.localeCompare(b.refer));
  return byCompany;
}

// ---------------------------------------------------------------------------
// Leitura das contas
// ---------------------------------------------------------------------------

const SALES_LABEL = /^Receita de Venda de Bens e\/ou Servi/i;

/** Bancos, seguradoras e afins usam outro plano de contas: sem EBIT/EBITDA nem dívida líquida. */
export function isFinancial(f: Filing): boolean {
  const revenue = f.lines.DRE.find((l) => l.code === '3.01');
  return !revenue || !SALES_LABEL.test(revenue.label);
}

interface PeriodLines {
  lines: Line[];
  start?: string;
  end?: string;
}

/**
 * Linhas de resultado do período acumulado no ano (no ITR há também o trimestre isolado:
 * o acumulado é o de início mais antigo).
 */
function cumulative(lines: Line[], order: Line['order']): PeriodLines {
  const ofOrder = lines.filter((l) => l.order === order);
  if (ofOrder.length === 0) return { lines: [] };
  const starts = ofOrder.map((l) => l.start ?? '').filter(Boolean).sort();
  const start = starts[0];
  const picked = start ? ofOrder.filter((l) => (l.start ?? '') === start) : ofOrder;
  return { lines: picked, start, end: picked[0]?.end };
}

const NET_INCOME_LABEL = /(lucro|preju[ií]zo)/i;
const PERIOD_LABEL = /(per[ií]odo|exerc[ií]cio)/i;

export interface Flows {
  start?: string;
  end?: string;
  revenue: number | null;
  ebit: number | null;
  depreciation: number | null;
  netIncome: number | null;
  dividendsPaid: number | null;
}

export function readFlows(f: Filing, order: Line['order']): Flows {
  const dre = cumulative(f.lines.DRE, order);
  const dfc = cumulative(f.lines.DFC, order);
  const byCode = (code: string) => dre.lines.find((l) => l.code === code)?.value ?? null;

  const revenue = byCode('3.01');

  const ebitLine = dre.lines.find((l) => l.code === '3.05');
  const ebit = !isFinancial(f) && ebitLine && /antes do resultado financeiro/i.test(ebitLine.label) ? ebitLine.value : null;

  // Lucro líquido: a última conta de 2º nível "Lucro/Prejuízo ... do Período" (o código muda entre
  // empresas comuns, bancos e seguradoras). Se houver a parcela da controladora, usamos ela.
  const totals = dre.lines.filter(
    (l) => depth(l.code) === 2 && NET_INCOME_LABEL.test(l.label) && PERIOD_LABEL.test(l.label) && !/a[cç][aã]o/i.test(l.label)
  );
  const total = totals[totals.length - 1];
  let netIncome: number | null = total?.value ?? null;
  if (total) {
    const parent = dre.lines.find(
      (l) => l.code.startsWith(total.code + '.') && /controladora/i.test(l.label) && !/n[aã]o controlador/i.test(l.label)
    );
    // Algumas empresas deixam a linha da controladora zerada: nesse caso vale o total
    if (parent && (parent.value !== 0 || total.value === 0)) netIncome = parent.value;
  }

  // Depreciação e amortização somadas de volta no fluxo de caixa operacional (método indireto)
  const daLines = dfc.lines.filter(
    (l) =>
      l.code.startsWith('6.01.01.') &&
      /(deprecia|amortiza|exaust)/i.test(l.label) &&
      !/(juros|empr[eé]stimo|financiamento|deb[eê]nture|transa[cç])/i.test(l.label)
  );
  const depreciation = daLines.length ? daLines.reduce((acc, l) => acc + l.value, 0) : null;

  // Dividendos e JCP pagos aos acionistas da companhia (saem como valores negativos)
  const divLines = dfc.lines.filter(
    (l) =>
      l.code.startsWith('6.03.') &&
      /(dividendo|juros sobre (o )?capital|jcp)/i.test(l.label) &&
      !/(n[aã]o controlador|recebid)/i.test(l.label)
  );
  const dividendsPaid = dfc.lines.length ? Math.max(0, -divLines.reduce((acc, l) => acc + l.value, 0)) : null;

  return { start: dre.start, end: dre.end, revenue, ebit, depreciation, netIncome, dividendsPaid };
}

export interface Balance {
  date: string;
  cash: number | null;
  debt: number | null;
  equity: number | null; // patrimônio líquido atribuído aos controladores
}

export function readBalance(f: Filing): Balance {
  const bpa = f.lines.BPA.filter((l) => l.order === 'ultimo');
  const bpp = f.lines.BPP.filter((l) => l.order === 'ultimo');
  const value = (lines: Line[], code: string, label?: RegExp) => {
    const l = lines.find((x) => x.code === code && (!label || label.test(x.label)));
    return l ? l.value : null;
  };

  const financial = isFinancial(f);
  const cash = financial ? null : (value(bpa, '1.01.01') ?? 0) + (value(bpa, '1.01.02') ?? 0);
  const debt = financial
    ? null
    : (value(bpp, '2.01.04', /empr[eé]stimo/i) ?? 0) + (value(bpp, '2.02.01', /empr[eé]stimo/i) ?? 0);

  const equityLine = bpp.find((l) => depth(l.code) === 2 && /^patrim[oô]nio l[ií]quido/i.test(l.label));
  let equity: number | null = equityLine?.value ?? null;
  if (equityLine) {
    const minorities = bpp.find(
      (l) => l.code.startsWith(equityLine.code + '.') && /n[aã]o controlador/i.test(l.label)
    );
    if (minorities && equity != null) equity -= minorities.value;
  }

  return { date: bpp[0]?.end ?? f.refer, cash, debt, equity };
}

/** Últimos 12 meses = ano fechado + acumulado do ano atual − mesmo acumulado do ano anterior. */
export function trailing(annual: number | null, ytd: number | null, ytdPrevious: number | null): number | null {
  if (annual == null) return null;
  if (ytd == null || ytdPrevious == null) return annual;
  return annual + ytd - ytdPrevious;
}

export interface CompanySummary {
  cdCvm: string;
  cnpj: string;
  name: string;
  financial: boolean;
  basis: 'TTM' | 'Anual';
  periodEnd: string; // fim do último período considerado
  revenue: number | null;
  ebit: number | null;
  ebitda: number | null;
  netIncome: number | null;
  dividendsPaid: number | null;
  equity: number | null;
  netDebt: number | null;
  /** Partes do cálculo, só para conferência nos logs */
  parts?: { annual: Flows; ytd?: Flows; ytdPrevious?: Flows; balanceDate: string; consolidated: boolean };
}

/**
 * Resumo de uma empresa a partir do último DFP (anual) e, se houver, do ITR mais recente
 * do ano seguinte.
 */
export function summarize(annuals: Filing[], quarterlies: Filing[]): CompanySummary | null {
  const annual = annuals[annuals.length - 1];
  if (!annual) return null;

  const year = annual.refer.slice(0, 4);
  const quarterly = [...quarterlies]
    .filter((q) => q.refer > annual.refer)
    .sort((a, b) => a.refer.localeCompare(b.refer))
    .pop();

  const a = readFlows(annual, 'ultimo');
  let basis: CompanySummary['basis'] = 'Anual';
  let flows = a;
  let balanceSource = annual;
  let cur: Flows | undefined;
  let prev: Flows | undefined;

  if (quarterly) {
    balanceSource = quarterly;
    cur = readFlows(quarterly, 'ultimo');
    prev = readFlows(quarterly, 'penultimo');
    // O acumulado comparativo precisa ser do mesmo ano do DFP para fechar 12 meses
    if (prev.end && prev.end.slice(0, 4) === year && cur.end) {
      basis = 'TTM';
      flows = {
        start: undefined,
        end: cur.end,
        revenue: trailing(a.revenue, cur.revenue, prev.revenue),
        ebit: trailing(a.ebit, cur.ebit, prev.ebit),
        depreciation: trailing(a.depreciation, cur.depreciation, prev.depreciation),
        netIncome: trailing(a.netIncome, cur.netIncome, prev.netIncome),
        dividendsPaid: trailing(a.dividendsPaid, cur.dividendsPaid, prev.dividendsPaid),
      };
    }
  }

  const balance = readBalance(balanceSource);
  const financial = isFinancial(annual);
  // Sem depreciação identificada, o EBIT entra no lugar (deixa a alavancagem mais conservadora)
  const ebitda = financial || flows.ebit == null ? null : flows.ebit + Math.max(0, flows.depreciation ?? 0);
  const netDebt = financial || balance.debt == null || balance.cash == null ? null : balance.debt - balance.cash;

  return {
    cdCvm: annual.cdCvm,
    cnpj: annual.cnpj,
    name: annual.name,
    financial,
    basis,
    periodEnd: basis === 'TTM' ? flows.end ?? balance.date : a.end ?? annual.refer,
    revenue: flows.revenue,
    ebit: flows.ebit,
    ebitda,
    netIncome: flows.netIncome,
    dividendsPaid: flows.dividendsPaid,
    equity: balance.equity,
    netDebt,
    parts: { annual: a, ytd: cur, ytdPrevious: prev, balanceDate: balance.date, consolidated: balanceSource.consolidated },
  };
}

// ---------------------------------------------------------------------------
// Cadastro (FCA): tickers e setor de cada companhia
// ---------------------------------------------------------------------------

export interface Listing {
  cnpj: string;
  tickers: string[];
  sector?: string;
  name?: string;
}

/** Tickers negociados em bolsa (ações e units), da versão mais recente do FCA de cada empresa. */
export function listingsFromFca(valorMobiliario: Row[], geral: Row[]): Map<string, Listing> {
  const latest = new Map<string, number>();
  for (const r of valorMobiliario) {
    const cnpj = digits(r.CNPJ_Companhia);
    latest.set(cnpj, Math.max(latest.get(cnpj) ?? 0, Number(r.Versao) || 0));
  }
  const out = new Map<string, Listing>();
  for (const r of valorMobiliario) {
    const cnpj = digits(r.CNPJ_Companhia);
    if ((Number(r.Versao) || 0) !== latest.get(cnpj)) continue;
    const code = (r.Codigo_Negociacao ?? '').toUpperCase();
    if (fold(r.Mercado) !== 'BOLSA' || r.Data_Fim_Negociacao || !/^[A-Z]{4}\d{1,2}$/.test(code)) continue;
    const kind = fold(r.Valor_Mobiliario);
    if (!kind.startsWith('ACOES') && !kind.startsWith('UNIT')) continue;
    const item = out.get(cnpj) ?? { cnpj, tickers: [] };
    if (!item.tickers.includes(code)) item.tickers.push(code);
    out.set(cnpj, item);
  }

  const latestGeral = new Map<string, Row>();
  for (const r of geral) {
    const cnpj = digits(r.CNPJ_Companhia);
    const prev = latestGeral.get(cnpj);
    if (!prev || (Number(r.Versao) || 0) >= (Number(prev.Versao) || 0)) latestGeral.set(cnpj, r);
  }
  for (const [cnpj, item] of out) {
    const g = latestGeral.get(cnpj);
    if (g) {
      item.sector = g.Setor_Atividade || undefined;
      item.name = g.Nome_Empresarial || undefined;
    }
  }
  return out;
}
