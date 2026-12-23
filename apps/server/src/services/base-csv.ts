// [INPUT]: CSV text for a lightweight base, or headers plus string rows.
// [OUTPUT]: Parsed header/rows, or a CSV string. Field coercion stays in base-service.ts.
// [POS]: SheetJS CSV boundary for the T-87 base MVP. Append-only import uses this parser.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as XLSX from 'xlsx'

export const MAX_BASE_CSV_BYTES = 1_000_000
export const MAX_BASE_IMPORT_ROWS = 2000

export class BaseCsvError extends Error {
  constructor(
    readonly code: 'INVALID_IMPORT' | 'BASE_TOO_LARGE',
    message: string,
  ) {
    super(message)
    this.name = 'BaseCsvError'
  }
}

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

export const parseBaseCsv = (text: string): { headers: string[]; rows: string[][] } => {
  const source = text.replace(/^\uFEFF/, '')
  if (Buffer.byteLength(source, 'utf8') > MAX_BASE_CSV_BYTES) {
    throw new BaseCsvError('BASE_TOO_LARGE', 'CSV exceeds 1MB')
  }
  const workbook = XLSX.read(source, { type: 'string', raw: false })
  const sheetName = workbook.SheetNames[0]
  if (!sheetName) throw new BaseCsvError('INVALID_IMPORT', 'CSV is empty')
  const matrix = XLSX.utils.sheet_to_json<(string | number | boolean | null)[]>(workbook.Sheets[sheetName]!, {
    header: 1,
    defval: '',
    raw: false,
  })
  if (matrix.length === 0) throw new BaseCsvError('INVALID_IMPORT', 'CSV is empty')
  const headers = (matrix[0] ?? []).map((cell) => cellText(cell))
  while (headers.length > 0 && headers[headers.length - 1] === '') headers.pop()
  if (headers.length === 0) throw new BaseCsvError('INVALID_IMPORT', 'CSV header row is empty')
  if (headers.some((key) => !key)) throw new BaseCsvError('INVALID_IMPORT', 'CSV header contains an empty column')
  const seen = new Set<string>()
  for (const key of headers) {
    if (seen.has(key)) throw new BaseCsvError('INVALID_IMPORT', `Duplicate column: ${key}`)
    seen.add(key)
  }
  const rows: string[][] = []
  for (const raw of matrix.slice(1)) {
    const cells = headers.map((_, index) => cellText(raw?.[index]))
    if (cells.every((cell) => cell === '')) continue
    rows.push(cells)
    if (rows.length > MAX_BASE_IMPORT_ROWS) {
      throw new BaseCsvError('BASE_TOO_LARGE', `CSV exceeds ${MAX_BASE_IMPORT_ROWS} rows`)
    }
  }
  return { headers, rows }
}

export const buildBaseCsv = (headers: string[], rows: string[][]): string => {
  const worksheet = XLSX.utils.aoa_to_sheet([headers, ...rows])
  return XLSX.utils.sheet_to_csv(worksheet)
}
