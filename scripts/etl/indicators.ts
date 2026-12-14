// Indicadores exibidos no site, calculados a partir do resumo da CVM e da cotação do dia.

import type { CompanySummary, Listing } from './companies';
import type { FiiSegment, FiiType, FundRecord } from './fiis';
import type { BrapiQuote } from './sources';

export interface GeneratedStock {
  ticker: string;
  name: string;
  friendlyName: string;
  sector: string;
  price: number;
  changePercent: number;
  volume: number;
  pl: number;
  pvp: number;
  dy: number;
  roe: number;
  margemLiquida: number | null;
  dividaLiquidaEbitda: number | null;
  lpa: number;
  vpa: number;
  dpa12m: number;
  base: 'TTM' | 'Anual';
  periodoReferencia: string;
}

export interface GeneratedFii {
  ticker: string;
  name: string;
  friendlyName: string;
  segment: FiiSegment;
  type: FiiType;
  price: number;
  changePercent: number;
  pvp: number;
  dy12m: number;
  lastDividend: number;
  lastDividendDate?: string;
  patrimonioLiquido: number;
  cotistas?: number;
  administrador?: string;
  pontosDestaque: string[];
  periodoReferencia: string;
}

type Skip = { skip: string };

const round = (n: number, d = 2) => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

const LOWER = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em']);

