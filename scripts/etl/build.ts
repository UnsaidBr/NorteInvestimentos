// Robô diário de dados da NorteInvest.
//
// 1. Cotações de fechamento de ações e FIIs (brapi.dev, endpoint de listagem).
// 2. Cadastro das companhias e seus tickers (FCA, CVM).
// 3. Demonstrações financeiras anuais (DFP) e trimestrais (ITR) da CVM → indicadores em 12 meses.
// 4. Informe mensal dos FIIs (CVM) → P/VP, rendimentos, patrimônio e cotistas.
// 5. Grava src/data/generated/{stocks,fiis}.json, lidos pelo site.
//
// Uso: npm run data:update            (baixa, calcula e grava)
//      npm run data:update -- --check (baixa e calcula, sem gravar; mostra um resumo)

import fs from 'node:fs';
import path from 'node:path';
import { parseCsv, digits, Row } from './csv';
import { addStatementRows, CompanySummary, Filing, Flows, isRelevant, listingsFromFca, Listing, pickFilings, Statement, summarize } from './companies';
import { classify, distributions, foldComposition, foldInformes, FundRecord, tickerFromIsin } from './fiis';
import { BrapiQuote, cvmUrls, download, fetchBrapiList, unzipText } from './sources';
import { buildFii, buildStock, companyMarketCap, GeneratedFii, GeneratedStock } from './indicators';

const CHECK_ONLY = process.argv.includes('--check');
const OUT_DIR = path.resolve('src/data/generated');
const MIN_STOCKS = 150;
const MIN_FIIS = 100;

const log = (msg: string) => console.log(`[dados] ${msg}`);

function readCsvFromZip(zip: Uint8Array, fileName: string, keep?: (r: Row) => boolean): Row[] {
  const files = unzipText(zip, (name) => name.endsWith(fileName));
  const text = [...files.values()][0];
  if (!text) return [];
  return parseCsv(text, keep);
}

async function loadListings(year: number): Promise<Map<string, Listing>> {
  const merged = new Map<string, Listing>();
  for (const y of [year - 1, year]) {
    const zip = await download(cvmUrls.fca(y));
    if (!zip) {
      log(`FCA ${y}: ainda não publicado`);
      continue;
    }
    const listings = listingsFromFca(
      readCsvFromZip(zip, `fca_cia_aberta_valor_mobiliario_${y}.csv`),
      readCsvFromZip(zip, `fca_cia_aberta_geral_${y}.csv`)
    );
    for (const [cnpj, l] of listings) merged.set(cnpj, l); // o ano mais novo prevalece
    log(`FCA ${y}: ${listings.size} companhias com ações em bolsa`);
  }
  return merged;
}

const STATEMENT_FILES: Array<{ statement: Statement; file: string }> = [
  { statement: 'DRE', file: 'DRE' },
  { statement: 'BPA', file: 'BPA' },
  { statement: 'BPP', file: 'BPP' },
  { statement: 'DFC', file: 'DFC_MI' },
  { statement: 'DFC', file: 'DFC_MD' },
];

async function loadFilings(doc: 'dfp' | 'itr', years: number[], cnpjs: Set<string>): Promise<Map<string, Filing[]>> {
  const filings = new Map<string, Filing>();
  for (const y of years) {
    const zip = await download(doc === 'dfp' ? cvmUrls.dfp(y) : cvmUrls.itr(y));
    if (!zip) {
      log(`${doc.toUpperCase()} ${y}: ainda não publicado`);
      continue;
    }
    for (const { statement, file } of STATEMENT_FILES) {
      for (const group of ['con', 'ind'] as const) {
        const rows = readCsvFromZip(
          zip,
          `${doc}_cia_aberta_${file}_${group}_${y}.csv`,
          (r) => cnpjs.has(digits(r.CNPJ_CIA)) && isRelevant(statement, r.CD_CONTA)
        );
        addStatementRows(filings, statement, rows, group === 'con');
      }
    }
    log(`${doc.toUpperCase()} ${y}: lido`);
  }
  return pickFilings(filings);
}

