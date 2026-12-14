import { FundamentalStock, FiiItem, ScreenerFilterState } from '../types/fundamental';
import { getFundamentalStocks } from '../data/fundamentalData';
import { FII_DATASET } from '../data/fiiData';

export async function getScreenerStocks(
  filters: ScreenerFilterState
): Promise<{ stocks: FundamentalStock[]; totalCount: number }> {
  // Obter lista base calculada com multiplicadores e yield parametrizados
  let list = getFundamentalStocks(filters.grahamMultiplier, filters.bazinYieldReq);

  // Aplicar Presets consagrados
  if (filters.preset === 'graham') {
    // Graham: P/L > 0 e <= 15, P/VP <= 1.5, margem de segurança positiva
    list = list.filter((s) => s.pl > 0 && s.pl <= 15 && s.pvp <= 1.5 && s.grahamMargin > 0);
    list.sort((a, b) => b.grahamMargin - a.grahamMargin);
  } else if (filters.preset === 'bazin') {
    // Bazin: DY >= bazinYieldReq, Preço Teto > Preço Atual, dívida controlada
    list = list.filter((s) => s.dy >= filters.bazinYieldReq && s.bazinDiscount > 0 && (s.dividaLiquidaEbitda == null || s.dividaLiquidaEbitda <= 3.0));
    list.sort((a, b) => b.bazinDiscount - a.bazinDiscount);
  } else if (filters.preset === 'greenblatt') {
    // Fórmula Mágica: ordenada pelo ranking combinado Greenblatt
    list = list.filter((s) => s.greenblattRank !== undefined);
    list.sort((a, b) => (a.greenblattRank || 999) - (b.greenblattRank || 999));
  } else if (filters.preset === 'dividendos') {
    // Dividendos Sustentáveis: DY >= 6%, ROE >= 10%, P/L <= 15
    list = list.filter((s) => s.dy >= 6.0 && s.roe >= 10.0 && s.pl > 0 && s.pl <= 16);
    list.sort((a, b) => b.dy - a.dy);
  }

  // Filtros manuais
  if (filters.sector && filters.sector !== 'TODOS') {
    list = list.filter((s) => s.sector.toLowerCase().includes(filters.sector.toLowerCase()));
  }

  if (filters.minPrice > 0) {
    list = list.filter((s) => s.price >= filters.minPrice);
  }
  if (filters.maxPrice < 1000) {
    list = list.filter((s) => s.price <= filters.maxPrice);
  }

  if (filters.minPl > 0) {
    list = list.filter((s) => s.pl >= filters.minPl);
  }
  if (filters.maxPl < 100) {
    list = list.filter((s) => s.pl <= filters.maxPl);
  }

  if (filters.minPvp > 0) {
    list = list.filter((s) => s.pvp >= filters.minPvp);
  }
  if (filters.maxPvp < 20) {
    list = list.filter((s) => s.pvp <= filters.maxPvp);
  }

  if (filters.minDy > 0) {
    list = list.filter((s) => s.dy >= filters.minDy);
  }
  if (filters.maxDy < 50) {
    list = list.filter((s) => s.dy <= filters.maxDy);
  }

  if (filters.minRoe > 0) {
    list = list.filter((s) => s.roe >= filters.minRoe);
  }

  if (filters.minMargem > 0) {
    list = list.filter((s) => s.margemLiquida != null && s.margemLiquida >= filters.minMargem);
  }

  if (filters.minVolume > 0) {
    list = list.filter((s) => s.volume >= filters.minVolume);
  }

  return { stocks: list, totalCount: list.length };
}

export interface FiiOverviewMetrics {
  avgPvp: number;
  avgDy12m: number;
  avgVacanciaFisica: number | null; // null quando os dados não trazem vacância
  totalFunds: number;
  totalMarketCap: number;
}

export async function getFiisList(
  segment: string = 'TODOS',
  typeFilter: string = 'TODOS',
  maxPvp?: number,
  minDy?: number,
  maxVacancia?: number
): Promise<{ fiis: FiiItem[]; overview: FiiOverviewMetrics }> {
  let list = [...FII_DATASET];

  if (segment !== 'TODOS') {
    list = list.filter((f) => f.segment === segment);
  }

  if (typeFilter !== 'TODOS') {
    list = list.filter((f) => f.type === typeFilter);
  }

  if (maxPvp !== undefined && maxPvp > 0) {
    list = list.filter((f) => f.pvp <= maxPvp);
  }

  if (minDy !== undefined && minDy > 0) {
    list = list.filter((f) => f.dy12m >= minDy);
  }

  if (maxVacancia !== undefined && maxVacancia < 100) {
    // FIIs sem vacância informada não são descartados pelo filtro
    list = list.filter((f) => f.vacanciaFisica == null || f.vacanciaFisica <= maxVacancia);
  }

  // Calcular overview metrics da lista total
  const total = FII_DATASET.length;
  const avgPvp = parseFloat((FII_DATASET.reduce((acc, f) => acc + f.pvp, 0) / total).toFixed(2));
  const avgDy12m = parseFloat((FII_DATASET.reduce((acc, f) => acc + f.dy12m, 0) / total).toFixed(1));
  const vacancias = FII_DATASET.filter((f) => f.type === 'Tijolo' && f.vacanciaFisica != null).map((f) => f.vacanciaFisica as number);
  const avgVacanciaFisica =
    vacancias.length > 0 ? parseFloat((vacancias.reduce((acc, v) => acc + v, 0) / vacancias.length).toFixed(1)) : null;
  const totalMarketCap = FII_DATASET.reduce((acc, f) => acc + f.patrimonioLiquido, 0);

  return {
    fiis: list,
    overview: {
      avgPvp,
      avgDy12m,
      avgVacanciaFisica,
      totalFunds: total,
      totalMarketCap,
    },
  };
}
