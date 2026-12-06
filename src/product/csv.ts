import { BadRequestException } from '@nestjs/common';

export function detectDelimiter(text: string): string {
 const firstLines = text.slice(0, 4000).split(/\r\n|\n|\r/).filter(l => l.trim().length > 0).slice(0, 5);
 if (!firstLines.length) return ',';
 let commas = 0, semicolons = 0, tabs = 0;
 for (const line of firstLines) {
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
   const c = line[i];
   if (c === '"') inQuote = !inQuote;
   else if (!inQuote) {
    if (c === ',') commas++;
    else if (c === ';') semicolons++;
    else if (c === '\t') tabs++;
   }
  }
 }
 if (semicolons > commas && semicolons > tabs) return ';';
 if (tabs > commas && tabs > semicolons) return '\t';
 return ',';
}

export function readCsv(text: string, requireEmail = false): Record<string, string>[] {
 if (text.length > 1500000) throw new BadRequestException('CSV must be smaller than 1.5 MB');
 const delimiter = detectDelimiter(text);
 const rows: string[][] = [];
 let row: string[] = [], cell = '', quoted = false;
 text = text.replace(/^\uFEFF/, '');
 for (let i = 0; i < text.length; i++) {
  const ch = text[i];
  if (ch === '"') {
   if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
   else if (quoted || !cell) quoted = !quoted;
   else throw new BadRequestException('Invalid CSV quoting');
  } else if (ch === delimiter && !quoted) {
   row.push(cell); cell = '';
  } else if ((ch === '\n' || ch === '\r') && !quoted) {
   if (ch === '\r' && text[i + 1] === '\n') i++;
   row.push(cell);
   if (row.some(v => v.trim())) rows.push(row);
   row = []; cell = '';
  } else {
   cell += ch;
  }
 }
 if (quoted) throw new BadRequestException('Unclosed CSV quote');
 row.push(cell);
 if (row.some(v => v.trim())) rows.push(row);
 if (rows.length > 5001) throw new BadRequestException('Import at most 5,000 contacts at a time');

 const rawHeaders = (rows.shift() ?? []).map(h => h.trim());
 const headerCounts = new Map<string, number>();
 const headers = rawHeaders.map((h, idx) => {
  const base = h.toLowerCase().trim() || `column_${idx + 1}`;
  const count = headerCounts.get(base) ?? 0;
  headerCounts.set(base, count + 1);
  return count > 0 ? `${base}_${count + 1}` : base;
 });

 if (requireEmail && !headers.some(h => h.includes('email') || h === 'mail')) {
  throw new BadRequestException('CSV needs an email column');
 }

 return rows.map((r, i) => {
  // Pad shorter rows or truncate longer rows to match header count gracefully
  const padded = headers.map((_, colIdx) => (r[colIdx] ?? '').trim());
  return Object.fromEntries(headers.map((h, j) => [h, padded[j]]));
 });
}

export function csvCell(value: unknown) {
 let s = String(value ?? '');
 if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
 return '"' + s.replace(/"/g, '""') + '"';
}
