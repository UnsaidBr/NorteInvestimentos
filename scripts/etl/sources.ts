// Downloads: Portal de Dados Abertos da CVM (licença ODbL) e lista de cotações da brapi.dev.

import { unzipSync } from 'fflate';
import { decodeText } from './csv';

export const CVM_BASE = 'https://dados.cvm.gov.br/dados';

export const cvmUrls = {
  dfp: (year: number) => `${CVM_BASE}/CIA_ABERTA/DOC/DFP/DADOS/dfp_cia_aberta_${year}.zip`,
  itr: (year: number) => `${CVM_BASE}/CIA_ABERTA/DOC/ITR/DADOS/itr_cia_aberta_${year}.zip`,
  fca: (year: number) => `${CVM_BASE}/CIA_ABERTA/DOC/FCA/DADOS/fca_cia_aberta_${year}.zip`,
  fii: (year: number) => `${CVM_BASE}/FII/DOC/INF_MENSAL/DADOS/inf_mensal_fii_${year}.zip`,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Baixa um arquivo com até 3 tentativas. Devolve null para 404 (ano ainda sem arquivo). */
export async function download(url: string, timeoutMs = 180_000): Promise<Uint8Array | null> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      lastError = err;
      console.warn(`[download] ${url} falhou (tentativa ${attempt}/3): ${(err as Error)?.message ?? err}`);
      await sleep(2_000 * attempt);
    }
  }
  throw new Error(`Não foi possível baixar ${url}: ${(lastError as Error)?.message ?? lastError}`);
}

/** Extrai só os arquivos pedidos de um ZIP, já como texto. */
export function unzipText(zip: Uint8Array, wanted: (name: string) => boolean): Map<string, string> {
  const files = unzipSync(zip, { filter: (f) => wanted(f.name) });
  const out = new Map<string, string>();
  for (const [name, bytes] of Object.entries(files)) out.set(name, decodeText(bytes));
  return out;
}

export interface BrapiQuote {
  stock: string;
  name?: string;
  close: number | null;
  change: number | null;
  volume: number | null;
  market_cap: number | null;
  sector?: string | null;
  type?: string;
}

/**
 * Lista de cotações de todos os ativos de um tipo em poucas requisições (até 2.000 por página).
 * Com BRAPI_TOKEN definido, o token vai no cabeçalho (nunca na URL, para não aparecer em logs).
 */
export async function fetchBrapiList(type: 'stock' | 'fund', token?: string): Promise<BrapiQuote[]> {
  const out: BrapiQuote[] = [];
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  for (let page = 1; page <= 5; page++) {
    const url = `https://brapi.dev/api/quote/list?type=${type}&limit=2000&page=${page}`;
    let body: any = null;
    for (let attempt = 1; attempt <= 3 && !body; attempt++) {
      try {
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        body = await res.json();
      } catch (err) {
        console.warn(`[brapi] lista ${type} página ${page} falhou (tentativa ${attempt}/3): ${(err as Error)?.message ?? err}`);
        await sleep(3_000 * attempt);
      }
    }
    if (!body) throw new Error(`brapi: não foi possível obter a lista de ${type}`);
    out.push(...((body.stocks ?? []) as BrapiQuote[]));
    if (!body.hasNextPage) break;
  }
  return out;
}
