const CATEGORIES = ['software', 'ads', 'freelancer', 'office', 'travel', 'other']
const CURRENCIES = ['AED', 'USD', 'PKR', 'EUR', 'GBP', 'SAR', 'INR', 'QAR', 'OMR', 'KWD', 'BHD']

/** What the AI read — amounts in the receipt's own currency (the API route
 *  converts them to AED). */
export interface ExtractedExpense {
  description: string
  /** Shop / supplier / company on the receipt. */
  vendor: string | null
  amount: number
  /** VAT / tax shown on the receipt (same currency), if any. */
  vat_amount: number | null
  category: string
  date: string | null
  confidence: 'high' | 'low'
  /** ISO code, e.g. "AED", "USD", "PKR". */
  currency: string
}

const PROMPT = `You are extracting a business expense record for a marketing agency in Abu Dhabi (UAE).
Categories (pick exactly one): ${CATEGORIES.join(', ')}.
Today's date is ${new Date().toISOString().split('T')[0]}.

Reply with ONLY a JSON object, no markdown fences, matching this shape:
{"description": "short purpose, e.g. 'Canva Pro subscription' or 'Team lunch'", "vendor": "shop/supplier name or null", "amount": <grand total actually paid, number, no currency symbol, VAT included>, "vat_amount": <VAT/tax amount as a number, or null if none shown>, "currency": "<ISO code>", "category": "<one of the categories>", "date": "YYYY-MM-DD or null if not stated/visible", "confidence": "high" or "low"}

Currency: AED (also "AED", "Dhs", "DH", "د.إ", UAE addresses/TRN), USD ("$", "US$"), PKR ("Rs", "Rs.", "₨", "PKR", Pakistani addresses), EUR ("€"), GBP ("£"), SAR ("SR", "ر.س"). Use one of: ${CURRENCIES.join(', ')}. If unclear, use "AED".
VAT: read the VAT / tax line if printed (UAE VAT is 5% — "VAT 5%", "Tax", "TRN"). Do not invent VAT that isn't shown.
If you cannot confidently find the total, set amount to 0 and confidence to "low".`

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v.replace(/[^0-9.\-]/g, '')) : Number(v)
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

async function callGemini(parts: any[]): Promise<ExtractedExpense> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error('GEMINI_API_KEY not configured')

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        // Gemini 2.5 "thinks" by default and that thinking counts against
        // maxOutputTokens — with a small cap the JSON came back cut off.
        // Turn thinking off and ask for JSON directly.
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1024,
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    }
  )
  const data = await res.json()
  if (!res.ok) throw new Error(data.error?.message ?? 'Gemini error')
  const outParts: any[] = data.candidates?.[0]?.content?.parts ?? []
  const text: string = outParts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('') || '{}'
  const cleaned = text.replace(/```json\s*|```/g, '').trim().replace(/^[^{]*/, '').replace(/[^}]*$/, '')

  let parsed: any
  try { parsed = JSON.parse(cleaned) } catch { throw new Error('Could not parse a receipt/expense from that') }

  const category = CATEGORIES.includes(parsed.category) ? parsed.category : 'other'
  const currency = String(parsed.currency ?? 'AED').toUpperCase().trim()
  const amount = num(parsed.amount) ?? 0
  const vat = num(parsed.vat_amount)
  const vendor = typeof parsed.vendor === 'string' && parsed.vendor.trim() && parsed.vendor.trim().toLowerCase() !== 'null'
    ? parsed.vendor.trim().slice(0, 120)
    : null
  return {
    description: String(parsed.description ?? vendor ?? 'Expense').slice(0, 200),
    vendor,
    amount,
    // VAT can't be more than the total — anything else is a misread.
    vat_amount: vat !== null && vat < amount ? vat : null,
    category,
    date: parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) ? parsed.date : null,
    confidence: parsed.confidence === 'high' ? 'high' : 'low',
    currency: CURRENCIES.includes(currency) ? currency : 'AED',
  }
}

/** Extract an expense from a free-text description (typed, or voice-transcribed by the caller). */
export function extractExpenseFromText(text: string): Promise<ExtractedExpense> {
  return callGemini([{ text: `${PROMPT}\n\nMessage: "${text}"` }])
}

/** Extract an expense from a photographed/screenshotted receipt. */
export function extractExpenseFromImage(base64Data: string, mimeType: string, caption?: string): Promise<ExtractedExpense> {
  return callGemini([
    { text: caption ? `${PROMPT}\n\nThe sender also wrote: "${caption}"` : PROMPT },
    { inline_data: { mime_type: mimeType, data: base64Data } },
  ])
}
