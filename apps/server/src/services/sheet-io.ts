// [INPUT]: Univer workbook JSON, CSV text, or xlsx bytes.
// [OUTPUT]: Bounded sheet models and Univer snapshots. xlsx uses ExcelJS; csv uses SheetJS CE.
// [POS]: Server import/export for the T-87 sheet MVP. The browser editor stays on Univer OSS core.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import * as XLSX from 'xlsx'
import ExcelJS from 'exceljs'
import type { SheetCell, SheetModel } from '@shared/types'

export const MAX_SNAPSHOT_BYTES = 1_500_000
export const MAX_XLSX_BYTES = 2_000_000
export const MAX_CSV_BYTES = 1_000_000
export const MAX_SHEETS = 20
export const MAX_ROWS = 5000
export const MAX_COLS = 50

export class SheetIoError extends Error {
  constructor(readonly code: 'INVALID_SNAPSHOT' | 'SHEET_TOO_LARGE' | 'INVALID_IMPORT', message: string) {
    super(message)
  }
}

const isCell = (value: unknown): value is SheetCell => (
  value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
)

export const stableStringify = (value: unknown): string => {
  if (value === undefined || value === null) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
}

const assertModelLimits = (models: SheetModel[]) => {
  if (models.length === 0 || models.length > MAX_SHEETS) {
    throw new SheetIoError('SHEET_TOO_LARGE', `Workbook must contain 1-${MAX_SHEETS} sheets`)
  }
  for (const model of models) {
    if (model.rows.length > MAX_ROWS) throw new SheetIoError('SHEET_TOO_LARGE', `A sheet exceeds ${MAX_ROWS} rows`)
    for (const row of model.rows) {
      if (row.length > MAX_COLS) throw new SheetIoError('SHEET_TOO_LARGE', `A sheet exceeds ${MAX_COLS} columns`)
    }
  }
}

const trimModel = (model: SheetModel): SheetModel => {
  const rows = model.rows.map((row) => {
    const copy = [...row]
    while (copy.length > 0) {
      const last = copy[copy.length - 1]
      if (last !== null && last !== '') break
      copy.pop()
    }
    return copy
  })
  while (rows.length > 0 && rows[rows.length - 1]!.length === 0) rows.pop()
  return { name: model.name, rows }
}

export const parseSheetModels = (raw: unknown): SheetModel[] => {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new SheetIoError('INVALID_IMPORT', 'sheets must be a non-empty array')
  }
  const models = raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new SheetIoError('INVALID_IMPORT', 'each sheet must be an object')
    }
    const record = entry as { name?: unknown; rows?: unknown }
    const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim().slice(0, 100) : `Sheet${index + 1}`
    if (!Array.isArray(record.rows)) throw new SheetIoError('INVALID_IMPORT', 'sheet.rows must be an array')
    const rows = record.rows.map((row) => {
      if (!Array.isArray(row)) throw new SheetIoError('INVALID_IMPORT', 'each row must be an array')
      return row.map((cell) => {
        if (!isCell(cell)) throw new SheetIoError('INVALID_IMPORT', 'cells must be string, number, boolean, or null')
        if (typeof cell === 'string' && cell.length > 8000) throw new SheetIoError('SHEET_TOO_LARGE', 'a cell exceeds 8000 characters')
        return cell
      })
    })
    return trimModel({ name, rows })
  })
  assertModelLimits(models)
  return models
}

export const assertSnapshotObject = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SheetIoError('INVALID_SNAPSHOT', 'snapshot must be a JSON object')
  }
  const snapshot = value as Record<string, unknown>
  if (stableStringify(snapshot).length > MAX_SNAPSHOT_BYTES) {
    throw new SheetIoError('SHEET_TOO_LARGE', 'snapshot exceeds 1.5MB')
  }
  if (snapshot.sheets === undefined) return snapshot
  if (!snapshot.sheets || typeof snapshot.sheets !== 'object' || Array.isArray(snapshot.sheets)) {
    throw new SheetIoError('INVALID_SNAPSHOT', 'sheets must be an object')
  }
  const entries = Object.entries(snapshot.sheets as Record<string, unknown>)
  if (entries.length > MAX_SHEETS) throw new SheetIoError('SHEET_TOO_LARGE', `Workbook exceeds ${MAX_SHEETS} sheets`)
  for (const [, sheet] of entries) {
    if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet)) {
      throw new SheetIoError('INVALID_SNAPSHOT', 'each sheet must be an object')
    }
    const cellData = (sheet as { cellData?: unknown }).cellData
    if (cellData === undefined) continue
    if (!cellData || typeof cellData !== 'object' || Array.isArray(cellData)) {
      throw new SheetIoError('INVALID_SNAPSHOT', 'cellData must be an object')
    }
    const rowKeys = Object.keys(cellData as object)
    if (rowKeys.length > MAX_ROWS) throw new SheetIoError('SHEET_TOO_LARGE', `A sheet exceeds ${MAX_ROWS} rows`)
    for (const rowKey of rowKeys) {
      const rowIndex = Number(rowKey)
      if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= MAX_ROWS) {
        throw new SheetIoError('SHEET_TOO_LARGE', `row ${rowKey} is outside 0-${MAX_ROWS - 1}`)
      }
      const row = (cellData as Record<string, unknown>)[rowKey]
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new SheetIoError('INVALID_SNAPSHOT', 'each cellData row must be an object')
      }
      const colKeys = Object.keys(row as object)
      if (colKeys.length > MAX_COLS) throw new SheetIoError('SHEET_TOO_LARGE', `A sheet exceeds ${MAX_COLS} columns`)
      for (const colKey of colKeys) {
        const colIndex = Number(colKey)
        if (!Number.isInteger(colIndex) || colIndex < 0 || colIndex >= MAX_COLS) {
          throw new SheetIoError('SHEET_TOO_LARGE', `column ${colKey} is outside 0-${MAX_COLS - 1}`)
        }
      }
    }
  }
  return snapshot
}