async function loadFunds(year: number): Promise<Map<string, FundRecord>> {
  const funds = new Map<string, FundRecord>();
  for (const y of [year - 1, year]) {
    const zip = await download(cvmUrls.fii(y));
    if (!zip) {
      log(`Informe de FII ${y}: ainda não publicado`);
      continue;
    }
    foldInformes(
      funds,
      readCsvFromZip(zip, `inf_mensal_fii_geral_${y}.csv`),
      readCsvFromZip(zip, `inf_mensal_fii_complemento_${y}.csv`)
    );
    foldComposition(funds, readCsvFromZip(zip, `inf_mensal_fii_ativo_passivo_${y}.csv`));
    log(`Informe de FII ${y}: lido`);
  }
  return funds;
}

/** Tickers conferidos nos logs a cada execução */
const SAMPLE = ['PETR4', 'VALE3', 'ITUB4', 'BBAS3', 'TAEE11', 'BBSE3', 'MXRF11', 'HGLG11', 'KNRI11'];

const fmt = (n: number | null | undefined) => (n == null ? '-' : Math.abs(n) >= 1e6 ? `${(n / 1e9).toFixed(2)}bi` : String(n));
const flowsText = (f?: Flows) =>
  f ? `${f.start ?? ''}..${f.end ?? ''} rec ${fmt(f.revenue)} ebit ${fmt(f.ebit)} da ${fmt(f.depreciation)} ll ${fmt(f.netIncome)} div ${fmt(f.dividendsPaid)}` : '-';

function describeStock(
  ticker: string,
  listing: Listing,
  summary: CompanySummary | undefined,
  quote: BrapiQuote | undefined,
  result: GeneratedStock | { skip: string }
): string {
  const head = 'skip' in result ? `IGNORADO: ${result.skip}` : `pl ${result.pl} pvp ${result.pvp} dy ${result.dy} roe ${result.roe}`;
  const q = quote ? `preço ${quote.close} mc ${fmt(quote.market_cap)} brapi "${quote.name ?? ''}"` : 'sem cotação';
  if (!summary) return `${ticker} | ${head} | ${q} | sem resumo CVM | tickers ${listing.tickers.join(',')}`;
  const p = summary.parts;
  return (
    `${ticker} | ${head} | ${q} | ${summary.basis} fin=${summary.financial} | ll ${fmt(summary.netIncome)} rec ${fmt(summary.revenue)} ` +
    `pl ${fmt(summary.equity)} div ${fmt(summary.dividendsPaid)} ebitda ${fmt(summary.ebitda)} dl ${fmt(summary.netDebt)} | ` +
    `anual: ${flowsText(p?.annual)} | ytd: ${flowsText(p?.ytd)} | ytd ant: ${flowsText(p?.ytdPrevious)} | balanço ${p?.balanceDate} con=${p?.consolidated}`
  );
}

function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

