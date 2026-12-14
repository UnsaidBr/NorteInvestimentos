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
  /** Composição dos investimentos no último informe (R$) */
  composition?: { realEstate: number; paper: number; fundQuotas: number; month: string };
}

const sum = (r: Row, cols: string[]) => cols.reduce((acc, c) => acc + Math.max(0, toNumber(r[c]) ?? 0), 0);
const REAL_ESTATE_PARTS = [
  'Terrenos',
  'Imoveis_Renda_Acabados',
  'Imoveis_Renda_Construcao',
  'Imoveis_Venda_Acabados',
  'Imoveis_Venda_Construcao',
  'Outros_Direitos_Reais',
];
const SPE = ['Acoes_Sociedades_Atividades_FII', 'Cotas_Sociedades_Atividades_FII'];
const PAPER = [
  'CRI',
  'CRI_CRA',
  'LCI',
  'LCI_LCA',
  'Letras_Hipotecarias',
  'LIG',
  'Debentures',
  'Cedulas_Debentures',
  'Notas_Promissorias',
  'Certificados_Deposito_Valores_Mobiliarios',
];

/** Lê o arquivo "ativo_passivo": quanto do fundo está em imóveis, em títulos (CRI etc.) e em cotas de FII. */
export function foldComposition(funds: Map<string, FundRecord>, ativoPassivo: Row[]): void {
  const best = new Map<string, string>();
  for (const r of ativoPassivo) {
    const fund = funds.get(cnpjOf(r));
    if (!fund || !r.Data_Referencia) continue;
    const stamp = stampOf(r);
    if ((best.get(fund.cnpj) ?? '') > stamp) continue;
    best.set(fund.cnpj, stamp);
    const parts = sum(r, REAL_ESTATE_PARTS);
    fund.composition = {
      realEstate: Math.max(toNumber(r.Direitos_Bens_Imoveis) ?? 0, parts) + sum(r, SPE),
      paper: sum(r, PAPER),
      fundQuotas: sum(r, ['FII']),
      month: r.Data_Referencia.slice(0, 7),
    };
  }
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

/** Segmento de tijolo pelo que o fundo informa à CVM ("Multicategoria" e afins viram "Outros"). */
function brickSegment(seg: string): FiiSegment {
  if (/log[ií]stic/i.test(seg)) return 'Logística';
  if (/lajes|escrit/i.test(seg)) return 'Lajes Corporativas';
  if (/shopping/i.test(seg)) return 'Shoppings';
  if (/ag[eê]ncia|varejo|renda urbana|educa|hospital|hotel/i.test(seg)) return 'Renda Urbana';
  return 'Outros';
}

/**
 * Tipo e segmento do FII. A composição da carteira (imóveis × títulos × cotas de FII) decide o
 * tipo, porque o segmento declarado à CVM nem sempre bate com o que o fundo tem.
 */
export function classify(fund: FundRecord): { segment: FiiSegment; type: FiiType } {
  const seg = fund.segment ?? '';
  const name = (fund.name ?? '').toUpperCase();
  const c = fund.composition;
  const total = c ? c.realEstate + c.paper + c.fundQuotas : 0;
  if (c && total > 0) {
    if (c.fundQuotas / total >= 0.6) return { segment: 'Fundos de Fundos (FoF)', type: 'FoF' };
    if (c.paper / total >= 0.6) return { segment: 'Papel / CRIs', type: 'Papel' };
    if (c.realEstate / total >= 0.6) return { segment: brickSegment(seg), type: 'Tijolo' };
    return { segment: 'Outros', type: 'Híbrido' };
  }
  // Sem composição informada: nome e segmento declarado
  if (/\bFOF\b|FUNDO DE FUNDOS|FUNDOS DE FUNDOS/.test(name)) return { segment: 'Fundos de Fundos (FoF)', type: 'FoF' };
  if (/t[ií]tulos|val\.? ?mob|receb[ií]veis|\bcri\b/i.test(seg)) return { segment: 'Papel / CRIs', type: 'Papel' };
  if (/h[ií]brido/i.test(seg)) return { segment: 'Outros', type: 'Híbrido' };
  return { segment: brickSegment(seg), type: 'Tijolo' };
}
