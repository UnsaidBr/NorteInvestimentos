// Leitura dos CSVs da CVM: separados por ";" e, na maioria, codificados em Latin-1.

export type Row = Record<string, string>;

/** Separa uma linha em células, respeitando aspas quando o arquivo as usa. */
function splitLine(line: string): string[] {
  if (!line.includes('"')) return line.split(';');
  const cells: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === ';' && !quoted) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

/** CSV com cabeçalho. `keep` filtra as linhas já montadas, para poupar memória. */
export function parseCsv(text: string, keep?: (row: Row) => boolean): Row[] {
  const lines = text.split(/\r?\n/);
  const header = splitLine((lines.shift() ?? '').replace(/^﻿/, '')).map((h) => h.trim());
  const out: Row[] = [];
  for (const line of lines) {
    if (!line) continue;
    const cells = splitLine(line);
    const row: Row = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = (cells[i] ?? '').trim();
    if (!keep || keep(row)) out.push(row);
  }
  return out;
}

/** Número de um campo da CVM (ponto decimal; vírgula aceita quando é o único separador). */
export function toNumber(value: string | undefined | null): number | null {
  if (value == null) return null;
  const s = value.trim();
  if (!s) return null;
  const normalized = s.includes(',') && !s.includes('.') ? s.replace(',', '.') : s;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

export const digits = (s: string | undefined | null): string => (s ?? '').replace(/\D/g, '');

/** Remove acentos e passa para maiúsculas, para comparar rótulos como "ÚLTIMO". */
export const fold = (s: string | undefined | null): string =>
  (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

/** Decodifica bytes como UTF-8 quando válidos; senão como Latin-1 (padrão da CVM). */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('latin1').decode(bytes);
  }
}
