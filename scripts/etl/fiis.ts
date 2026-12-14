// Fundos imobiliários a partir do Informe Mensal entregue à CVM: valor patrimonial da cota,
// patrimônio, cotistas e a distribuição de cada mês.

import { Row, digits, toNumber } from './csv';

export interface FundMonth {
  month: string; // AAAA-MM
  yieldFraction: number | null; // distribuição do mês como fração (0,0085 = 0,85%)
  bookValuePerQuota: number | null;
}

export interface FundRecord {
  cnpj: string;
  name?: string;
  isin?: string;
  segment?: string;
  mandate?: string;
  administrator?: string;
  referenceDate?: string;
  netAssets?: number;
  quotas?: number;
  bookValuePerQuota?: number;
  holders?: number;
  months: Map<string, FundMonth>;
  /** Último registro do arquivo "geral", só para conferência nos logs */
  rawGeral?: Row;
}

const cnpjOf = (r: Row) => digits(r.CNPJ_Fundo_Classe || r.CNPJ_Fundo);
const stampOf = (r: Row) => `${r.Data_Referencia ?? ''}|${String(Number(r.Versao) || 0).padStart(4, '0')}`;

/** Junta os arquivos "geral" e "complemento" de um ano no acumulado por CNPJ. */
export function foldInformes(funds: Map<string, FundRecord>, geral: Row[], complemento: Row[]): void {
  const seenGeral = new Map<string, string>();
  for (const r of geral) {
    const cnpj = cnpjOf(r);
    if (!cnpj) continue;
    const fund: FundRecord = funds.get(cnpj) ?? { cnpj, months: new Map() };
    funds.set(cnpj, fund);
    const stamp = stampOf(r);
    if ((seenGeral.get(cnpj) ?? '') > stamp || (fund.referenceDate ?? '') > (r.Data_Referencia ?? '')) continue;
    seenGeral.set(cnpj, stamp);
    fund.name = r.Nome_Fundo_Classe || r.Nome_Fundo || fund.name;
    fund.isin = r.Codigo_ISIN || fund.isin;
    fund.segment = r.Segmento_Atuacao || fund.segment;
    fund.mandate = r.Mandato || fund.mandate;
    fund.administrator = r.Nome_Administrador || fund.administrator;
    fund.rawGeral = r;
  }

  // Por mês, fica a versão mais recente do informe
  const bestMonth = new Map<string, string>();
  const latestBalance = new Map<string, string>();
  for (const r of complemento) {
    const cnpj = cnpjOf(r);
    const fund = cnpj ? funds.get(cnpj) : undefined;
    if (!fund || !r.Data_Referencia) continue;
    const month = r.Data_Referencia.slice(0, 7);
    const stamp = stampOf(r);
    const monthKey = `${cnpj}|${month}`;
    if ((bestMonth.get(monthKey) ?? '') <= stamp) {
      bestMonth.set(monthKey, stamp);
      fund.months.set(month, {
        month,
        yieldFraction: toNumber(r.Percentual_Dividend_Yield_Mes),
        bookValuePerQuota: toNumber(r.Valor_Patrimonial_Cotas),
      });
    }
    if ((latestBalance.get(cnpj) ?? '') <= stamp && (fund.referenceDate ?? '') <= r.Data_Referencia) {
      latestBalance.set(cnpj, stamp);
      fund.referenceDate = r.Data_Referencia;
      fund.netAssets = toNumber(r.Patrimonio_Liquido) ?? fund.netAssets;
      fund.quotas = toNumber(r.Cotas_Emitidas) ?? fund.quotas;
      fund.bookValuePerQuota = toNumber(r.Valor_Patrimonial_Cotas) ?? fund.bookValuePerQuota;
      fund.holders = toNumber(r.Total_Numero_Cotistas) ?? fund.holders;
    }
  }
}

/** Ticker da cota a partir do ISIN (BRHGLGCTF004 → HGLG11). */
export function tickerFromIsin(isin: string | undefined): string | null {
  const m = /^BR([A-Z]{4})CTF/.exec((isin ?? '').toUpperCase());
  return m ? `${m[1]}11` : null;
}

/**
 * Rendimentos por cota (R$) dos últimos 12 meses informados.
 * A CVM recebe a distribuição do mês como percentual; convertemos para reais usando o
 * valor patrimonial da cota do mesmo mês.
 */
export function distributions(fund: FundRecord): { last12m: number; last: number | null; lastMonth: string | null; months: number } {
  const months = [...fund.months.values()].sort((a, b) => a.month.localeCompare(b.month));
  const newest = months[months.length - 1]?.month;
  if (!newest) return { last12m: 0, last: null, lastMonth: null, months: 0 };
  const [y, m] = newest.split('-').map(Number);
  const cutoff = `${m === 12 ? y : y - 1}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}`;
  const window = months.filter((x) => x.month >= cutoff);
  let total = 0;
  let counted = 0;
  for (const x of window) {
    if (x.yieldFraction == null || x.bookValuePerQuota == null) continue;
    total += x.yieldFraction * x.bookValuePerQuota;
    counted++;
  }
  const lastEntry = [...window].reverse().find((x) => x.yieldFraction != null && x.bookValuePerQuota != null);
  return {
    last12m: total,
    last: lastEntry ? lastEntry.yieldFraction! * lastEntry.bookValuePerQuota! : null,
    lastMonth: lastEntry?.month ?? null,
    months: counted,
  };
}

export type FiiSegment =
  | 'Logística'
  | 'Lajes Corporativas'
  | 'Shoppings'
  | 'Renda Urbana'
  | 'Papel / CRIs'
  | 'Fundos de Fundos (FoF)'
  | 'Fiagro'
  | 'Outros';
export type FiiType = 'Tijolo' | 'Papel' | 'FoF' | 'Fiagro' | 'Híbrido';

export function classify(fund: FundRecord): { segment: FiiSegment; type: FiiType } {
  const seg = fund.segment ?? '';
  const name = (fund.name ?? '').toUpperCase();
  if (/\bFOF\b|FUNDO DE FUNDOS|FUNDOS DE FUNDOS/.test(name)) return { segment: 'Fundos de Fundos (FoF)', type: 'FoF' };
  if (/t[ií]tulos|val\.? ?mob|receb[ií]veis|\bcri\b/i.test(seg)) return { segment: 'Papel / CRIs', type: 'Papel' };
  if (/log[ií]stic/i.test(seg)) return { segment: 'Logística', type: 'Tijolo' };
  if (/lajes|escrit/i.test(seg)) return { segment: 'Lajes Corporativas', type: 'Tijolo' };
  if (/shopping/i.test(seg)) return { segment: 'Shoppings', type: 'Tijolo' };
  if (/ag[eê]ncia|varejo|renda urbana|educa|hospital|hotel/i.test(seg)) return { segment: 'Renda Urbana', type: 'Tijolo' };
  if (/h[ií]brido/i.test(seg)) return { segment: 'Outros', type: 'Híbrido' };
  return { segment: 'Outros', type: 'Tijolo' };
}