export const snapshotFromModels = (models: SheetModel[], workbookName: string): Record<string, unknown> => {
  assertModelLimits(models)
  const sheetOrder: string[] = []
  const sheets: Record<string, unknown> = {}
  models.forEach((model, index) => {
    const id = `sheet-${index + 1}`
    sheetOrder.push(id)
    const cellData: Record<string, Record<string, { v?: SheetCell; f?: string }>> = {}
    let maxCol = 0
    model.rows.forEach((row, rowIndex) => {
      row.forEach((cell, colIndex) => {
        if (cell === null || cell === '') return
        maxCol = Math.max(maxCol, colIndex + 1)
        const bucket = cellData[String(rowIndex)] ?? {}
        cellData[String(rowIndex)] = bucket
        if (typeof cell === 'string' && cell.startsWith('=')) bucket[String(colIndex)] = { f: cell.slice(1) }
        else bucket[String(colIndex)] = { v: cell }
      })
    })
    sheets[id] = {
      id,
      name: model.name || `Sheet${index + 1}`,
      cellData,
      rowCount: Math.max(model.rows.length, 100),
      columnCount: Math.max(maxCol, 20),
    }
  })
  const snapshot = {
    id: 'workbook-1',
    name: workbookName,
    appVersion: '1.6.3',
    sheetOrder,
    sheets,
  }
  assertSnapshotObject(snapshot)
  return snapshot
}

export const emptyWorkbook = (name: string): Record<string, unknown> => snapshotFromModels([{ name: 'Sheet1', rows: [] }], name)

const cellToModelValue = (cell: unknown): SheetCell => {
  if (!cell || typeof cell !== 'object') return null
  const record = cell as { v?: unknown; f?: unknown }
  if (isCell(record.v) && record.v !== null && record.v !== '') return record.v
  if (typeof record.f === 'string' && record.f) return `=${record.f}`
  if (isCell(record.v)) return record.v
  return null
}

export const modelsFromSnapshot = (snapshot: Record<string, unknown>): SheetModel[] => {
  const sheets = snapshot.sheets
  if (!sheets || typeof sheets !== 'object' || Array.isArray(sheets)) return [{ name: 'Sheet1', rows: [] }]
  const map = sheets as Record<string, { name?: unknown; cellData?: Record<string, Record<string, unknown>> }>
  const order = Array.isArray(snapshot.sheetOrder)
    ? snapshot.sheetOrder.map((id) => String(id))
    : Object.keys(map)
  const ids = order.filter((id) => map[id])
  for (const id of Object.keys(map)) if (!ids.includes(id)) ids.push(id)
  if (ids.length === 0) return [{ name: 'Sheet1', rows: [] }]
  return ids.map((id, index) => {
    const sheet = map[id]!
    const cellData = sheet.cellData ?? {}
    let maxRow = -1
    let maxCol = -1
    for (const [rowKey, row] of Object.entries(cellData)) {
      const rowIndex = Number(rowKey)
      if (!Number.isInteger(rowIndex)) continue
      for (const colKey of Object.keys(row ?? {})) {
        const colIndex = Number(colKey)
        if (!Number.isInteger(colIndex)) continue
        maxRow = Math.max(maxRow, rowIndex)
        maxCol = Math.max(maxCol, colIndex)
      }
    }
    const rows: SheetCell[][] = []
    for (let rowIndex = 0; rowIndex <= maxRow; rowIndex += 1) {
      const row: SheetCell[] = []
      for (let colIndex = 0; colIndex <= maxCol; colIndex += 1) {
        row.push(cellToModelValue(cellData[String(rowIndex)]?.[String(colIndex)]))
      }
      rows.push(row)
    }
    const name = typeof sheet.name === 'string' && sheet.name.trim() ? sheet.name : `Sheet${index + 1}`
    return trimModel({ name, rows })
  })
}

