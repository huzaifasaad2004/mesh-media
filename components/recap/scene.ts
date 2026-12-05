import type { RecapData, RecapMedia } from '@/lib/recapReels'

/**
 * The recap reel's look: a 30-second, 1080×1920 composition drawn on a
 * canvas, frame by frame. Pure drawing — `drawRecap(ctx, t, assets)` paints
 * the frame for time `t` (seconds), so the same code drives the live preview
 * and the export.
 *
 *  0.0 –  3.4  Intro: client name in moving type, "Monthly recap", month
 *  3.0 –  6.8  Delivery: count-up of work delivered vs the package
 *  6.4 – 21.4  Montage: the month's best approved posts (Ken Burns, crossfades)
 * 21.0 – 26.4  Results: reach / leads / impressions — or approvals if no ads
 * 26.0 – 30.0  Thank-you end card with the Mesh Media mark
 */

export const W = 1080
export const H = 1920
export const FPS = 30
export const DURATION = 30

const C = {
  cream: '#F3EEE6', paper: '#EBE3D6', ink: '#1C1512', muted: '#6F625A',
  maroon: '#6E1318', maroonDeep: '#3B1C14', maroonDark: '#5A0F15',
  espresso: '#0E0B09', brass: '#C79A5B', gold: '#E7C48D',
}

export type LoadedMedia = { src: CanvasImageSource; w: number; h: number; m: RecapMedia }
export type RecapAssets = {
  data: RecapData
  media: LoadedMedia[]
  mark: CanvasImageSource | null
  display: string
  body: string
  grain: CanvasPattern | null
}

/* ───────────── helpers ───────────── */

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const easeOut = (x: number) => 1 - Math.pow(1 - clamp(x), 3)
const easeInOut = (x: number) => { const t = clamp(x); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2 }
const prog = (t: number, start: number, dur: number) => clamp((t - start) / dur)

