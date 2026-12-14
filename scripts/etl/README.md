# Robô de dados diários

Gera `src/data/generated/stocks.json` e `src/data/generated/fiis.json`, que o site lê no lugar das
tabelas fixas de `src/data/fundamentalData.ts` e `src/data/fiiData.ts`. Enquanto esses arquivos
estiverem vazios, o site continua usando as tabelas fixas e mostra o aviso de "dados estáticos".

## Como roda

- **Automático:** o workflow `.github/workflows/dados-diarios.yml` roda de segunda a sexta às 19h
  (Brasília), grava os arquivos e faz commit na branch principal. Também dá para rodar na mão em
  *Actions → Dados diários → Run workflow*.
- **Local:** `npm run data:update` (grava) ou `npm run data:update -- --check` (só confere).
- **Testes:** `npm run test:etl`.

Se a brapi ou a CVM falharem, ou vierem poucos ativos, o robô para sem sobrescrever os dados
anteriores.

## Fontes (custo zero)

| Dado | Fonte | Licença |
|---|---|---|
| Cadastro e tickers das companhias (FCA) | [Dados Abertos CVM](https://dados.cvm.gov.br/) | ODbL |
| Demonstrações anuais (DFP) e trimestrais (ITR) | Dados Abertos CVM | ODbL |
| Informe mensal dos FIIs | Dados Abertos CVM | ODbL |
| Cotação de fechamento, variação, volume e valor de mercado | [brapi.dev](https://brapi.dev/docs/acoes/list), endpoint de listagem (2 a 4 requisições por dia) | Termos da brapi; o plano pago é o recomendado para uso comercial |

O token da brapi é opcional: cadastre `BRAPI_TOKEN` em *Settings → Secrets and variables → Actions*.

## Metodologia

- **Lucro, receita, EBIT e dividendos pagos:** últimos 12 meses (último DFP + acumulado do ITR mais
  recente − mesmo acumulado do ano anterior). Sem ITR posterior, usa o último ano fechado. O campo
  `base` diz qual foi usado.
- **Lucro:** parcela atribuída aos controladores, quando informada.
- **Patrimônio líquido:** sem a participação de não controladores, do balanço mais recente.
- **P/L, P/VP e DY:** valor de mercado (brapi) dividido por lucro, patrimônio e dividendos + JCP pagos
  (fluxo de caixa de financiamento, sem os pagos a minoritários).
- **LPA, VPA e DPA:** derivados do preço e do valor de mercado, o que funciona também para units e
  empresas com mais de uma classe de ação.
- **Dívida líquida / EBITDA:** empréstimos e financiamentos − caixa e aplicações, dividido por EBIT +
  depreciação e amortização do fluxo de caixa. Não se aplica a bancos e seguradoras (fica vazio).
- **FIIs:** P/VP pelo valor patrimonial da cota informado à CVM. Rendimentos: o percentual do mês
  informado multiplicado pelo valor patrimonial da cota, somado em 12 meses; o DY divide essa soma
  pela cotação. Vacância, número de imóveis e liquidez não constam do informe mensal e ficam vazios.
