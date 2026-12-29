// [INPUT]: Desktop media frame headers/payloads (JPEG or H.264 Annex-B/AVCC) and a target canvas element.
// [OUTPUT]: Single-renderer canvas pipeline with JPEG ImageBitmap fallback and WebCodecs VideoDecoder H.264 path plus decode stats.
// [POS]: ComputerConsole media rendering layer; pure H.264 bitstream helpers are exported for focused tests.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { DesktopMediaFrameHeader } from '@shared/types'
import { DESKTOP_H264_PREFERRED_CODEC } from './computer-desktop-protocol'

export interface ComputerFrameRendererStats {
  decodedFrames: number
  droppedFrames: number
  decodeErrors: number
  lastError?: string
}

export interface ComputerFrameRenderer {
  pushFrame: (header: DesktopMediaFrameHeader, payload: Uint8Array) => boolean
  getStats: () => ComputerFrameRendererStats
  dispose: () => void
}

export type H264BitstreamFormat = 'annexb' | 'avc'

export interface PreparedH264Frame {
  format: H264BitstreamFormat
  chunkData: Uint8Array
  codec: string
  description?: Uint8Array
}

const isAnnexBStartCodeAt = (bytes: Uint8Array, offset: number): number => {
  if (offset + 3 <= bytes.length && bytes[offset] === 0 && bytes[offset + 1] === 0 && bytes[offset + 2] === 1) {
    return 3
  }
  if (
    offset + 4 <= bytes.length
    && bytes[offset] === 0
    && bytes[offset + 1] === 0
    && bytes[offset + 2] === 0
    && bytes[offset + 3] === 1
  ) {
    return 4
  }
  return 0
}

export const detectH264BitstreamFormat = (payload: Uint8Array): H264BitstreamFormat | null => {
  if (payload.byteLength < 4) {
    return null
  }
  if (isAnnexBStartCodeAt(payload, 0) > 0) {
    return 'annexb'
  }
  const firstLength = ((payload[0] << 24) | (payload[1] << 16) | (payload[2] << 8) | payload[3]) >>> 0
  if (firstLength > 0 && firstLength + 4 <= payload.byteLength) {
    return 'avc'
  }
  return null
}

const splitAnnexBNalUnits = (payload: Uint8Array): Uint8Array[] => {
  const units: Uint8Array[] = []
  let offset = 0
  let currentStart = -1
  while (offset < payload.byteLength - 2) {
    const startLength = isAnnexBStartCodeAt(payload, offset)
    if (startLength > 0) {
      if (currentStart >= 0) {
        units.push(payload.subarray(currentStart, offset))
      }
      offset += startLength
      currentStart = offset
      continue
    }
    offset += 1
  }
  if (currentStart >= 0 && currentStart < payload.byteLength) {
    units.push(payload.subarray(currentStart))
  }
  return units.filter((unit) => unit.byteLength > 0)
}

const splitAvcNalUnits = (payload: Uint8Array): Uint8Array[] | null => {
  const units: Uint8Array[] = []
  let offset = 0
  while (offset + 4 <= payload.byteLength) {
    const length = ((payload[offset] * 0x1000000)
      + ((payload[offset + 1] << 16) | (payload[offset + 2] << 8) | payload[offset + 3])) >>> 0
    offset += 4
    if (length <= 0 || offset + length > payload.byteLength) {
      return null
    }
    units.push(payload.subarray(offset, offset + length))
    offset += length
  }
  return offset === payload.byteLength && units.length > 0 ? units : null
}

const nalUnitType = (nal: Uint8Array): number => nal[0] & 0x1f

const concatLengthPrefixed = (units: Uint8Array[]): Uint8Array => {
  const totalLength = units.reduce((sum, unit) => sum + 4 + unit.byteLength, 0)
  const output = new Uint8Array(totalLength)
  let offset = 0
  for (const unit of units) {
    const length = unit.byteLength
    output[offset] = (length >>> 24) & 0xff
    output[offset + 1] = (length >>> 16) & 0xff
    output[offset + 2] = (length >>> 8) & 0xff
    output[offset + 3] = length & 0xff
    offset += 4
    output.set(unit, offset)
    offset += length
  }
  return output
}

export const buildAvcCodecString = (sps?: Uint8Array): string => {
  if (!sps || sps.byteLength < 4) {
    return DESKTOP_H264_PREFERRED_CODEC
  }
  const profile = sps[1].toString(16).padStart(2, '0').toUpperCase()
  const compatibility = sps[2].toString(16).padStart(2, '0').toUpperCase()
  const level = sps[3].toString(16).padStart(2, '0').toUpperCase()
  return `avc1.${profile}${compatibility}${level}`
}

