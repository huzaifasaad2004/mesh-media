/**
 * A small, tasteful confetti burst from a point on screen (marking a task
 * done). Pure DOM + Web Animations — no library. Skipped for people who
 * prefer reduced motion.
 */
const COLORS = ['#6E1318', '#C79A5B', '#E8C9A0', '#3E7A4A', '#B3372B', '#F4EAD9']

export function burstConfetti(x: number, y: number, pieces = 26) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const layer = document.createElement('div')
  layer.setAttribute('aria-hidden', 'true')
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:9999;overflow:hidden'
  document.body.appendChild(layer)
  for (let i = 0; i < pieces; i++) {
    const piece = document.createElement('span')
    const w = 5 + Math.random() * 5
    const angle = (Math.PI * 2 * i) / pieces + Math.random() * 0.5
    const dist = 45 + Math.random() * 75
    piece.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${w * 0.55}px;background:${COLORS[i % COLORS.length]};border-radius:${i % 3 === 0 ? '50%' : '1.5px'};will-change:transform,opacity`
    layer.appendChild(piece)
    const dx = Math.cos(angle) * dist
    const dy = Math.sin(angle) * dist
    piece.animate(
      [
        { transform: 'translate(-50%, -50%) rotate(0deg) scale(1)', opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${Math.random() * 360}deg) scale(1)`, opacity: 1, offset: 0.6 },
        { transform: `translate(calc(-50% + ${dx * 1.1}px), calc(-50% + ${dy + 46}px)) rotate(${Math.random() * 720}deg) scale(0.7)`, opacity: 0 },
      ],
      { duration: 760 + Math.random() * 320, easing: 'cubic-bezier(.16,.84,.32,1)', fill: 'forwards' },
    )
  }
  window.setTimeout(() => layer.remove(), 1300)
}

/** Burst from the centre of an element (e.g. the button that was pressed). */
export function burstFrom(el: Element | null | undefined) {
  if (!el) return
  const r = el.getBoundingClientRect()
  burstConfetti(r.left + r.width / 2, r.top + r.height / 2)
}
