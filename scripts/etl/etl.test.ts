// Testes do robô de dados com linhas no mesmo formato dos arquivos da CVM.
// Rodar: npm run test:etl

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeText, parseCsv, Row } from './csv';
import { addStatementRows, Filing, listingsFromFca, pickFilings, Statement, summarize, trailing } from './companies';
import { classify, distributions, foldComposition, foldInformes, FundRecord, tickerFromIsin } from './fiis';
import { buildFii, buildStock, companyMarketCap, prettyFundName, prettyName } from './indicators';

const base = {
  CNPJ_CIA: '33.000.167/0001-01',
  CD_CVM: '9512',
  DENOM_CIA: 'PETROLEO BRASILEIRO S.A. PETROBRAS',
  MOEDA: 'REAL',
  ESCALA_MOEDA: 'MIL',
};

function line(refer: string, code: string, label: string, value: number, opts: Partial<Row> = {}): Row {
  return {
    ...base,
    DT_REFER: refer,
    VERSAO: '1',
    ORDEM_EXERC: 'ÚLTIMO',
    DT_INI_EXERC: `${refer.slice(0, 4)}-01-01`,
    DT_FIM_EXERC: refer,
    CD_CONTA: code,
    DS_CONTA: label,
    VL_CONTA: String(value),
    ...opts,
  };
}

function build(rows: Partial<Record<Statement, Row[]>>): Map<string, Filing[]> {
  const filings = new Map<string, Filing>();
  for (const [st, list] of Object.entries(rows)) addStatementRows(filings, st as Statement, list!, true);
  return pickFilings(filings);
}

const annualRows = {
  DRE: [
    line('2025-12-31', '3.01', 'Receita de Venda de Bens e/ou Serviços', 1000),
    line('2025-12-31', '3.05', 'Resultado Antes do Resultado Financeiro e dos Tributos', 300),
    line('2025-12-31', '3.11', 'Lucro/Prejuízo Consolidado do Período', 200),
    line('2025-12-31', '3.11.01', 'Atribuído a Sócios da Empresa Controladora', 180),
    line('2025-12-31', '3.11.02', 'Atribuído a Sócios Não Controladores', 20),
    line('2025-12-31', '3.99', 'Lucro por Ação - (Reais / Ação)', 0, { ESCALA_MOEDA: 'UNIDADE' }),
  ],
  BPA: [
    line('2025-12-31', '1.01.01', 'Caixa e Equivalentes de Caixa', 50),
    line('2025-12-31', '1.01.02', 'Aplicações Financeiras', 10),
  ],
  BPP: [
    line('2025-12-31', '2.01.04', 'Empréstimos e Financiamentos', 100),
    line('2025-12-31', '2.02.01', 'Empréstimos e Financiamentos', 200),
    line('2025-12-31', '2.03', 'Patrimônio Líquido Consolidado', 1100),
    line('2025-12-31', '2.03.09', 'Participação dos Acionistas Não Controladores', 100),
  ],
  DFC: [
    line('2025-12-31', '6.01.01.02', 'Depreciação, depleção e amortização', 50),
    line('2025-12-31', '6.03.05', 'Dividendos pagos', -60),
    line('2025-12-31', '6.03.06', 'Juros sobre o capital próprio pagos', -20),
    line('2025-12-31', '6.03.07', 'Dividendos pagos a acionistas não controladores', -5),
  ],
};

test('resumo anual de empresa comum', () => {
  const annual = build(annualRows);
  const s = summarize(annual.get('9512')!, []);
  assert.ok(s);
  assert.equal(s.financial, false);
  assert.equal(s.basis, 'Anual');
  assert.equal(s.revenue, 1_000_000);
  assert.equal(s.netIncome, 180_000); // parcela da controladora
  assert.equal(s.ebitda, 350_000); // EBIT + D&A
  assert.equal(s.dividendsPaid, 80_000); // sem os pagos a minoritários
  assert.equal(s.equity, 1_000_000); // PL sem minoritários
  assert.equal(s.netDebt, 240_000); // 300 de dívida − 60 de caixa
});

