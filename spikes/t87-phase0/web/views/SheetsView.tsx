import React, { useEffect, useRef, useState } from 'react'
import { createUniver, LocaleType, mergeLocales } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreEnUS from '@univerjs/preset-sheets-core/locales/en-US'
import '@univerjs/preset-sheets-core/lib/index.css'
import {
  exportCsvWithSheetJs,
  exportXlsxWithSheetJs,
  importCsvWithSheetJs,
  importXlsxWithSheetJs,
  type SheetCell,
  type SheetModel,
} from '../../shared/sheet-io'

type Props = { fileId: string; token: string; workspaceId: string }

const snapshotToModel = (snapshot: any): SheetModel => {
  const sheets = snapshot?.sheets ?? {}
  const firstId = snapshot?.sheetOrder?.[0] ?? Object.keys(sheets)[0]
  const sheet = sheets[firstId]
  const name = sheet?.name ?? 'Sheet1'
  const cellData: Record<string, Record<string, any>> = sheet?.cellData ?? {}
  let maxRow = -1
  let maxCol = -1
  for (const [rKey, row] of Object.entries(cellData)) {
    const r = Number(rKey)
    for (const cKey of Object.keys(row ?? {})) {
      const c = Number(cKey)
      if (cellData[rKey]?.[cKey] !== undefined && cellData[rKey]?.[cKey] !== null) {
        maxRow = Math.max(maxRow, r)
        maxCol = Math.max(maxCol, c)
      }
    }
  }
  const rows: SheetCell[][] = []
  for (let r = 0; r <= maxRow; r += 1) {
    const row: SheetCell[] = []
    for (let c = 0; c <= maxCol; c += 1) {
      const cell = cellData[String(r)]?.[String(c)]
      if (cell === undefined || cell === null) row.push(null)
      else if (cell.v !== undefined && cell.v !== null) row.push(cell.v as SheetCell)
      else if (cell.f) row.push(`=${cell.f}`)
      else row.push(null)
    }
    rows.push(row)
  }
  return { name, rows }
}

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

const base64ToBytes = (base64: string): Uint8Array => {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function SheetsView({ fileId, token, workspaceId }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const apiRef = useRef<any>(null)
  const [status, setStatus] = useState('loading')
  const [version, setVersion] = useState<number | null>(null)

  useEffect(() => {
    let disposed = false
    let univerInstance: any = null
    const authHeaders = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' })

    const boot = async () => {
      if (!fileId || !token) {
        setStatus('missing fileId or token')
        return
      }
      const query = `workspaceId=${encodeURIComponent(workspaceId)}`
      const res = await fetch(`/api/sheets/${fileId}/snapshot?${query}`, { headers: authHeaders() })
      const json = await res.json()
      if (!res.ok) throw new Error(`${json.code || res.status}: ${json.message || 'load failed'}`)
      const existing = json.snapshot
      if (disposed || !containerRef.current) return

      const { univer, univerAPI } = createUniver({
        locale: LocaleType.EN_US,
        locales: { [LocaleType.EN_US]: mergeLocales(UniverPresetSheetsCoreEnUS) },
        presets: [UniverSheetsCorePreset({ container: containerRef.current, header: true, toolbar: true, footer: false })],
      })
      univerInstance = univer
      const workbook = univerAPI.createWorkbook(existing?.snapshotJson ?? {})
      apiRef.current = { univerAPI, workbook }
      setVersion(existing?.version ?? null)

      const getModel = (): SheetModel => snapshotToModel(workbook.save())
      const replaceSheetWithModel = (model: SheetModel) => {
        const sheet = workbook.getActiveSheet()
        const current = getModel()
        const oldRows = Math.max(current.rows.length, model.rows.length)
        const oldCols = Math.max(current.rows.reduce((m, r) => Math.max(m, r.length), 0), model.rows.reduce((m, r) => Math.max(m, r.length), 0))
        for (let r = 0; r < oldRows; r += 1) {
          for (let c = 0; c < oldCols; c += 1) sheet.getRange(r, c).setValue('')
        }
        for (let r = 0; r < model.rows.length; r += 1) {
          for (let c = 0; c < model.rows[r]!.length; c += 1) {
            const value = model.rows[r]![c]
            if (value !== null) sheet.getRange(r, c).setValue(value)
          }
        }
      }

      const saveSnapshot = async () => {
        const snapshot = workbook.save()
        const put = await fetch(`/api/sheets/${fileId}/snapshot`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify({ scope: { workspaceId: workspaceId || null }, snapshot }),
        })
        const putJson = await put.json()
        if (!put.ok) throw new Error(`${putJson.code || put.status}: ${putJson.message || 'save failed'}`)
        setVersion(putJson.snapshot.version)
        return putJson.snapshot.version
      }

      ;(window as any).__t87Sheets = {
        ready: true,
        fileId,
        getSnapshot: () => workbook.save(),
        getModel,
        getCell: (a1: string) => {
          const value = workbook.getActiveSheet().getRange(a1).getValue()
          return value === undefined ? null : value
        },
        setCell: (a1: string, value: SheetCell) => {
          workbook.getActiveSheet().getRange(a1).setValue(value)
          return true
        },
        saveSnapshot,
        exportXlsxBase64: () => bytesToBase64(exportXlsxWithSheetJs([getModel()])),
        exportCsv: () => exportCsvWithSheetJs(getModel()),
        importXlsxBase64: (base64: string) => {
          const sheets = importXlsxWithSheetJs(base64ToBytes(base64))
          replaceSheetWithModel(sheets[0]!)
          return getModel()
        },
        importCsv: (text: string) => {
          replaceSheetWithModel(importCsvWithSheetJs(text))
          return getModel()
        },
        replaceWithModel: replaceSheetWithModel,
      }
      setStatus('ready')
    }

    boot().catch((error) => {
      setStatus(`error: ${error instanceof Error ? error.message : String(error)}`)
    })
    return () => {
      disposed = true
      delete (window as any).__t87Sheets
      try { univerInstance?.dispose?.() } catch { /* ignore */ }
    }
  }, [fileId, token, workspaceId])

  return (
    <div>
      <div style={{ marginBottom: 8, fontSize: 13, color: '#555' }} data-testid="sheets-status">
        表格：{fileId || '（未指定）'} · 状态：{status} · 快照版本：{version ?? '—'} · workspace：{workspaceId || 'personal'}
      </div>
      <div ref={containerRef} style={{ height: 560, width: '100%', border: '1px solid #d4d4d8', borderRadius: 8, overflow: 'hidden' }} data-testid="sheets-container" />
    </div>
  )
}
