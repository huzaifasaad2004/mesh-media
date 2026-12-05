import { muxMp4, type Mp4Sample } from './mp4'

/**
 * Turns a frame-drawing function into a video file, entirely in the browser
 * (free — no render service).
 *
 * 1. WebCodecs (Chrome, Edge, Safari 16.4+, recent Firefox): encodes H.264
 *    faster than real time and we package it as MP4 ourselves.
 * 2. Fallback — MediaRecorder: records the canvas in real time (MP4 where the
 *    browser can, otherwise WebM). The tab must stay open and visible.
 */

export type RenderOutput = { blob: Blob; mime: 'video/mp4' | 'video/webm'; engine: 'webcodecs' | 'mediarecorder' }
type Opts = {
  canvas: HTMLCanvasElement
  draw: (t: number) => void
  duration: number
  fps: number
  onProgress: (fraction: number) => void
  signal?: AbortSignal
}

const CODECS = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.64002a', 'avc1.640032', 'avc1.42e032']

/** Yield to the browser without timer throttling (MessageChannel isn't clamped like setTimeout). */
const tick = () => new Promise<void>((res) => {
  const ch = new MessageChannel()
  ch.port1.onmessage = () => res()
  ch.port2.postMessage(0)
})

const aborted = () => new DOMException('Cancelled', 'AbortError')

async function pickEncoderConfig(w: number, h: number, fps: number): Promise<VideoEncoderConfig | null> {
  if (typeof window === 'undefined' || !('VideoEncoder' in window) || !('VideoFrame' in window)) return null
  for (const codec of CODECS) {
    const config: VideoEncoderConfig = { codec, width: w, height: h, bitrate: 5_000_000, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality' }
    try {
      const support = await VideoEncoder.isConfigSupported(config)
      if (support.supported) return support.config ?? config
    } catch { /* try the next one */ }
  }
  return null
}

const toBytes = (d: AllowSharedBufferSource) =>
  d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array((d as ArrayBufferView).buffer.slice((d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteOffset + (d as ArrayBufferView).byteLength) as ArrayBuffer)

async function renderWebCodecs(o: Opts): Promise<RenderOutput | null> {
  const { canvas, fps } = o
  const config = await pickEncoderConfig(canvas.width, canvas.height, fps)
  if (!config) return null

  const frameUs = 1e6 / fps
  const samples: Mp4Sample[] = []
  let avcC: Uint8Array | null = null
  let failure: unknown = null
  let lastTs = -Infinity
  let ordered = true

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const desc = meta?.decoderConfig?.description
      if (desc && !avcC) avcC = toBytes(desc)
      if (chunk.timestamp <= lastTs) ordered = false // B-frames: our muxer can't place them
      lastTs = chunk.timestamp
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      samples.push({ data, timestampUs: chunk.timestamp, durationUs: chunk.duration ?? frameUs, key: chunk.type === 'key' })
    },
    error: (e) => { failure = e },
  })
  try {
    encoder.configure(config)
    const total = Math.round(o.duration * fps)
    for (let i = 0; i < total; i++) {
      if (o.signal?.aborted) throw aborted()
      if (failure) throw failure
      o.draw(i / fps)
      const frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) })
      encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 })
      frame.close()
      while (encoder.encodeQueueSize > 6) { await tick(); if (failure) throw failure }
      if (i % 3 === 0) { o.onProgress(i / total); await tick() }
    }
    await encoder.flush()
    if (failure) throw failure
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
  if (!ordered || !avcC || !samples.length) return null

  // Frame durations from the real timestamps; the last frame gets one frame's time.
  for (let i = 0; i < samples.length; i++) {
    const next = samples[i + 1]
    samples[i].durationUs = next ? Math.max(1, next.timestampUs - samples[i].timestampUs) : frameUs
  }
  o.onProgress(1)
  return { blob: muxMp4(samples, avcC, canvas.width, canvas.height), mime: 'video/mp4', engine: 'webcodecs' }
}

function recorderMime() {
  if (typeof MediaRecorder === 'undefined') return null
  return ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find((m) => { try { return MediaRecorder.isTypeSupported(m) } catch { return false } }) ?? null
}

async function renderRecorder(o: Opts): Promise<RenderOutput> {
  const mime = recorderMime()
  if (!mime || typeof o.canvas.captureStream !== 'function') throw new Error('This browser can’t make videos. Please use Chrome, Edge or Safari on a computer.')
  const stream = o.canvas.captureStream(o.fps)
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_000_000 })
  const parts: Blob[] = []
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data) }
  const stopped = new Promise<void>((res) => { rec.onstop = () => res() })

  o.draw(0)
  rec.start(1000)
  const start = performance.now()
  await new Promise<void>((resolve, reject) => {
    const step = () => {
      if (o.signal?.aborted) { rec.stop(); reject(aborted()); return }
      const t = (performance.now() - start) / 1000
      o.draw(Math.min(t, o.duration))
      o.onProgress(Math.min(1, t / o.duration))
      if (t >= o.duration + 0.15) { resolve(); return }
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
  rec.stop()
  await stopped
  stream.getTracks().forEach((tr) => tr.stop())
  const type = (rec.mimeType || mime).startsWith('video/mp4') ? 'video/mp4' : 'video/webm'
  return { blob: new Blob(parts, { type }), mime: type, engine: 'mediarecorder' }
}

/** Which engine this browser will use — so the UI can warn about real-time recording. */
export async function renderEngine(w: number, h: number, fps: number): Promise<'webcodecs' | 'mediarecorder' | null> {
  if (await pickEncoderConfig(w, h, fps)) return 'webcodecs'
  return recorderMime() ? 'mediarecorder' : null
}

export async function renderVideo(o: Opts): Promise<RenderOutput> {
  try {
    const fast = await renderWebCodecs(o)
    if (fast) return fast
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    // Encoder hiccup — fall through to the real-time recorder.
  }
  o.onProgress(0)
  return renderRecorder(o)
}