export const searchTextFromSnapshot = (snapshot: Record<string, unknown>, fallback: string): string => {
  const parts: string[] = []
  for (const model of modelsFromSnapshot(snapshot)) {
    parts.push(model.name)
    for (const row of model.rows) {
      for (const cell of row) {
        if (cell !== null && cell !== '') parts.push(String(cell))
      }
    }
  }
  const text = parts.join(' ').replace(/\s+/g, ' ').trim()
  return (text || fallback).slice(0, 8000)
}

const safeSheetName = (name: string, index: number, used: Set<string>): string => {
  const base = name.replace(/[:\\/?*[\]]/g, ' ').trim().slice(0, 31) || `Sheet${index + 1}`
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) {
    const tail = ` ${suffix}`
    candidate = `${base.slice(0, 31 - tail.length)}${tail}`
    suffix += 1
  }
  used.add(candidate)
  return candidate
}

const excelCellToValue = (value: ExcelJS.CellValue): SheetCell => {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    const record = value as { formula?: string; result?: unknown; text?: string; richText?: Array<{ text?: string }> }
    if (typeof record.formula === 'string' && record.formula) return `=${record.formula}`
    if (Array.isArray(record.richText)) {
      const text = record.richText.map((part) => part.text ?? '').join('')
      return text || null
    }
    if (typeof record.text === 'string') return record.text
    if (typeof record.result === 'string' || typeof record.result === 'number' || typeof record.result === 'boolean') return record.result
    if (record.result instanceof Date) return record.result.toISOString()
  }
  return null
}

export const decodeBase64 = (content: string): Uint8Array => {
  const cleaned = content.replace(/\s/g, '')
  if (!cleaned || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new SheetIoError('INVALID_IMPORT', 'contentBase64 is not valid base64')
  }
  return new Uint8Array(Buffer.from(cleaned, 'base64'))
}

export const importCsvText = (text: string, name = 'Sheet1'): SheetModel[] => {
  if (Buffer.byteLength(text) > MAX_CSV_BYTES) throw new SheetIoError('SHEET_TOO_LARGE', 'csv exceeds 1MB')
  const workbook = XLSX.read(text, { type: 'string' })
  const sheetName = workbook.SheetNames[0]
  if (!sheetName) return parseSheetModels([{ name, rows: [] }])
  const worksheet = workbook.Sheets[sheetName]!
  const rows = XLSX.utils.sheet_to_json<SheetCell[]>(worksheet, { header: 1, defval: null, raw: true })
  return parseSheetModels([{
    name,
    rows: rows.map((row) => row.map((cell) => (isCell(cell) ? cell : cell == null ? null : String(cell)))),
  }])
}

export const exportCsvText = (models: SheetModel[]): string => {
  const first = models[0] ?? { name: 'Sheet1', rows: [] }
  const worksheet = XLSX.utils.aoa_to_sheet(first.rows)
  return XLSX.utils.sheet_to_csv(worksheet)
}

export async function importXlsxBytes(bytes: Uint8Array): Promise<SheetModel[]> {
  if (bytes.byteLength > MAX_XLSX_BYTES) throw new SheetIoError('SHEET_TOO_LARGE', 'xlsx exceeds 2MB')
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer)
  } catch (error) {
    throw new SheetIoError('INVALID_IMPORT', error instanceof Error ? error.message : 'xlsx parse failed')
  }
  const models: SheetModel[] = []
  workbook.eachSheet((worksheet) => {
    const rows: SheetCell[][] = []
    const width = Math.min(worksheet.columnCount || 0, MAX_COLS + 1)
    worksheet.eachRow({ includeEmpty: true }, (row) => {
      const values: SheetCell[] = []
      for (let index = 1; index <= width; index += 1) values.push(excelCellToValue(row.getCell(index).value))
      rows.push(values)
    })
    models.push({ name: worksheet.name, rows })
  })
  if (models.length === 0) throw new SheetIoError('INVALID_IMPORT', 'xlsx workbook has no sheets')
  return parseSheetModels(models)
}

export async function exportXlsxBytes(models: SheetModel[]): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  const used = new Set<string>()
  models.forEach((model, index) => {
    const worksheet = workbook.addWorksheet(safeSheetName(model.name, index, used))
    for (const row of model.rows) {
      worksheet.addRow(row.map((cell) => {
        if (typeof cell === 'string' && cell.startsWith('=')) return { formula: cell.slice(1) }
        return cell ?? null
      }))
    }
  })
  if (workbook.worksheets.length === 0) workbook.addWorksheet('Sheet1')
  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer as ArrayBuffer)
}