export const buildAvcDecoderDescription = (spsList: Uint8Array[], ppsList: Uint8Array[]): Uint8Array | undefined => {
  if (spsList.length === 0 || ppsList.length === 0) {
    return undefined
  }
  const firstSps = spsList[0]
  if (firstSps.byteLength < 4) {
    return undefined
  }
  const totalLength = 7
    + spsList.reduce((sum, sps) => sum + 2 + sps.byteLength, 0)
    + ppsList.reduce((sum, pps) => sum + 2 + pps.byteLength, 0)
  const output = new Uint8Array(totalLength)
  output[0] = 1
  output[1] = firstSps[1]
  output[2] = firstSps[2]
  output[3] = firstSps[3]
  output[4] = 0xff
  output[5] = 0xe0 | (spsList.length & 0x1f)
  let offset = 6
  for (const sps of spsList) {
    output[offset] = (sps.byteLength >>> 8) & 0xff
    output[offset + 1] = sps.byteLength & 0xff
    offset += 2
    output.set(sps, offset)
    offset += sps.byteLength
  }
  output[offset] = ppsList.length & 0xff
  offset += 1
  for (const pps of ppsList) {
    output[offset] = (pps.byteLength >>> 8) & 0xff
    output[offset + 1] = pps.byteLength & 0xff
    offset += 2
    output.set(pps, offset)
    offset += pps.byteLength
  }
  return output
}

export const prepareH264Frame = (
  payload: Uint8Array,
  existing?: { codec?: string; description?: Uint8Array },
): PreparedH264Frame | null => {
  const format = detectH264BitstreamFormat(payload)
  if (!format) {
    return null
  }
  const units = format === 'annexb' ? splitAnnexBNalUnits(payload) : splitAvcNalUnits(payload)
  if (!units || units.length === 0) {
    return null
  }
  const spsList: Uint8Array[] = []
  const ppsList: Uint8Array[] = []
  const mediaUnits: Uint8Array[] = []
  for (const unit of units) {
    const type = nalUnitType(unit)
    if (type === 7) {
      spsList.push(unit)
      continue
    }
    if (type === 8) {
      ppsList.push(unit)
      continue
    }
    mediaUnits.push(unit)
  }
  const chunkData = concatLengthPrefixed(mediaUnits.length > 0 ? mediaUnits : units)
  const freshDescription = buildAvcDecoderDescription(spsList, ppsList)
  const description = freshDescription ?? existing?.description
  const codec = spsList.length > 0
    ? buildAvcCodecString(spsList[0])
    : (existing?.codec ?? DESKTOP_H264_PREFERRED_CODEC)
  return {
    format,
    chunkData,
    codec,
    description,
  }
}

const getJpegFrameSource = async (blob: Blob): Promise<CanvasImageSource & { close?: () => void }> => {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob)
  }
  return await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('JPEG frame decode failed'))
    }
    image.src = url
  })
}

