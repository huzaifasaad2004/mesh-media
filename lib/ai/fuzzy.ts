/**
 * Forgiving name matching for Aether: "Mr. Moise" should find the client
 * whose contact is "Moïse Haddad", and "al noor" should find "Al-Noor
 * Trading LLC". Pure JS — the lists involved (clients, contacts, team) are
 * small enough to score in memory.
 */

const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'sir', 'madam', 'mme', 'sheikh', 'shaikh', 'eng', 'mister'])
const COMPANY_NOISE = new Set(['llc', 'fze', 'fzco', 'fz', 'ltd', 'limited', 'co', 'company', 'inc', 'est', 'establishment', 'trading', 'group', 'the', 'and', 'l.l.c'])

export function normalize(s: string): string {
  return (s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // strip accents: Moïse → Moise
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9؀-ۿ]+/g, ' ')
    .trim()
}

export function tokens(s: string, dropNoise = true): string[] {
  return normalize(s).split(' ').filter(t => t && !HONORIFICS.has(t) && !(dropNoise && COMPANY_NOISE.has(t)))
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/** Classic Soundex ("Moise" and "Moys" → M200) so spoken names that voice
 *  transcription spells by sound still find the right client or person. */
function soundex(s: string): string {
  if (!/^[a-z]+$/.test(s)) return ''
  const code: Record<string, string> = { b: '1', f: '1', p: '1', v: '1', c: '2', g: '2', j: '2', k: '2', q: '2', s: '2', x: '2', z: '2', d: '3', t: '3', l: '4', m: '5', n: '5', r: '6' }
  let out = s[0], last = code[s[0]] ?? ''
  for (const ch of s.slice(1)) {
    const c = code[ch] ?? ''
    if (c && c !== last) out += c
    if (ch !== 'h' && ch !== 'w') last = c
  }
  return (out + '000').slice(0, 4)
}

/** 0..1 similarity of two single tokens (typo tolerant). */
function tokenSim(a: string, b: string): number {
  if (a === b) return 1
  if (a.length >= 3 && b.startsWith(a)) return 0.9
  if (b.length >= 3 && a.startsWith(b)) return 0.85
  // Sounds the same (voice notes): same first letter + Soundex, similar length.
  const phonetic = a.length >= 3 && b.length >= 3 && Math.abs(a.length - b.length) <= 2 && soundex(a) !== '' && soundex(a) === soundex(b) ? 0.66 : 0
  if (Math.max(a.length, b.length) < 5) return phonetic // "sara" vs "zara": too short to call a typo
  const d = levenshtein(a, b)
  const sim = 1 - d / Math.max(a.length, b.length)
  return Math.max(sim >= 0.7 ? sim * 0.9 : 0, phonetic)
}

/** 0..1 score of how well `query` matches `candidate`. */
export function matchScore(query: string, candidate: string): number {
  const nq = normalize(query), nc = normalize(candidate)
  if (!nq || !nc) return 0
  if (nq === nc) return 1
  const qt = tokens(query), ct = tokens(candidate)
  if (qt.length && ct.length && qt.join(' ') === ct.join(' ')) return 0.98
  if (nc.includes(nq) && nq.length >= 3) return 0.92
  if (!qt.length || !ct.length) return 0
  // Every query token should find its best partner in the candidate.
  let total = 0
  for (const q of qt) total += Math.max(...ct.map(c => tokenSim(q, c)))
  const coverage = total / qt.length
  return coverage * 0.88
}

export interface Ranked<T> { item: T; score: number; matched_on: string }

/** Rank items by the best score across any of their name fields. */
export function rankMatches<T>(query: string, items: T[], fields: (item: T) => (string | null | undefined)[], min = 0.55): Ranked<T>[] {
  const out: Ranked<T>[] = []
  for (const item of items) {
    let best = 0, on = ''
    for (const f of fields(item)) {
      if (!f) continue
      const s = matchScore(query, f)
      if (s > best) { best = s; on = f }
    }
    if (best >= min) out.push({ item, score: Number(best.toFixed(2)), matched_on: on })
  }
  return out.sort((a, b) => b.score - a.score)
}
