import { NextRequest, NextResponse } from 'next/server'
import { requireUser, serviceRole } from '@/lib/apiAuth'
import { extractExpenseFromText, extractExpenseFromImage } from '@/lib/expenseExtraction'
import { rateToAED, round2 } from '@/lib/fx'
import { MAX_DIRECT_UPLOAD_BYTES, MAX_DIRECT_UPLOAD_LABEL } from '@/lib/uploadLimits'

/**
 * Read an expense from a receipt photo (or a typed/spoken sentence).
 * Amounts come back in AED: a USD / PKR / … receipt is converted at today's
 * rate (lib/fx — free source, cached daily), and the original amount,
 * currency and rate are returned alongside so they can be saved with it.
 *
 * { description, vendor, amount (AED), vat_amount (AED|null), category, date,
 *   confidence, currency, original_amount, original_vat_amount, fx_rate,
 *   fx_source, fx_date }
 */
export async function POST(req: NextRequest) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res

  try {
    const { text, image_base64, mime_type } = await req.json()
    if (image_base64 && Buffer.from(image_base64, 'base64').byteLength > MAX_DIRECT_UPLOAD_BYTES) {
      return NextResponse.json({ error: `Image is too large (max ${MAX_DIRECT_UPLOAD_LABEL}) — try a lower-resolution photo` }, { status: 400 })
    }
    const read = image_base64
      ? await extractExpenseFromImage(image_base64, mime_type || 'image/jpeg', text)
      : await extractExpenseFromText(text)

    const currency = read.currency || 'AED'
    if (currency === 'AED') {
      return NextResponse.json({
        ...read, currency: 'AED',
        original_amount: null, original_vat_amount: null, fx_rate: null, fx_source: null, fx_date: null,
      })
    }

    // serviceRole() only for the shared exchange-rate cache (fx_rates).
    let fx: Awaited<ReturnType<typeof rateToAED>> | null = null
    try {
      fx = await rateToAED(serviceRole(), currency)
    } catch {
      fx = null
    }
    if (!fx) {
      // No rate available: hand back the original figures and let the person
      // type the AED amount (flagged as low confidence).
      return NextResponse.json({
        ...read, amount: 0, vat_amount: null, confidence: 'low',
        original_amount: read.amount || null, original_vat_amount: read.vat_amount,
        fx_rate: null, fx_source: null, fx_date: null,
      })
    }
    return NextResponse.json({
      ...read,
      amount: round2(read.amount * fx.rate),
      vat_amount: read.vat_amount != null ? round2(read.vat_amount * fx.rate) : null,
      original_amount: read.amount || null,
      original_vat_amount: read.vat_amount,
      fx_rate: fx.rate,
      fx_source: fx.source,
      fx_date: fx.date,
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
