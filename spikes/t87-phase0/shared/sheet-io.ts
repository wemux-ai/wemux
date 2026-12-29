// Sheet import/export adapters for T-87 phase 0 verification.
// Primary: SheetJS CE (xlsx 0.18.5, Apache-2.0) for xlsx/csv in browser + Node.
// Secondary: ExcelJS (MIT) xlsx export/import verified in Node.
import * as XLSX from 'xlsx'
import ExcelJS from 'exceljs'

export type SheetCell = string | number | boolean | null

export interface SheetModel {
  name: string
  rows: SheetCell[][]
}

export function exportXlsxWithSheetJs(sheets: SheetModel[]): Uint8Array {
  const workbook = XLSX.utils.book_new()
  for (const sheet of sheets) {
    const worksheet = XLSX.utils.aoa_to_sheet(sheet.rows)
    XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name)
  }
  const out = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return new Uint8Array(out)
}

export function importXlsxWithSheetJs(bytes: Uint8Array): SheetModel[] {
  const workbook = XLSX.read(bytes, { type: 'array' })
  return workbook.SheetNames.map((name) => {
    const worksheet = workbook.Sheets[name]!
    const rows = XLSX.utils.sheet_to_json<SheetCell[]>(worksheet, { header: 1, defval: null, raw: true })
    return { name, rows: rows.map((row) => row.map((cell) => (cell === undefined ? null : cell))) }
  })
}

export function exportCsvWithSheetJs(sheet: SheetModel): string {
  const worksheet = XLSX.utils.aoa_to_sheet(sheet.rows)
  return XLSX.utils.sheet_to_csv(worksheet)
}

export function importCsvWithSheetJs(text: string, name = 'Sheet1'): SheetModel {
  const workbook = XLSX.read(text, { type: 'string' })
  const worksheet = workbook.Sheets[workbook.SheetNames[0]!]!
  const rows = XLSX.utils.sheet_to_json<SheetCell[]>(worksheet, { header: 1, defval: null, raw: true })
  return { name, rows: rows.map((row) => row.map((cell) => (cell === undefined ? null : cell))) }
}

export async function exportXlsxWithExcelJs(sheets: SheetModel[]): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name)
    for (const row of sheet.rows) worksheet.addRow(row.map((cell) => cell ?? null))
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer as ArrayBuffer)
}

export async function importXlsxWithExcelJs(bytes: Uint8Array): Promise<SheetModel[]> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(Buffer.from(bytes) as any)
  const result: SheetModel[] = []
  workbook.eachSheet((worksheet) => {
    const rows: SheetCell[][] = []
    worksheet.eachRow({ includeEmpty: true }, (row) => {
      const values: SheetCell[] = []
      const count = worksheet.columnCount
      for (let i = 1; i <= count; i += 1) {
        const value = row.getCell(i).value
        values.push(value === null || value === undefined ? null : (typeof value === 'object' ? JSON.stringify(value) : value as SheetCell))
      }
      rows.push(values)
    })
    result.push({ name: worksheet.name, rows })
  })
  return result
}
