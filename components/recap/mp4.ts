/**
 * A tiny MP4 writer for one H.264 video track (no audio), enough to package
 * what the browser's WebCodecs VideoEncoder produces into a file every phone,
 * WhatsApp and Instagram will play. "Fast start" layout (moov before mdat) so
 * it begins playing before it has fully downloaded.
 *
 * Input: encoded chunks in decode order with presentation timestamps that
 * only go up (no B-frames — the caller checks this and falls back otherwise),
 * plus the encoder's avcC record (decoderConfig.description).
 */

export type Mp4Sample = { data: Uint8Array; timestampUs: number; durationUs: number; key: boolean }

const TIMESCALE = 30_000 // track ticks per second (1000 per frame at 30 fps)
const MOVIE_TIMESCALE = 1000

const enc = new TextEncoder()

function u32(n: number) {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n >>> 0)
  return b
}
function u16(n: number) {
  const b = new Uint8Array(2)
  new DataView(b.buffer).setUint16(0, n & 0xffff)
  return b
}
const u8 = (n: number) => Uint8Array.of(n & 0xff)
const zeros = (n: number) => new Uint8Array(n)
const str = (s: string) => enc.encode(s)

function concat(parts: Uint8Array[]) {
  const len = parts.reduce((a, p) => a + p.length, 0)
  const out = new Uint8Array(len)
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

function box(type: string, ...parts: Uint8Array[]) {
  const body = concat(parts)
  return concat([u32(body.length + 8), str(type), body])
}
function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]) {
  return box(type, u8(version), u8(flags >> 16), u8(flags >> 8), u8(flags), ...parts)
}

// Identity transform matrix.
const MATRIX = concat([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)])

function buildMoov(samples: Mp4Sample[], avcC: Uint8Array, width: number, height: number, chunkOffset: number) {
  const ticks = samples.map((s) => Math.max(1, Math.round((s.durationUs / 1e6) * TIMESCALE)))
  const trackDuration = ticks.reduce((a, b) => a + b, 0)
  const movieDuration = Math.round((trackDuration / TIMESCALE) * MOVIE_TIMESCALE)

  const mvhd = fullBox('mvhd', 0, 0,
    u32(0), u32(0), u32(MOVIE_TIMESCALE), u32(movieDuration),
    u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(2))

  const tkhd = fullBox('tkhd', 0, 3,
    u32(0), u32(0), u32(1), u32(0), u32(movieDuration), zeros(8),
    u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width << 16), u32(height << 16))

  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(TIMESCALE), u32(trackDuration), u16(0x55c4) /* 'und' */, u16(0))
  const hdlr = fullBox('hdlr', 0, 0, u32(0), str('vide'), zeros(12), str('Mesh Media recap\0'))

  const vmhd = fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0))
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)))

  const compressor = zeros(32)
  const avc1 = box('avc1',
    zeros(6), u16(1), // reserved + data_reference_index
    u16(0), u16(0), zeros(12),
    u16(width), u16(height),
    u32(0x00480000), u32(0x00480000), u32(0), u16(1),
    compressor, u16(0x0018), u16(0xffff),
    box('avcC', avcC),
    box('pasp', u32(1), u32(1)))
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1)

  // Run-length encode the per-frame durations.
  const runs: [number, number][] = []
  for (const t of ticks) {
    const last = runs[runs.length - 1]
    if (last && last[1] === t) last[0]++
    else runs.push([1, t])
  }
  const stts = fullBox('stts', 0, 0, u32(runs.length), ...runs.flatMap(([c, d]) => [u32(c), u32(d)]))

  const keys = samples.map((s, i) => (s.key ? i + 1 : 0)).filter(Boolean)
  const stss = fullBox('stss', 0, 0, u32(keys.length), ...keys.map(u32))
  const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(samples.length), u32(1)) // everything in one chunk
  const stsz = fullBox('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length)))
  const stco = fullBox('stco', 0, 0, u32(1), u32(chunkOffset))

  const stbl = box('stbl', stsd, stts, stss, stsc, stsz, stco)
  const minf = box('minf', vmhd, dinf, stbl)
  const mdia = box('mdia', mdhd, hdlr, minf)
  const trak = box('trak', tkhd, mdia)
  return box('moov', mvhd, trak)
}

/** Package encoded H.264 samples into an MP4 Blob. */
export function muxMp4(samples: Mp4Sample[], avcC: Uint8Array, width: number, height: number): Blob {
  if (!samples.length) throw new Error('No video frames')
  const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('avc1'), str('mp41'))
  // The moov size doesn't depend on the offset value, so measure it once, then build for real.
  const moovSize = buildMoov(samples, avcC, width, height, 0).length
  const dataBytes = samples.reduce((a, s) => a + s.data.length, 0)
  const mdatHeader = concat([u32(dataBytes + 8), str('mdat')])
  const offset = ftyp.length + moovSize + mdatHeader.length
  const moov = buildMoov(samples, avcC, width, height, offset)
  return new Blob([ftyp, moov, mdatHeader, ...samples.map((s) => s.data)] as BlobPart[], { type: 'video/mp4' })
}