test('12 meses com ITR: ano fechado + acumulado atual − acumulado anterior', () => {
  const annual = build(annualRows);
  const q = (code: string, label: string, cur: number, prev: number, st: 'DRE' | 'DFC' = 'DRE'): Row[] => [
    line('2026-09-30', code, label, cur, { DT_INI_EXERC: '2026-01-01', DT_FIM_EXERC: '2026-09-30' }),
    line('2026-09-30', code, label, cur / 3, { DT_INI_EXERC: '2026-07-01', DT_FIM_EXERC: '2026-09-30' }),
    line('2026-09-30', code, label, prev, { ORDEM_EXERC: 'PENÚLTIMO', DT_INI_EXERC: '2025-01-01', DT_FIM_EXERC: '2025-09-30' }),
  ];
  const quarterly = build({
    DRE: [
      ...q('3.01', 'Receita de Venda de Bens e/ou Serviços', 900, 750),
      ...q('3.05', 'Resultado Antes do Resultado Financeiro e dos Tributos', 240, 225),
      ...q('3.11', 'Lucro/Prejuízo Consolidado do Período', 150, 150),
      ...q('3.11.01', 'Atribuído a Sócios da Empresa Controladora', 120, 135),
    ],
    BPP: [line('2026-09-30', '2.03', 'Patrimônio Líquido Consolidado', 1300, { DT_INI_EXERC: '' })],
  });
  const s = summarize(annual.get('9512')!, quarterly.get('9512')!);
  assert.ok(s);
  assert.equal(s.basis, 'TTM');
  assert.equal(s.revenue, (1000 + 900 - 750) * 1000);
  assert.equal(s.netIncome, (180 + 120 - 135) * 1000);
  assert.equal(s.equity, 1_300_000); // balanço do ITR mais recente
  assert.equal(s.periodEnd, '2026-09-30');
  assert.equal(trailing(10, null, 5), 10);
});

test('banco: lucro achado pelo rótulo e sem dívida/EBITDA', () => {
  const bank = (code: string, label: string, v: number) =>
    line('2025-12-31', code, label, v, { CD_CVM: '19348', CNPJ_CIA: '60.872.504/0001-23' });
  const filings = build({
    DRE: [
      bank('3.01', 'Receitas da Intermediação Financeira', 5000),
      bank('3.09', 'Lucro ou Prejuízo Líquido Consolidado do Período', 800),
      bank('3.09.01', 'Atribuído a Sócios da Empresa Controladora', 780),
    ],
    BPP: [bank('2.08', 'Patrimônio Líquido Consolidado', 4000), bank('2.08.09', 'Participação de Acionistas Não Controladores', 100)],
  });
  const s = summarize(filings.get('19348')!, []);
  assert.ok(s);
  assert.equal(s.financial, true);
  assert.equal(s.netIncome, 780_000);
  assert.equal(s.equity, 3_900_000);
  assert.equal(s.ebitda, null);
  assert.equal(s.netDebt, null);
});

test('indicadores de ação', () => {
  const s = summarize(build(annualRows).get('9512')!, [])!;
  const stock = buildStock('PETR4', { cnpj: s.cnpj, tickers: ['PETR4'], sector: 'Petróleo e Gás' }, s, {
    stock: 'PETR4',
    close: 10,
    change: 1.234,
    volume: 1000,
    market_cap: 1_800_000,
  });
  assert.ok(!('skip' in stock));
  assert.equal(stock.pl, 10); // 1,8 mi / 180 mil
  assert.equal(stock.pvp, 1.8);
  assert.equal(stock.roe, 18);
  assert.equal(stock.dy, 4.4); // 80 mil / 1,8 mi
  assert.equal(stock.lpa, 1);
  assert.equal(stock.dividaLiquidaEbitda, 0.69);
  assert.deepEqual(buildStock('PETR4', { cnpj: '', tickers: [] }, s, undefined), { skip: 'sem cotação' });
});

test('FCA: tickers ativos em bolsa da versão mais nova', () => {
  const vm = (o: Partial<Row>): Row => ({
    CNPJ_Companhia: '33.000.167/0001-01',
    Versao: '2',
    Valor_Mobiliario: 'Ações Preferenciais',
    Codigo_Negociacao: 'PETR4',
    Mercado: 'Bolsa',
    Data_Fim_Negociacao: '',
    ...o,
  });
  const listings = listingsFromFca(
    [
      vm({}),
      vm({ Valor_Mobiliario: 'Ações Ordinárias', Codigo_Negociacao: 'PETR3' }),
      vm({ Valor_Mobiliario: 'Debêntures', Codigo_Negociacao: 'PETR16' }),
      vm({ Codigo_Negociacao: 'PETR5', Data_Fim_Negociacao: '2020-01-01' }),
      vm({ Versao: '1', Codigo_Negociacao: 'PETR9' }),
    ],
    [{ CNPJ_Companhia: '33.000.167/0001-01', Versao: '2', Setor_Atividade: 'Petróleo e Gás', Nome_Empresarial: 'PETROBRAS' }]
  );
  const l = listings.get('33000167000101');
  assert.deepEqual(l?.tickers.sort(), ['PETR3', 'PETR4']);
  assert.equal(l?.sector, 'Petróleo e Gás');
});