async function main() {
  const year = new Date().getUTCFullYear();
  const token = process.env.BRAPI_TOKEN || undefined;

  // 1. Cotações
  const [stockQuotes, fundQuotes] = await Promise.all([fetchBrapiList('stock', token), fetchBrapiList('fund', token)]);
  const quotes = new Map<string, BrapiQuote>();
  for (const q of [...stockQuotes, ...fundQuotes]) if (q?.stock) quotes.set(q.stock.toUpperCase(), q);
  log(`brapi: ${stockQuotes.length} ações/units e ${fundQuotes.length} fundos com cotação`);

  // 2. Cadastro e tickers
  const listings = await loadListings(year);
  const cnpjs = new Set(listings.keys());

  // 3. Demonstrações
  const annual = await loadFilings('dfp', [year - 2, year - 1], cnpjs);
  const quarterly = await loadFilings('itr', [year - 1, year], cnpjs);
  const summaries = new Map<string, CompanySummary>();
  for (const [cdCvm, list] of annual) {
    const s = summarize(list, quarterly.get(cdCvm) ?? []);
    if (s) summaries.set(s.cnpj, s);
  }
  log(`Demonstrações: ${summaries.size} companhias com resumo`);

  const stocks: GeneratedStock[] = [];
  const skipped: Record<string, number> = {};
  const diagnostics = new Map<string, string>();
  for (const listing of listings.values()) {
    const summary = summaries.get(listing.cnpj);
    for (const ticker of listing.tickers) {
      const quote = quotes.get(ticker);
      const result = buildStock(ticker, listing, summary, quote, companyMarketCap(listing, quotes));
      if (SAMPLE.includes(ticker)) diagnostics.set(ticker, describeStock(ticker, listing, summary, quote, result));
      if ('skip' in result) skipped[result.skip] = (skipped[result.skip] ?? 0) + 1;
      else stocks.push(result);
    }
  }
  stocks.sort((a, b) => a.ticker.localeCompare(b.ticker));
  log(`Ações: ${stocks.length} com indicadores; ignoradas: ${JSON.stringify(skipped)}`);

  // 4. FIIs
  const funds = await loadFunds(year);
  const fiis: GeneratedFii[] = [];
  const skippedFii: Record<string, number> = {};
  const seen = new Set<string>();
  for (const fund of funds.values()) {
    const ticker = tickerFromIsin(fund.isin);
    if (!ticker || seen.has(ticker)) continue;
    const result = buildFii(ticker, fund, classify(fund), distributions(fund), quotes.get(ticker));
    if (SAMPLE.includes(ticker)) {
      const g = fund.rawGeral ?? {};
      diagnostics.set(
        ticker,
        `${ticker} | ${'skip' in result ? `IGNORADO: ${result.skip}` : `pvp ${result.pvp} dy ${result.dy12m} ult ${result.lastDividend} seg ${result.segment}/${result.type}`} | ` +
          `brapi "${quotes.get(ticker)?.name ?? '-'}" | composição ${JSON.stringify(fund.composition ?? null)} | ` +
          Object.entries(g)
            .filter(([k]) => !/CNPJ|Data_Referencia|Versao|Endereco|Telefone|Email|Site|Logradouro|Bairro|Cidade|CEP|UF|Complemento|Numero/i.test(k))
            .map(([k, v]) => `${k}=${v}`)
            .join('; ')
      );
    }
    if ('skip' in result) skippedFii[result.skip] = (skippedFii[result.skip] ?? 0) + 1;
    else {
      fiis.push(result);
      seen.add(ticker);
    }
  }
  fiis.sort((a, b) => a.ticker.localeCompare(b.ticker));
  log(`FIIs: ${fiis.length} com indicadores; ignorados: ${JSON.stringify(skippedFii)}`);

  // Resumo para conferência
  for (const t of SAMPLE) {
    if (diagnostics.has(t)) continue;
    const q = quotes.get(t);
    const inListing = [...listings.values()].some((l) => l.tickers.includes(t));
    diagnostics.set(t, `${t} | AUSENTE | no FCA: ${inListing} | cotação: ${q ? `${q.close} mc ${q.market_cap} "${q.name}"` : 'não'}`);
  }
  const report = {
    stocks: stocks.length,
    fiis: fiis.length,
    medianas: {
      pl: median(stocks.filter((s) => s.pl > 0).map((s) => s.pl)),
      pvp: median(stocks.map((s) => s.pvp)),
      dy: median(stocks.map((s) => s.dy)),
      roe: median(stocks.map((s) => s.roe)),
      fiiPvp: median(fiis.map((f) => f.pvp)),
      fiiDy: median(fiis.map((f) => f.dy12m)),
    },
  };
  console.log(JSON.stringify(report, null, 2));
  const lines = SAMPLE.map((t) => diagnostics.get(t)!);
  for (const l of lines) console.log(l);
  if (process.env.GITHUB_ACTIONS) {
    // Anotações na aba "Checks" do GitHub (até ~4 KB cada), para revisar sem baixar os arquivos
    const notice = (title: string, text: string) =>
      console.log(`::notice title=${title}::${text.slice(0, 3900).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A')}`);
    notice('Resumo dos dados', JSON.stringify(report));
    lines.forEach((l, i) => notice(`Amostra ${i + 1}`, l));
  }

  if (stocks.length < MIN_STOCKS || fiis.length < MIN_FIIS) {
    throw new Error(
      `Poucos ativos (${stocks.length} ações, ${fiis.length} FIIs). Os arquivos antigos foram mantidos; confira as fontes.`
    );
  }

  if (CHECK_ONLY) {
    log('Modo --check: nada foi gravado.');
    return;
  }

  const generatedAt = new Date().toISOString();
  const source = 'CVM (Dados Abertos, licença ODbL) e brapi.dev (cotações de fechamento)';
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'stocks.json'), JSON.stringify({ generatedAt, source, items: stocks }) + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'fiis.json'), JSON.stringify({ generatedAt, source, items: fiis }) + '\n');
  log(`Arquivos gravados em ${path.relative(process.cwd(), OUT_DIR)}`);
}

main().catch((err) => {
  console.error(`[dados] Falhou: ${err?.stack ?? err}`);
  process.exit(1);
});
