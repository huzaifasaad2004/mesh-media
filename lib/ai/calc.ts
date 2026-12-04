/**
 * Exact arithmetic for Aether. Language models are unreliable at maths, so
 * every figure Aether quotes (per-video price, % change, VAT, splits…) goes
 * through this tiny, safe expression evaluator — no eval(), no identifiers
 * other than the whitelisted functions below.
 *
 * Supports: + - * / ^ ( ), unary minus, "15%" (= 0.15), thousands separators
 * ("2,000"), and round(x, dp) floor ceil abs sqrt min max sum avg pow.
 */

type Token = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'id'; v: string }

const FUNCS: Record<string, (...a: number[]) => number> = {
  round: (x, dp = 0) => { const f = 10 ** dp; return Math.round((x + Number.EPSILON) * f) / f },
  floor: Math.floor,
  ceil: Math.ceil,
  abs: Math.abs,
  sqrt: Math.sqrt,
  pow: Math.pow,
  min: (...a) => Math.min(...a),
  max: (...a) => Math.max(...a),
  sum: (...a) => a.reduce((s, x) => s + x, 0),
  avg: (...a) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN,
}

function tokenize(src: string): Token[] {
  // "2,000.50" → "2000.50" (only commas sitting between digit groups)
  const s = src.replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-')
  const out: Token[] = []
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (/\s/.test(c)) { i++; continue }
    if (/[0-9.]/.test(c)) {
      let j = i
      while (j < s.length && /[0-9.]/.test(s[j])) j++
      if (s[j] === 'e' || s[j] === 'E') { j++; if (s[j] === '+' || s[j] === '-') j++; while (j < s.length && /[0-9]/.test(s[j])) j++ }
      const v = Number(s.slice(i, j))
      if (!Number.isFinite(v)) throw new Error(`Bad number "${s.slice(i, j)}"`)
      out.push({ t: 'num', v })
      i = j
      continue
    }
    if (/[a-z_]/i.test(c)) {
      let j = i
      while (j < s.length && /[a-z_0-9]/i.test(s[j])) j++
      out.push({ t: 'id', v: s.slice(i, j).toLowerCase() })
      i = j
      continue
    }
    if ('+-*/^(),%'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue }
    throw new Error(`Unexpected character "${c}"`)
  }
  return out
}

export function evaluate(expression: string): number {
  if (expression.length > 500) throw new Error('Expression too long')
  const toks = tokenize(expression)
  let p = 0
  const peek = () => toks[p]
  const isOp = (v: string) => { const k = toks[p]; return !!k && k.t === 'op' && k.v === v }
  const expect = (v: string) => { if (!isOp(v)) throw new Error(`Expected "${v}"`); p++ }

  // expr := term (('+'|'-') term)*
  function expr(): number {
    let v = term()
    while (isOp('+') || isOp('-')) { const op = (toks[p++] as any).v; const r = term(); v = op === '+' ? v + r : v - r }
    return v
  }
  // term := factor (('*'|'/') factor)*
  function term(): number {
    let v = power()
    while (isOp('*') || isOp('/')) {
      const op = (toks[p++] as any).v
      const r = power()
      if (op === '/' && r === 0) throw new Error('Division by zero')
      v = op === '*' ? v * r : v / r
    }
    return v
  }
  // power := unary ('^' power)?
  function power(): number {
    const b = unary()
    if (isOp('^')) { p++; return Math.pow(b, power()) }
    return b
  }
  function unary(): number {
    if (isOp('-')) { p++; return -unary() }
    if (isOp('+')) { p++; return unary() }
    return postfix()
  }
  // postfix := primary '%'?
  function postfix(): number {
    let v = primary()
    while (isOp('%')) { p++; v = v / 100 }
    return v
  }
  function primary(): number {
    const k = peek()
    if (!k) throw new Error('Unexpected end of expression')
    if (k.t === 'num') { p++; return k.v }
    if (k.t === 'op' && k.v === '(') { p++; const v = expr(); expect(')'); return v }
    if (k.t === 'id') {
      p++
      if (k.v === 'pi') return Math.PI
      const fn = FUNCS[k.v]
      if (!fn) throw new Error(`Unknown function "${k.v}"`)
      expect('(')
      const args: number[] = []
      if (!isOp(')')) { args.push(expr()); while (isOp(',')) { p++; args.push(expr()) } }
      expect(')')
      return fn(...args)
    }
    throw new Error(`Unexpected "${(k as any).v}"`)
  }

  const v = expr()
  if (p < toks.length) throw new Error(`Unexpected "${(toks[p] as any).v}"`)
  if (!Number.isFinite(v)) throw new Error('Result is not a finite number')
  // Trim binary floating-point noise (0.1 + 0.2 → 0.3).
  return Number(v.toPrecision(12))
}

/** AED is pegged to the US dollar — exact, no lookup needed. */
const AED_PER_USD = 3.6725

let rateCache: { at: number; rates: Record<string, number>; date: string } | null = null

/** Indicative AED-based rates from a free, keyless public feed (cached 12h). */
async function aedRates(): Promise<{ rates: Record<string, number>; date: string } | null> {
  if (rateCache && Date.now() - rateCache.at < 12 * 3600_000) return rateCache
  try {
    const res = await fetch('https://open.er-api.com/v6/latest/AED', { cache: 'no-store', signal: AbortSignal.timeout(4000) })
    const data = await res.json()
    if (data?.result !== 'success' || !data.rates) return null
    rateCache = { at: Date.now(), rates: data.rates, date: data.time_last_update_utc ?? '' }
    return rateCache
  } catch {
    return null
  }
}

/** Convert between currencies. A caller-supplied rate (units of `to` per 1 `from`) always wins. */
export async function convertCurrency(amount: number, from: string, to: string, rate?: number) {
  const f = from.toUpperCase().trim()
  const t = to.toUpperCase().trim()
  if (!Number.isFinite(amount)) return { error: 'amount must be a number' }
  if (f === t) return { amount, from: f, to: t, rate: 1, result: amount }
  if (rate && rate > 0) {
    return { amount, from: f, to: t, rate, result: round2(amount * rate), rate_source: 'rate supplied by the user' }
  }
  if ((f === 'AED' && t === 'USD') || (f === 'USD' && t === 'AED')) {
    const r = f === 'AED' ? 1 / AED_PER_USD : AED_PER_USD
    return { amount, from: f, to: t, rate: Number(r.toPrecision(8)), result: round2(amount * r), rate_source: 'official AED/USD peg (3.6725)' }
  }
  const live = await aedRates()
  if (!live) return { error: `No exchange rate available for ${f}→${t} right now. Ask the user for the rate they want to use.` }
  const perAed = (c: string) => (c === 'AED' ? 1 : live.rates[c])
  const a = perAed(f), b = perAed(t)
  if (!a || !b) return { error: `Unknown currency ${!a ? f : t}` }
  const r = b / a
  return {
    amount, from: f, to: t, rate: Number(r.toPrecision(8)), result: round2(amount * r),
    rate_source: `indicative market rate (open.er-api.com, updated ${live.date}) — not a bank rate`,
  }
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
