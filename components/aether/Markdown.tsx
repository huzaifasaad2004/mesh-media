'use client'

import Link from 'next/link'
import { Fragment, type ReactNode } from 'react'

/**
 * Small, safe markdown renderer for Aether replies. Builds React elements —
 * never innerHTML — because replies echo database text (client names, task
 * titles, notes), so raw HTML would be a stored-XSS vector.
 *
 * Supports: paragraphs, - / * / • bullets, 1. lists, > quotes, ### headings,
 * ``` code blocks, | tables |, **bold**, *italic*, `code`, [label](/path).
 * Links: site paths (/…) and https:// only; anything else renders as text.
 */

const CYAN = '#2BD6D6'

function safeHref(href: string): { href: string; internal: boolean } | null {
  const h = href.trim()
  if (h.startsWith('/') && !h.startsWith('//')) return { href: h, internal: true }
  const m3m = /^https:\/\/(www\.)?m3m\.ae(\/[^\s]*)?$/i.exec(h)
  if (m3m) return { href: m3m[2] || '/', internal: true }
  if (/^https:\/\/[^\s"'<>]+$/i.test(h)) return { href: h, internal: false }
  return null
}

function inline(text: string, keyBase: string, onNavigate?: () => void): ReactNode[] {
  const out: ReactNode[] = []
  // No lookbehind (older Safari can't parse it); no _underscore_ italics (snake_case statuses).
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*?\*)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const tok = m[0]
    const key = `${keyBase}-${i++}`
    if (tok.startsWith('**')) out.push(<strong key={key} style={{ color: '#F3EEE6' }}>{inline(tok.slice(2, -2), key, onNavigate)}</strong>)
    else if (tok.startsWith('`')) out.push(<code key={key} className="px-1 py-0.5 rounded text-[12px]" style={{ background: '#2A2420', color: '#E0D6C4' }}>{tok.slice(1, -1)}</code>)
    else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!
      const link = safeHref(lm[2])
      if (!link) out.push(lm[1])
      else if (link.internal) out.push(<Link key={key} href={link.href} onClick={onNavigate} className="underline underline-offset-2" style={{ color: CYAN }}>{lm[1]}</Link>)
      else out.push(<a key={key} href={link.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2" style={{ color: CYAN }}>{lm[1]}</a>)
    } else out.push(<em key={key}>{tok.slice(1, -1)}</em>)
    last = m.index + tok.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l)
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim())

export default function Markdown({ text, onNavigate }: { text: string; onNavigate?: () => void }) {
  const lines = text.replace(/\r/g, '').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let k = 0
  const key = () => `b${k++}`

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) { i++; continue }

    if (line.trim().startsWith('```')) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) body.push(lines[i++])
      i++
      blocks.push(<pre key={key()} className="text-[12px] rounded-lg p-2 overflow-x-auto whitespace-pre-wrap" style={{ background: '#0F0D0C', color: '#E0D6C4' }}>{body.join('\n')}</pre>)
      continue
    }

    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]))
      const kb = key()
      blocks.push(
        <div key={kb} className="overflow-x-auto -mx-1">
          <table className="text-[12px] w-full border-collapse">
            <thead><tr>{head.map((h, j) => <th key={j} className="text-left font-semibold px-1.5 py-1" style={{ borderBottom: '1px solid #3A332C', color: '#F3EEE6' }}>{inline(h, `${kb}h${j}`, onNavigate)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => (
              <tr key={ri}>{r.map((c, ci) => <td key={ci} className="px-1.5 py-1 tabular-nums align-top" style={{ borderBottom: '1px solid #2A2420' }}>{inline(c, `${kb}r${ri}c${ci}`, onNavigate)}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>,
      )
      continue
    }

    if (/^\s*([-*•])\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*([-*•])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•])\s+/, ''))
      const kb = key()
      blocks.push(<ul key={kb} className="list-disc pl-4 space-y-0.5">{items.map((it, j) => <li key={j}>{inline(it, `${kb}${j}`, onNavigate)}</li>)}</ul>)
      continue
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ''))
      const kb = key()
      blocks.push(<ol key={kb} className="list-decimal pl-4 space-y-0.5">{items.map((it, j) => <li key={j}>{inline(it, `${kb}${j}`, onNavigate)}</li>)}</ol>)
      continue
    }

    if (/^\s*>\s?/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''))
      const kb = key()
      blocks.push(
        <blockquote key={kb} className="pl-2.5 py-0.5 italic" style={{ borderLeft: `2px solid ${CYAN}`, color: '#E0D6C4' }}>
          {body.map((b, j) => <Fragment key={j}>{j > 0 && <br />}{inline(b, `${kb}${j}`, onNavigate)}</Fragment>)}
        </blockquote>,
      )
      continue
    }

    if (/^\s*#{1,6}\s+/.test(line)) {
      const kb = key()
      blocks.push(<p key={kb} className="font-semibold" style={{ color: '#F3EEE6' }}>{inline(line.replace(/^\s*#{1,6}\s+/, ''), kb, onNavigate)}</p>)
      i++
      continue
    }

    // Paragraph: consecutive plain lines, joined with line breaks.
    const para: string[] = []
    while (
      i < lines.length && lines[i].trim() &&
      !/^\s*([-*•]|\d+[.)]|>|#{1,6})\s+/.test(lines[i]) && !lines[i].trim().startsWith('```') &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) para.push(lines[i++])
    const kb = key()
    blocks.push(<p key={kb}>{para.map((p, j) => <Fragment key={j}>{j > 0 && <br />}{inline(p, `${kb}${j}`, onNavigate)}</Fragment>)}</p>)
  }

  return <div className="space-y-2 break-words">{blocks}</div>
}