test('FII: rendimentos de 12 meses e indicadores', () => {
  const funds = new Map<string, FundRecord>();
  const comp: Row[] = [];
  for (let m = 1; m <= 12; m++) {
    const month = String(m).padStart(2, '0');
    comp.push({
      CNPJ_Fundo_Classe: '11.728.688/0001-47',
      Data_Referencia: `2026-${month}-01`,
      Versao: '1',
      Patrimonio_Liquido: '1000000000',
      Cotas_Emitidas: '10000000',
      Valor_Patrimonial_Cotas: '100',
      Percentual_Dividend_Yield_Mes: '0.008',
      Total_Numero_Cotistas: '250000',
    });
  }
  foldInformes(
    funds,
    [
      {
        CNPJ_Fundo_Classe: '11.728.688/0001-47',
        Data_Referencia: '2026-12-01',
        Versao: '1',
        Nome_Fundo_Classe: 'FUNDO DE INVESTIMENTO IMOBILIÁRIO - FII CSHG LOGÍSTICA',
        Codigo_ISIN: 'BRHGLGCTF004',
        Segmento_Atuacao: 'Logística',
      },
    ],
    comp
  );
  const fund = funds.get('11728688000147')!;
  const dist = distributions(fund);
  assert.equal(dist.months, 12);
  assert.ok(Math.abs(dist.last12m - 9.6) < 1e-9);
  assert.equal(tickerFromIsin(fund.isin), 'HGLG11');
  assert.deepEqual(classify(fund), { segment: 'Logística', type: 'Tijolo' });

  const fii = buildFii('HGLG11', fund, classify(fund), dist, { stock: 'HGLG11', close: 96, change: 0, volume: 0, market_cap: null });
  assert.ok(!('skip' in fii));
  assert.equal(fii.pvp, 0.96);
  assert.equal(fii.dy12m, 10);
  assert.equal(fii.lastDividend, 0.8);
  assert.equal(fii.friendlyName, 'Cshg Logística');
});

test('CSV em Latin-1 e nomes', () => {
  const bytes = new Uint8Array([...'A;B\n'].map((c) => c.charCodeAt(0)).concat([0xda, 0x4c, 0x54, 0x3b, 0x31, 0x0a]));
  const rows = parseCsv(decodeText(bytes));
  assert.deepEqual(rows, [{ A: 'ÚLT', B: '1' }]);
  assert.deepEqual(parseCsv('A;B\n"x;y";2\n'), [{ A: 'x;y', B: '2' }]);
  assert.equal(prettyName('PETROLEO BRASILEIRO S.A. PETROBRAS'), 'Petroleo Brasileiro Petrobras');
  assert.equal(prettyName('BANCO DO BRASIL S.A.'), 'Banco do Brasil');
  assert.equal(prettyFundName('KINEA RENDA IMOBILIÁRIA FUNDO DE INVESTIMENTO IMOBILIÁRIO - FII'), 'Kinea Renda Imobiliária');
  assert.equal(prettyFundName('FII MAXI RENDA RL'), 'Maxi Renda');
});

test('lucro da controladora zerado: usa o total', () => {
  const rows = {
    ...annualRows,
    DRE: annualRows.DRE.map((r) => (r.CD_CONTA === '3.11.01' ? { ...r, VL_CONTA: '0' } : r)),
  };
  const s = summarize(build(rows).get('9512')!, [])!;
  assert.equal(s.netIncome, 200_000);
});

test('unit sem valor de mercado usa o da companhia; holding sem receita fica sem margem', () => {
  const s = summarize(build(annualRows).get('9512')!, [])!;
  const listing = { cnpj: s.cnpj, tickers: ['TAEE3', 'TAEE11'] };
  const quotes = new Map([
    ['TAEE3', { stock: 'TAEE3', close: 10, change: 0, volume: 0, market_cap: 1_800_000 }],
    ['TAEE11', { stock: 'TAEE11', close: 30, change: 0, volume: 0, market_cap: null }],
  ]);
  assert.equal(companyMarketCap(listing, quotes), 1_800_000);
  const unit = buildStock('TAEE11', listing, { ...s, revenue: 0 }, quotes.get('TAEE11'), companyMarketCap(listing, quotes));
  assert.ok(!('skip' in unit));
  assert.equal(unit.pl, 10);
  assert.equal(unit.lpa, 3); // preço da unit / P/L
  assert.equal(unit.margemLiquida, null);
});

test('FII classificado pela composição da carteira, não só pelo segmento declarado', () => {
  const funds = new Map<string, FundRecord>([
    ['97521225000125', { cnpj: '97521225000125', segment: 'Logística', months: new Map() }],
    ['11728688000147', { cnpj: '11728688000147', segment: 'Multicategoria', months: new Map() }],
  ]);
  const ap = (cnpj: string, o: Partial<Row>): Row => ({ CNPJ_Fundo_Classe: cnpj, Data_Referencia: '2026-10-01', Versao: '1', ...o });
  foldComposition(funds, [
    ap('97.521.225/0001-25', { CRI: '3000000000', Imoveis_Renda_Acabados: '100000000' }),
    ap('11.728.688/0001-47', { Direitos_Bens_Imoveis: '5000000000', Imoveis_Renda_Acabados: '5000000000', CRI: '200000000' }),
  ]);
  assert.deepEqual(classify(funds.get('97521225000125')!), { segment: 'Papel / CRIs', type: 'Papel' });
  assert.deepEqual(classify(funds.get('11728688000147')!), { segment: 'Outros', type: 'Tijolo' });
});