const compact = (n: number) => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}K`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(Math.round(n))
}

function font(ctx: CanvasRenderingContext2D, weight: number, size: number, family: string) {
  ctx.font = `${weight} ${Math.round(size)}px ${family}`
}

/** Largest size (≤ max) at which `text` fits `width`. */
function fitSize(ctx: CanvasRenderingContext2D, text: string, width: number, max: number, min: number, weight: number, family: string) {
  let size = max
  for (; size > min; size -= 4) {
    font(ctx, weight, size, family)
    if (ctx.measureText(text).width <= width) break
  }
  return size
}

/** Break text into at most `maxLines` lines that fit `width` at the current font. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, maxLines: number) {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    const next = line ? `${line} ${w}` : w
    if (ctx.measureText(next).width <= width || !line) line = next
    else { lines.push(line); line = w }
  }
  if (line) lines.push(line)
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    let last = kept[maxLines - 1]
    while (last.length > 1 && ctx.measureText(`${last}…`).width > width) last = last.slice(0, -1)
    kept[maxLines - 1] = `${last.trimEnd()}…`
    return kept
  }
  return lines
}

/** A display headline: one line when it fits at a good size, otherwise the
 *  biggest size at which it breaks cleanly into two lines (no ellipsis). */
function headline(ctx: CanvasRenderingContext2D, text: string, width: number, max: number, min: number, family: string) {
  const one = fitSize(ctx, text, width, max, min, 600, family)
  if (one >= 120 || !text.includes(' ')) return { size: one, lines: [text] }
  for (let size = Math.min(max, 170); size >= min; size -= 4) {
    font(ctx, 600, size, family)
    const lines = wrap(ctx, text, width, 99)
    if (lines.length <= 2 && lines.every((l) => ctx.measureText(l).width <= width)) return { size, lines }
  }
  font(ctx, 600, min, family)
  return { size: min, lines: wrap(ctx, text, width, 2) }
}

/** Text with wide letter-spacing (canvas letterSpacing isn't everywhere yet). */
function tracked(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, spacing: number, align: 'left' | 'center' | 'right' = 'left') {
  const chars = Array.from(text)
  const widths = chars.map((c) => ctx.measureText(c).width)
  const total = widths.reduce((a, b) => a + b, 0) + spacing * Math.max(0, chars.length - 1)
  let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x
  const prev = ctx.textAlign
  ctx.textAlign = 'left'
  chars.forEach((c, i) => { ctx.fillText(c, cx, y); cx += widths[i] + spacing })
  ctx.textAlign = prev
}

/** Kinetic headline: letters rise and fade in one after another. */
function riseLetters(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number, p: number, stagger = 0.035, rise = 70) {
  const chars = Array.from(text)
  const total = ctx.measureText(text).width
  let x = cx - total / 2
  const prev = ctx.textAlign
  ctx.textAlign = 'left'
  const base = ctx.globalAlpha
  chars.forEach((c, i) => {
    const local = easeOut((p - i * stagger) / 0.45)
    ctx.globalAlpha = base * local
    ctx.fillText(c, x, y + (1 - local) * rise)
    // Advance by the width of the prefix so kerning stays close to normal.
    x = cx - total / 2 + ctx.measureText(chars.slice(0, i + 1).join('')).width
  })
  ctx.globalAlpha = base
  ctx.textAlign = prev
}

function cover(ctx: CanvasRenderingContext2D, img: LoadedMedia, x: number, y: number, w: number, h: number, zoom = 1, panX = 0, panY = 0) {
  const scale = Math.max(w / img.w, h / img.h) * zoom
  const dw = img.w * scale
  const dh = img.h * scale
  const dx = x + (w - dw) / 2 + panX * (dw - w) / 2
  const dy = y + (h - dh) / 2 + panY * (dh - h) / 2
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  ctx.drawImage(img.src, dx, dy, dw, dh)
  ctx.restore()
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function maroonBackdrop(ctx: CanvasRenderingContext2D, a: RecapAssets, t: number) {
  const g = ctx.createLinearGradient(0, 0, W * 0.4, H)
  g.addColorStop(0, C.maroonDark)
  g.addColorStop(0.55, C.maroon)
  g.addColorStop(1, C.maroonDeep)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, W, H)
  // A slow, soft light drifting across.
  const lx = W * (0.2 + 0.15 * Math.sin(t * 0.6))
  const r = ctx.createRadialGradient(lx, H * 0.28, 0, lx, H * 0.28, W * 1.1)
  r.addColorStop(0, 'rgba(231,196,141,0.20)')
  r.addColorStop(1, 'rgba(231,196,141,0)')
  ctx.fillStyle = r
  ctx.fillRect(0, 0, W, H)
  grain(ctx, a, 0.06)
}

function grain(ctx: CanvasRenderingContext2D, a: RecapAssets, alpha: number) {
  if (!a.grain) return
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = a.grain
  ctx.fillRect(0, 0, W, H)
  ctx.restore()
}

function brandLine(ctx: CanvasRenderingContext2D, a: RecapAssets, color: string, alpha = 1) {
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.fillStyle = color
  font(ctx, 600, 26, a.body)
  ctx.textBaseline = 'alphabetic'
  tracked(ctx, 'MESH MEDIA', 90, 140, 9)
  ctx.globalAlpha *= 0.7
  tracked(ctx, a.data.month_short.toUpperCase(), W - 90, 140, 6, 'right')
  ctx.restore()
}

/* ───────────── scenes ───────────── */

function intro(ctx: CanvasRenderingContext2D, a: RecapAssets, t: number) {
  maroonBackdrop(ctx, a, t)
  brandLine(ctx, a, C.cream, easeOut(t / 0.8))

  ctx.textBaseline = 'alphabetic'
  // Client name — one line if it fits big, else up to two lines, as big as fits.
  ctx.fillStyle = C.cream
  const name = a.data.client.name
  const { size, lines } = headline(ctx, name, W - 180, 190, 72, a.display)
  font(ctx, 600, size, a.display)
  const lh = size * 1.02
  const top = 960 - ((lines.length - 1) * lh) / 2

  ctx.fillStyle = C.gold
  font(ctx, 600, 30, a.body)
  ctx.globalAlpha = easeOut((t - 0.15) / 0.6)
  tracked(ctx, 'MONTHLY RECAP', W / 2, top - size * 0.8 - 50, 12, 'center')
  ctx.globalAlpha = 1

  ctx.fillStyle = C.cream
  font(ctx, 600, size, a.display)
  lines.forEach((l, i) => riseLetters(ctx, l, W / 2, top + i * lh, t - 0.35 - i * 0.25))

  // Brass rule grows from the centre, then the month.
  const rp = easeInOut((t - 1.1) / 0.8)
  ctx.fillStyle = C.brass
  ctx.fillRect(W / 2 - 160 * rp, top + (lines.length - 1) * lh + 80, 320 * rp, 3)
  ctx.globalAlpha = easeOut((t - 1.5) / 0.7)
  ctx.fillStyle = C.cream
  font(ctx, 500, 64, a.display)
  ctx.textAlign = 'center'
  ctx.fillText(a.data.month_label, W / 2, top + (lines.length - 1) * lh + 180 + (1 - ctx.globalAlpha) * 30)
  ctx.textAlign = 'left'
  ctx.globalAlpha = 1
}

function delivery(ctx: CanvasRenderingContext2D, a: RecapAssets, t: number) {
  const s = a.data.stats
  ctx.fillStyle = C.cream
  ctx.fillRect(0, 0, W, H)
  grain(ctx, a, 0.05)
  brandLine(ctx, a, C.maroon)

  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = C.brass
  font(ctx, 600, 30, a.body)
  ctx.globalAlpha = easeOut(t / 0.5)
  tracked(ctx, 'THIS MONTH WE DELIVERED', W / 2, 560, 10, 'center')
  ctx.globalAlpha = 1

  const n = Math.round(s.delivered * easeOut((t - 0.2) / 1.4))
  ctx.fillStyle = C.maroon
  font(ctx, 600, 440, a.display)
  ctx.fillText(String(n), W / 2, 980)

  ctx.fillStyle = C.ink
  font(ctx, 500, 70, a.display)
  ctx.globalAlpha = easeOut((t - 0.5) / 0.6)
  ctx.fillText(s.delivered === 1 ? 'piece of content' : 'pieces of content', W / 2, 1090)

  // Package progress bar.
  if (s.planned > 0) {
    const pct = clamp(s.in_package / s.planned)
    const bp = easeInOut((t - 0.9) / 1.2)
    const bx = 150, bw = W - 300, by = 1200
    ctx.globalAlpha = easeOut((t - 0.8) / 0.5)
    ctx.fillStyle = 'rgba(110,19,24,0.12)'
    roundRect(ctx, bx, by, bw, 18, 9); ctx.fill()
    ctx.fillStyle = C.maroon
    if (pct * bp > 0) { roundRect(ctx, bx, by, Math.max(18, bw * pct * bp), 18, 9); ctx.fill() }
    ctx.fillStyle = C.muted
    font(ctx, 500, 36, a.body)
    const extra = s.delivered - s.in_package
    ctx.fillText(`${s.in_package} of ${s.planned} in your package${extra > 0 ? ` · +${extra} extra` : ''}`, W / 2, by + 90)
  }

  // Top deliverable lines.
  const lines = s.lines.filter((l) => l.delivered > 0 || l.quantity > 0).slice(0, 3)
  lines.forEach((l, i) => {
    const lp = easeOut((t - 1.3 - i * 0.18) / 0.6)
    ctx.globalAlpha = lp
    const y = 1440 + i * 96 + (1 - lp) * 30
    ctx.textAlign = 'left'
    ctx.fillStyle = C.ink
    font(ctx, 500, 40, a.body)
    ctx.fillText(l.label, 150, y)
    ctx.textAlign = 'right'
    ctx.fillStyle = C.maroon
    font(ctx, 600, 56, a.display)
    ctx.fillText(l.quantity ? `${l.delivered}/${l.quantity}` : String(l.delivered), W - 150, y)
    ctx.fillStyle = 'rgba(28,21,18,0.12)'
    ctx.fillRect(150, y + 30, W - 300, 2)
  })
  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
}

function montageNoMedia(ctx: CanvasRenderingContext2D, a: RecapAssets, t: number, dur: number) {
  // No drawable media: a typographic list of what went out this month.
  maroonBackdrop(ctx, a, t + 4)
  brandLine(ctx, a, C.cream)
  ctx.textAlign = 'center'
  ctx.fillStyle = C.gold
  font(ctx, 600, 30, a.body)
  tracked(ctx, 'WHAT WENT OUT', W / 2, 560, 12, 'center')
  const items = [...a.data.stats.lines.filter((l) => l.delivered > 0).map((l) => ({ label: l.label, n: l.delivered })),
    ...a.data.stats.extras.filter((e) => e.delivered > 0).map((e) => ({ label: e.label, n: e.delivered }))].slice(0, 6)
  if (!items.length) items.push({ label: 'Approved posts', n: a.data.stats.approved })
  items.forEach((it, i) => {
    const p = easeOut((t - 0.3 - i * (Math.min(1.6, dur / 8))) / 0.8)
    ctx.globalAlpha = p
    const y = 760 + i * 170 + (1 - p) * 40
    ctx.fillStyle = C.cream
    font(ctx, 600, 120, a.display)
    ctx.fillText(String(it.n), W / 2, y)
    ctx.fillStyle = 'rgba(243,238,230,0.75)'
    font(ctx, 500, 34, a.body)
    ctx.fillText(it.label, W / 2, y + 50)
  })
  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
}

function montageItem(ctx: CanvasRenderingContext2D, a: RecapAssets, m: LoadedMedia, i: number, count: number, lt: number, dur: number) {
  const p = lt / dur
  const label = (m.m.deliverable || m.m.platform || (m.m.kind === 'video' ? 'Video' : 'Post')).toUpperCase()
  const counter = `${String(i + 1).padStart(2, '0')} / ${String(count).padStart(2, '0')}`
  const framed = i % 2 === 1

  if (!framed) {
    // Full-bleed with a slow push-in and drift.
    ctx.fillStyle = C.espresso
    ctx.fillRect(0, 0, W, H)
    const dir = i % 4 === 0 ? 1 : -1
    cover(ctx, m, 0, 0, W, H, 1.12 - 0.1 * easeInOut(p), dir * (0.3 - 0.6 * p), 0.2 - 0.4 * p)
    const g = ctx.createLinearGradient(0, H * 0.45, 0, H)
    g.addColorStop(0, 'rgba(14,11,9,0)')
    g.addColorStop(1, 'rgba(14,11,9,0.88)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, H)
    const top = ctx.createLinearGradient(0, 0, 0, 260)
    top.addColorStop(0, 'rgba(14,11,9,0.55)')
    top.addColorStop(1, 'rgba(14,11,9,0)')
    ctx.fillStyle = top
    ctx.fillRect(0, 0, W, 260)
    brandLine(ctx, a, C.cream)
    captionBlock(ctx, a, label, m.m.title, counter, H - 330, lt, C.cream, C.gold)
  } else {
    // Editorial frame on paper.
    ctx.fillStyle = C.cream
    ctx.fillRect(0, 0, W, H)
    grain(ctx, a, 0.05)
    brandLine(ctx, a, C.maroon)
    const fw = W - 180
    const fh = Math.round(fw * 1.25)
    const fx = 90
    const fy = 250 + (1 - easeOut(lt / 0.7)) * 40
    ctx.save()
    ctx.shadowColor = 'rgba(28,21,18,0.28)'
    ctx.shadowBlur = 50
    ctx.shadowOffsetY = 24
    ctx.fillStyle = C.paper
    ctx.fillRect(fx, fy, fw, fh)
    ctx.restore()
    cover(ctx, m, fx, fy, fw, fh, 1.08 - 0.08 * easeInOut(p), 0, 0.15 - 0.3 * p)
    ctx.strokeStyle = 'rgba(110,19,24,0.35)'
    ctx.lineWidth = 2
    ctx.strokeRect(fx + 0.5, fy + 0.5, fw - 1, fh - 1)
    captionBlock(ctx, a, label, m.m.title, counter, fy + fh + 120, lt, C.ink, C.maroon)
  }

  if (m.m.kind === 'video') {
    ctx.save()
    ctx.globalAlpha = easeOut(lt / 0.5)
    ctx.fillStyle = 'rgba(14,11,9,0.55)'
    roundRect(ctx, W - 250, 190, 160, 56, 28); ctx.fill()
    ctx.fillStyle = C.cream
    ctx.beginPath(); ctx.moveTo(W - 222, 202); ctx.lineTo(W - 222, 234); ctx.lineTo(W - 196, 218); ctx.closePath(); ctx.fill()
    font(ctx, 600, 24, a.body)
    tracked(ctx, 'VIDEO', W - 182, 227, 4)
    ctx.restore()
  }
}

function captionBlock(ctx: CanvasRenderingContext2D, a: RecapAssets, label: string, title: string, counter: string, y: number, lt: number, ink: string, accent: string) {
  ctx.save()
  const p = easeOut((lt - 0.15) / 0.6)
  ctx.globalAlpha = p
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = accent
  font(ctx, 600, 26, a.body)
  tracked(ctx, label.slice(0, 32), 90, y + (1 - p) * 20, 6)
  ctx.globalAlpha = p * 0.75
  tracked(ctx, counter, W - 90, y + (1 - p) * 20, 4, 'right')
  ctx.globalAlpha = easeOut((lt - 0.3) / 0.6)
  ctx.fillStyle = ink
  font(ctx, 600, 72, a.display)
  const lines = wrap(ctx, title || 'Approved this month', W - 180, 2)
  lines.forEach((l, i) => ctx.fillText(l, 90, y + 90 + i * 78 + (1 - ctx.globalAlpha) * 24))
  ctx.restore()
}

function montage(ctx: CanvasRenderingContext2D, a: RecapAssets, t: number, dur: number) {
  const items = a.media
  if (!items.length) return montageNoMedia(ctx, a, t, dur)
  const per = dur / items.length
  const xf = Math.min(0.45, per * 0.25)
  const idx = Math.min(items.length - 1, Math.floor(t / per))
  montageItem(ctx, a, items[idx], idx, items.length, t - idx * per, per + xf)
  // Crossfade into the next item.
  const next = idx + 1
  if (next < items.length) {
    const into = t - (next * per - xf)
    if (into > 0) withLayer(ctx, 'item', easeInOut(into / xf), (l) => montageItem(l, a, items[next], next, items.length, into, per + xf))
  }
}

function results(ctx: CanvasRenderingContext2D, a: RecapAssets, t: number) {
  const s = a.data.stats
  ctx.fillStyle = C.espresso
  ctx.fillRect(0, 0, W, H)
  const glow = ctx.createRadialGradient(W * 0.1, H * 0.15, 0, W * 0.1, H * 0.15, W * 1.2)
  glow.addColorStop(0, 'rgba(110,19,24,0.65)')
  glow.addColorStop(1, 'rgba(110,19,24,0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)
  grain(ctx, a, 0.05)
  brandLine(ctx, a, C.cream)

  const rows: { value: number; label: string; suffix?: string }[] = []
  if (s.ads && (s.ads.reach > 0 || s.ads.leads > 0 || s.ads.impressions > 0)) {
    if (s.ads.reach > 0) rows.push({ value: s.ads.reach, label: 'people reached' })
    if (s.ads.leads > 0) rows.push({ value: s.ads.leads, label: s.ads.leads === 1 ? 'new lead' : 'new leads' })
    if (s.ads.impressions > 0) rows.push({ value: s.ads.impressions, label: 'impressions' })
    if (rows.length < 3 && s.ads.clicks > 0) rows.push({ value: s.ads.clicks, label: 'clicks' })
  }
  if (rows.length < 3 && s.approved > 0) rows.push({ value: s.approved, label: s.approved === 1 ? 'post approved by you' : 'posts approved by you' })
  if (rows.length < 3 && s.approved > 0 && s.first_time > 0) rows.push({ value: Math.round((s.first_time / s.approved) * 100), suffix: '%', label: 'approved first time' })
  if (rows.length < 3 && s.delivered > 0 && !rows.length) rows.push({ value: s.delivered, label: 'pieces delivered' })

  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = C.gold
  font(ctx, 600, 30, a.body)
  ctx.globalAlpha = easeOut(t / 0.5)
  tracked(ctx, 'THE RESULTS', 90, 520, 12)
  ctx.globalAlpha = 1

  rows.slice(0, 3).forEach((r, i) => {
    const start = 0.35 + i * 0.45
    const p = easeOut((t - start) / 0.7)
    const v = r.value * easeOut((t - start) / 1.5)
    const y = 820 + i * 380
    ctx.globalAlpha = p
    ctx.fillStyle = C.cream
    font(ctx, 600, 230, a.display)
    ctx.fillText(`${compact(v)}${r.suffix ?? ''}`, 90 + (1 - p) * -60, y)
    ctx.fillStyle = 'rgba(243,238,230,0.7)'
    font(ctx, 500, 44, a.body)
    ctx.fillText(r.label, 96, y + 80)
    ctx.fillStyle = 'rgba(199,154,91,0.45)'
    ctx.fillRect(96, y + 135, (W - 192) * easeInOut((t - start - 0.2) / 0.9), 2)
  })
  ctx.globalAlpha = 1
}

function outro(ctx: CanvasRenderingContext2D, a: RecapAssets, t: number) {
  maroonBackdrop(ctx, a, t + 10)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'

  if (a.mark) {
    const p = easeOut((t - 0.1) / 0.9)
    const size = 200 * (0.9 + 0.1 * p)
    const m = a.mark as HTMLImageElement
    const ratio = (m.naturalWidth || 1) / (m.naturalHeight || 1)
    ctx.globalAlpha = p
    ctx.drawImage(a.mark, W / 2 - (size * ratio) / 2, 560 - size / 2, size * ratio, size)
    ctx.globalAlpha = 1
  }

  ctx.fillStyle = C.cream
  font(ctx, 500, 64, a.display)
  ctx.globalAlpha = easeOut((t - 0.4) / 0.6)
  ctx.fillText('Thank you,', W / 2, 860)
  ctx.globalAlpha = 1
  const { size, lines } = headline(ctx, a.data.client.name, W - 180, 150, 64, a.display)
  font(ctx, 600, size, a.display)
  lines.forEach((l, i) => riseLetters(ctx, l, W / 2, 860 + size * 1.05 + i * size * 1.02, t - 0.6 - i * 0.2, 0.03, 50))
  const below = (lines.length - 1) * size * 1.02

  ctx.fillStyle = C.gold
  font(ctx, 500, 48, a.display)
  ctx.globalAlpha = easeOut((t - 1.4) / 0.7)
  ctx.fillText(`Here’s to ${a.data.next_month_label}`, W / 2, 1180 + below)

  ctx.globalAlpha = easeOut((t - 1.8) / 0.7)
  ctx.fillStyle = 'rgba(243,238,230,0.8)'
  font(ctx, 600, 28, a.body)
  tracked(ctx, 'MESH MEDIA  ·  M3M.AE', W / 2, H - 200, 8, 'center')
  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
}

/* ───────────── timeline ───────────── */

/**
 * Scenes set their own opacity as they animate, so a fading scene is painted
 * on its own layer first and then laid over the frame at the fade's opacity.
 */
const layers: Partial<Record<'scene' | 'item', HTMLCanvasElement>> = {}
function withLayer(ctx: CanvasRenderingContext2D, key: 'scene' | 'item', alpha: number, paint: (l: CanvasRenderingContext2D) => void) {
  if (alpha <= 0.002) return
  if (alpha >= 0.998) { ctx.save(); paint(ctx); ctx.restore(); return }
  let layer = layers[key]
  if (!layer) { layer = document.createElement('canvas'); layer.width = W; layer.height = H; layers[key] = layer }
  const l = layer.getContext('2d')!
  l.setTransform(1, 0, 0, 1, 0, 0)
  l.globalAlpha = 1
  l.clearRect(0, 0, W, H)
  l.save(); paint(l); l.restore()
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.drawImage(layer, 0, 0)
  ctx.restore()
}

type Scene = { start: number; end: number; draw: (ctx: CanvasRenderingContext2D, a: RecapAssets, lt: number, dur: number) => void }
const FADE = 0.4

const SCENES: Scene[] = [
  { start: 0, end: 3.4, draw: (c, a, lt) => intro(c, a, lt) },
  { start: 3.0, end: 6.8, draw: (c, a, lt) => delivery(c, a, lt) },
  { start: 6.4, end: 21.4, draw: (c, a, lt, d) => montage(c, a, lt, d) },
  { start: 21.0, end: 26.4, draw: (c, a, lt) => results(c, a, lt) },
  { start: 26.0, end: DURATION, draw: (c, a, lt) => outro(c, a, lt) },
]

/** Paint the frame at time `t` seconds. */
export function drawRecap(ctx: CanvasRenderingContext2D, t: number, a: RecapAssets) {
  ctx.save()
  ctx.globalAlpha = 1
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = C.espresso
  ctx.fillRect(0, 0, W, H)
  for (const s of SCENES) {
    if (t < s.start || t > s.end) continue
    const lt = t - s.start
    // Later scenes fade in over the earlier one (each paints an opaque background).
    const alpha = s.start === 0 ? 1 : easeInOut(lt / FADE)
    withLayer(ctx, 'scene', alpha, (l) => s.draw(l, a, lt, s.end - s.start))
  }
  // Gentle fade to black for the last 0.4 s so a looping reel doesn't jump.
  const tail = prog(t, DURATION - 0.4, 0.4)
  if (tail > 0) {
    ctx.globalAlpha = tail * 0.6
    ctx.fillStyle = C.espresso
    ctx.fillRect(0, 0, W, H)
  }
  ctx.restore()
}

/* ───────────── asset loading (browser) ───────────── */

const MAX_SIDE = 1440

/** True if the browser will let us read back what we draw (CORS ok). */
function drawable(src: CanvasImageSource) {
  try {
    const c = document.createElement('canvas')
    c.width = c.height = 2
    const x = c.getContext('2d')!
    x.drawImage(src, 0, 0, 2, 2)
    x.getImageData(0, 0, 1, 1)
    return true
  } catch {
    return false
  }
}

/** Copy into a right-sized canvas: faster to draw every frame than a 6000px photo. */
function downscale(src: CanvasImageSource, w: number, h: number) {
  const s = Math.min(1, MAX_SIDE / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w * s))
  c.height = Math.max(1, Math.round(h * s))
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height)
  return { src: c as CanvasImageSource, w: c.width, h: c.height }
}

function withTimeout<T>(p: Promise<T>, ms: number) {
  return Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))])
}

async function loadImage(url: string) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.referrerPolicy = 'no-referrer'
  img.decoding = 'async'
  img.src = url
  await withTimeout(img.decode(), 15_000)
  if (!img.naturalWidth || !drawable(img)) return null
  return downscale(img, img.naturalWidth, img.naturalHeight)
}

/** A still from about a third of the way into a video. */
async function loadVideoStill(url: string) {
  const v = document.createElement('video')
  v.crossOrigin = 'anonymous'
  v.muted = true
  v.playsInline = true
  v.preload = 'auto'
  v.src = url
  try {
    await withTimeout(new Promise<void>((res, rej) => { v.onloadeddata = () => res(); v.onerror = () => rej(new Error('video')) }), 15_000)
    const at = Number.isFinite(v.duration) && v.duration > 0 ? Math.min(2, v.duration / 3) : 0.5
    await withTimeout(new Promise<void>((res) => { v.onseeked = () => res(); v.currentTime = at }), 6_000).catch(() => null)
    if (!v.videoWidth || !drawable(v)) return null
    return downscale(v, v.videoWidth, v.videoHeight)
  } finally {
    v.removeAttribute('src')
    v.load()
  }
}

function makeGrain(): CanvasPattern | null {
  const c = document.createElement('canvas')
  c.width = c.height = 160
  const x = c.getContext('2d')
  if (!x) return null
  const img = x.createImageData(160, 160)
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v
    img.data[i + 3] = 255
  }
  x.putImageData(img, 0, 0)
  return x.createPattern(c, 'repeat')
}

const cssFamily = (name: string, fallback: string) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v ? `${v}, ${fallback}` : fallback
}

/** Fetch fonts, the brand mark and the month's media. Anything the browser
 *  isn't allowed to draw (other sites without CORS) is skipped. */
export async function loadRecapAssets(data: RecapData, onStep?: (done: number, total: number) => void, maxMedia = 6): Promise<RecapAssets & { skipped: number }> {
  const display = cssFamily('--font-cormorant', 'Georgia, serif')
  const body = cssFamily('--font-inter', 'system-ui, sans-serif')
  await Promise.all([
    document.fonts.load(`600 100px ${display}`), document.fonts.load(`500 100px ${display}`),
    document.fonts.load(`500 40px ${body}`), document.fonts.load(`600 40px ${body}`),
  ].map((p) => p.catch(() => null)))

  const mark = await (async () => {
    const img = new Image()
    img.src = '/brand/mm_mark_cream.png'
    try { await withTimeout(img.decode(), 8000); return img } catch { return null }
  })()

  const media: LoadedMedia[] = []
  let skipped = 0
  const total = data.media.length
  let done = 0
  for (const m of data.media) {
    if (media.length >= maxMedia) break
    let got: { src: CanvasImageSource; w: number; h: number } | null = null
    try {
      got = m.kind === 'video' ? await loadVideoStill(m.url) : await loadImage(m.url)
    } catch { got = null }
    if (!got && m.fallback) {
      try { got = await loadImage(m.fallback) } catch { got = null }
    }
    if (got) media.push({ ...got, m })
    else skipped++
    onStep?.(++done, total)
  }
  return { data, media, mark, display, body, grain: makeGrain(), skipped }
}