export const createComputerFrameRenderer = (canvas: HTMLCanvasElement): ComputerFrameRenderer => {
  const context = canvas.getContext('2d', { alpha: false })
  let disposed = false
  let canvasWidth = canvas.width
  let canvasHeight = canvas.height
  let decoder: VideoDecoder | null = null
  let decoderCodec = ''
  let decoderDescription: Uint8Array | undefined
  let h264Unsupported = false
  let waitingForKeyframe = true
  let jpegBusy = false
  let pendingJpeg: { header: DesktopMediaFrameHeader; payload: Uint8Array } | null = null
  const stats: ComputerFrameRendererStats = {
    decodedFrames: 0,
    droppedFrames: 0,
    decodeErrors: 0,
  }

  const resizeCanvas = (header: DesktopMediaFrameHeader) => {
    if (canvasWidth !== header.width || canvasHeight !== header.height) {
      canvasWidth = header.width
      canvasHeight = header.height
      canvas.width = header.width
      canvas.height = header.height
    }
  }

  const drawImageSource = (source: CanvasImageSource & { close?: () => void }) => {
    if (!context || disposed) {
      source.close?.()
      return
    }
    try {
      context.drawImage(source, 0, 0, canvasWidth, canvasHeight)
      stats.decodedFrames += 1
    } catch (error) {
      stats.decodeErrors += 1
      stats.lastError = error instanceof Error ? error.message : String(error)
    } finally {
      source.close?.()
    }
  }

  const describeDecoderError = (error: Error) => {
    stats.decodeErrors += 1
    stats.lastError = error.message || 'H.264 decoder error'
    waitingForKeyframe = true
    if (decoder) {
      try {
        decoder.close()
      } catch {
        // Decoder already closed.
      }
      decoder = null
    }
  }

  const decodeH264Chunk = (header: DesktopMediaFrameHeader, payload: Uint8Array): boolean => {
    if (h264Unsupported) {
      stats.droppedFrames += 1
      return false
    }
    if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') {
      h264Unsupported = true
      stats.decodeErrors += 1
      stats.lastError = 'WebCodecs H.264 decoder unavailable'
      return false
    }
    if (!decoder) {
      if (!header.keyframe) {
        stats.droppedFrames += 1
        return false
      }
      const prepared = prepareH264Frame(payload, { codec: decoderCodec || undefined, description: decoderDescription })
      if (!prepared) {
        stats.droppedFrames += 1
        return false
      }
      decoderDescription = prepared.description
      decoderCodec = prepared.codec
      try {
        const createDecoder = () => new VideoDecoder({
          output: (frame) => {
            if (disposed) {
              frame.close()
              return
            }
            try {
              const width = frame.displayWidth || frame.codedWidth
              const height = frame.displayHeight || frame.codedHeight
              if (width > 0 && height > 0 && (canvasWidth !== width || canvasHeight !== height)) {
                canvasWidth = width
                canvasHeight = height
                canvas.width = width
                canvas.height = height
              }
              context?.drawImage(frame, 0, 0, canvasWidth, canvasHeight)
              stats.decodedFrames += 1
            } catch (error) {
              stats.decodeErrors += 1
              stats.lastError = error instanceof Error ? error.message : String(error)
            } finally {
              frame.close()
            }
          },
          error: describeDecoderError,
        })
        decoder = createDecoder()
        try {
          decoder.configure({
            codec: prepared.codec,
            optimizeForLatency: true,
            ...(prepared.description ? { description: prepared.description } : {}),
          })
        } catch {
          decoder.close()
          decoderDescription = undefined
          decoder = createDecoder()
          try {
            decoder.configure({ codec: DESKTOP_H264_PREFERRED_CODEC, optimizeForLatency: true })
          } catch (fallbackError) {
            h264Unsupported = true
            describeDecoderError(fallbackError instanceof Error ? fallbackError : new Error(String(fallbackError)))
            return false
          }
        }
      } catch (error) {
        h264Unsupported = true
        describeDecoderError(error instanceof Error ? error : new Error(String(error)))
        return false
      }
    } else if (decoder.state !== 'configured') {
      waitingForKeyframe = true
      return false
    }

    if (waitingForKeyframe && !header.keyframe) {
      stats.droppedFrames += 1
      return false
    }
    const prepared = prepareH264Frame(payload, { codec: decoderCodec, description: decoderDescription })
    if (!prepared) {
      stats.droppedFrames += 1
      return false
    }
    if (!waitingForKeyframe && decoder.decodeQueueSize > 16 && !header.keyframe) {
      stats.droppedFrames += 1
      return false
    }
    if (waitingForKeyframe && header.keyframe) {
      waitingForKeyframe = false
    }
    try {
      const chunk = new EncodedVideoChunk({
        type: header.keyframe ? 'key' : 'delta',
        timestamp: Math.max(0, Math.round(header.tsMs * 1_000)),
        data: prepared.chunkData,
      })
      decoder.decode(chunk)
      return true
    } catch (error) {
      stats.decodeErrors += 1
      stats.lastError = error instanceof Error ? error.message : String(error)
      waitingForKeyframe = true
      return false
    }
  }

  const decodeJpeg = (header: DesktopMediaFrameHeader, payload: Uint8Array, generation: number) => {
    jpegBusy = true
    let blob: Blob
    try {
      blob = new Blob([payload as unknown as BlobPart], { type: 'image/jpeg' })
    } catch (error) {
      jpegBusy = false
      stats.decodeErrors += 1
      stats.lastError = error instanceof Error ? error.message : String(error)
      return
    }
    void getJpegFrameSource(blob)
      .then((source) => {
        if (disposed || generation !== jpegGeneration) {
          source.close?.()
          return
        }
        resizeCanvas(header)
        drawImageSource(source)
      })
      .catch((error) => {
        stats.decodeErrors += 1
        stats.lastError = error instanceof Error ? error.message : String(error)
      })
      .finally(() => {
        jpegBusy = false
        if (disposed || generation !== jpegGeneration) {
          pendingJpeg = null
          return
        }
        const next = pendingJpeg
        pendingJpeg = null
        if (next) {
          decodeJpeg(next.header, next.payload, jpegGeneration)
        }
      })
  }

  let jpegGeneration = 0

  const renderer: ComputerFrameRenderer = {
    pushFrame(header, payload) {
      if (disposed || !context) {
        return false
      }
      if (header.codec === 'jpeg') {
        if (jpegBusy) {
          if (pendingJpeg) {
            stats.droppedFrames += 1
          }
          pendingJpeg = { header, payload: payload.slice() }
          return false
        }
        decodeJpeg(header, payload, jpegGeneration)
        return true
      }
      return decodeH264Chunk(header, payload)
    },
    getStats() {
      return { ...stats }
    },
    dispose() {
      disposed = true
      jpegGeneration += 1
      pendingJpeg = null
      if (decoder) {
        try {
          decoder.close()
        } catch {
          // Decoder already closed.
        }
        decoder = null
      }
    },
  }

  return renderer
}