/** "PETROLEO BRASILEIRO S.A. PETROBRAS" → "Petroleo Brasileiro Petrobras" */
export function prettyName(raw: string): string {
  const cleaned = raw
    .replace(/\s*-?\s*EM RECUPERA[CÇ][AÃ]O JUDICIAL/gi, '')
    .replace(/\bS\.?\s?\/?\s?A\.?(?=\s|$|-)/gi, '')
    .replace(/\s*-\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned
    .toLowerCase()
    .split(' ')
    .map((w, i) => (i > 0 && LOWER.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Nome curto de FII, sem o "Fundo de Investimento Imobiliário" e sufixos legais. */
export function prettyFundName(raw: string): string {
  const cleaned = raw
    .replace(/FUNDO DE INVESTIMENTO IMOBILI[AÁ]RIO/gi, '')
    .replace(/FDO\.? INV\.? IMOB\.?/gi, '')
    .replace(/RESPONSABILIDADE LIMITADA/gi, '')
    .replace(/\bRL\b/gi, '')
    .replace(/\bFII\b/gi, '')
    .replace(/[-–]\s*(?=[-–]|$)/g, '')
    .replace(/^\s*[-–]\s*/, '')
    .replace(/\s+[-–]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return prettyName(cleaned || raw);
}

/**
 * Valor de mercado da companhia. A brapi informa o valor da empresa inteira em cada ticker
 * (PETR3 e PETR4 trazem o mesmo número); units costumam vir sem ele, então usamos o de
 * outro ticker da mesma empresa.
 */
export function companyMarketCap(listing: Listing, quotes: Map<string, BrapiQuote>): number | null {
  const caps = listing.tickers.map((t) => quotes.get(t)?.market_cap ?? 0).filter((v) => v > 0);
  return caps.length ? Math.max(...caps) : null;
}

export function buildStock(
  ticker: string,
  listing: Listing,
  summary: CompanySummary | undefined,
  quote: BrapiQuote | undefined,
  marketCap: number | null = quote?.market_cap ?? null
): GeneratedStock | Skip {
  if (!quote || !quote.close || quote.close <= 0) return { skip: 'sem cotação' };
  if (!marketCap || marketCap <= 0) return { skip: 'sem valor de mercado' };
  if (!summary) return { skip: 'sem demonstrações' };
  const { netIncome, equity, revenue, dividendsPaid, ebitda, netDebt } = summary;
  if (netIncome == null || equity == null || equity === 0) {
    return { skip: 'demonstrações incompletas' };
  }

  const price = quote.close;
  const dividends = dividendsPaid ?? 0;

  return {
    ticker,
    name: listing.name ?? summary.name,
    friendlyName: prettyName(listing.name ?? summary.name),
    sector: listing.sector || quote.sector || 'Outros',
    price: round(price),
    changePercent: round(quote.change ?? 0),
    volume: quote.volume ?? 0,
    pl: round(marketCap / netIncome),
    pvp: round(marketCap / equity),
    dy: round((dividends / marketCap) * 100, 1),
    roe: round((netIncome / equity) * 100, 1),
    margemLiquida: revenue != null && revenue > 0 ? round((netIncome / revenue) * 100, 1) : null,
    dividaLiquidaEbitda: ebitda != null && ebitda > 0 && netDebt != null ? round(netDebt / ebitda) : null,
    // Valores por ação derivados do valor de mercado, para funcionar também com units e várias classes
    lpa: round((price * netIncome) / marketCap),
    vpa: round((price * equity) / marketCap),
    dpa12m: round((price * dividends) / marketCap),
    base: summary.basis,
    periodoReferencia: summary.periodEnd,
  };
}

const brl = (n: number) =>
  n >= 1e9
    ? `R$ ${(n / 1e9).toFixed(1).replace('.', ',')} bilhões`
    : n >= 1e6
      ? `R$ ${(n / 1e6).toFixed(0)} milhões`
      : `R$ ${Math.round(n).toLocaleString('pt-BR')}`;

export function buildFii(
  ticker: string,
  fund: FundRecord,
  kind: { segment: FiiSegment; type: FiiType },
  dist: { last12m: number; last: number | null; lastMonth: string | null; months: number },
  quote: BrapiQuote | undefined
): GeneratedFii | Skip {
  if (!quote || !quote.close || quote.close <= 0) return { skip: 'sem cotação' };
  if (!fund.bookValuePerQuota || fund.bookValuePerQuota <= 0) return { skip: 'sem valor patrimonial' };
  if (!fund.netAssets || fund.netAssets <= 0) return { skip: 'sem patrimônio' };
  if (dist.months < 6 || dist.last == null) return { skip: 'menos de 6 meses de informes' };

  const price = quote.close;
  // Com menos de 12 meses informados, anualiza pela média dos meses disponíveis
  const annual = dist.months < 12 ? (dist.last12m * 12) / dist.months : dist.last12m;
  const dy12m = (annual / price) * 100;
  const pvp = price / fund.bookValuePerQuota;
  if (dy12m < 0 || dy12m > 40) return { skip: 'rendimento fora da faixa plausível' };
  if (pvp <= 0 || pvp > 10) return { skip: 'P/VP fora da faixa plausível' };

  const pontos: string[] = [`Patrimônio líquido de ${brl(fund.netAssets)}`];
  if (fund.holders) pontos.push(`${Math.round(fund.holders).toLocaleString('pt-BR')} cotistas no último informe`);
  pontos.push(
    pvp < 1
      ? `Cota negociada abaixo do valor patrimonial (P/VP ${pvp.toFixed(2).replace('.', ',')})`
      : `Cota negociada acima do valor patrimonial (P/VP ${pvp.toFixed(2).replace('.', ',')})`
  );
  if (fund.segment) pontos.push(`Segmento informado à CVM: ${fund.segment}`);

  const name = fund.name ?? ticker;
  return {
    ticker,
    name,
    friendlyName: prettyFundName(name),
    segment: kind.segment,
    type: kind.type,
    price: round(price),
    changePercent: round(quote.change ?? 0),
    pvp: round(pvp),
    dy12m: round(dy12m, 1),
    lastDividend: round(dist.last, 2),
    lastDividendDate: dist.lastMonth ?? undefined,
    patrimonioLiquido: Math.round(fund.netAssets),
    cotistas: fund.holders ? Math.round(fund.holders) : undefined,
    administrador: fund.administrator || undefined,
    pontosDestaque: pontos,
    periodoReferencia: fund.referenceDate ?? '',
  };
}
