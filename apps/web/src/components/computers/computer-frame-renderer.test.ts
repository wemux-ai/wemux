import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildAvcCodecString,
  buildAvcDecoderDescription,
  detectH264BitstreamFormat,
  prepareH264Frame,
} from './computer-frame-renderer'

const SPS = new Uint8Array([0x67, 0x42, 0xe0, 0x1e, 0xaa, 0xbb])
const PPS = new Uint8Array([0x68, 0xce, 0x3c, 0x80])
const IDR = new Uint8Array([0x65, 0x88, 0x84, 0x21])

const annexB = (...units: Uint8Array[]) => {
  const total = units.reduce((sum, unit) => sum + 4 + unit.byteLength, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const unit of units) {
    output.set([0, 0, 0, 1], offset)
    offset += 4
    output.set(unit, offset)
    offset += unit.byteLength
  }
  return output
}

test('detects Annex-B and AVCC H.264 bitstream formats', () => {
  assert.equal(detectH264BitstreamFormat(annexB(SPS, PPS, IDR)), 'annexb')
  assert.equal(detectH264BitstreamFormat(new Uint8Array([0, 0, 0, 4, 0x65, 0x88, 0x84, 0x21])), 'avc')
  assert.equal(detectH264BitstreamFormat(new Uint8Array([1, 2, 3])), null)
  assert.equal(detectH264BitstreamFormat(new Uint8Array([0, 0, 0, 9, 0x65])), null)
})

test('derives codec string and AVCDecoderConfigurationRecord from SPS/PPS', () => {
  assert.equal(buildAvcCodecString(SPS), 'avc1.42E01E')
  assert.equal(buildAvcCodecString(new Uint8Array([0x67])), 'avc1.42E01E')

  const description = buildAvcDecoderDescription([SPS], [PPS])
  assert.ok(description)
  assert.equal(description?.[0], 1)
  assert.equal(description?.[1], 0x42)
  assert.equal(description?.[2], 0xe0)
  assert.equal(description?.[3], 0x1e)
  assert.equal(description?.[4], 0xff)
  assert.equal(description?.[5], 0xe1)
  assert.equal(description?.byteLength, 6 + 2 + SPS.byteLength + 1 + 2 + PPS.byteLength)
  assert.equal(buildAvcDecoderDescription([], [PPS]), undefined)
})

test('prepareH264Frame converts Annex-B keyframes into length-prefixed AVCC with description', () => {
  const prepared = prepareH264Frame(annexB(SPS, PPS, IDR))
  assert.ok(prepared)
  assert.equal(prepared?.format, 'annexb')
  assert.equal(prepared?.codec, 'avc1.42E01E')
  assert.ok(prepared?.description)
  const chunk = prepared?.chunkData ?? new Uint8Array()
  const firstLength = ((chunk[0] << 24) | (chunk[1] << 16) | (chunk[2] << 8) | chunk[3]) >>> 0
  assert.equal(firstLength, IDR.byteLength)
  assert.deepEqual(Array.from(chunk.slice(4, 4 + firstLength)), Array.from(IDR))
})

test('prepareH264Frame accepts AVCC chunks and reuses an existing description/codec', () => {
  const avccPayload = new Uint8Array(4 + IDR.byteLength)
  new DataView(avccPayload.buffer).setUint32(0, IDR.byteLength, false)
  avccPayload.set(IDR, 4)
  const existing = { codec: 'avc1.640028', description: new Uint8Array([1, 0x64, 0x00, 0x28]) }

  const prepared = prepareH264Frame(avccPayload, existing)
  assert.ok(prepared)
  assert.equal(prepared?.format, 'avc')
  assert.equal(prepared?.codec, 'avc1.640028')
  assert.deepEqual(prepared?.description, existing.description)
  assert.deepEqual(Array.from(prepared?.chunkData ?? []), Array.from(avccPayload))
  assert.equal(prepareH264Frame(new Uint8Array([0, 0, 0, 16, 0x65])), null)
})
