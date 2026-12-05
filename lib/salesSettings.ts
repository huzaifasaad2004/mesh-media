/** Sales settings: WhatsApp templates + price-list presets (validation shared
 *  by app/api/sales/*). Tables: supabase/migrations/20261206140000_sales_speed.sql. */

export const TEMPLATE_FIELDS = 'id, name, language, body, is_default, position, updated_at'
export const PRESET_FIELDS = 'id, name, description, unit_price, quantity, unit, active, position, updated_at'
export const PRESET_UNITS = ['month', 'project', 'one-off', 'hour', 'day', 'item']

export function cleanTemplate(b: any) {
  const out: Record<string, unknown> = {}
  if (typeof b?.name === 'string') out.name = b.name.trim().slice(0, 60)
  if (b?.language === 'en' || b?.language === 'ar') out.language = b.language
  if (typeof b?.body === 'string') out.body = b.body.trim().slice(0, 1000)
  if (typeof b?.is_default === 'boolean') out.is_default = b.is_default
  if (b?.position !== undefined && Number.isFinite(Number(b.position))) out.position = Math.round(Number(b.position))
  return out
}

export function cleanPreset(b: any) {
  const out: Record<string, unknown> = {}
  if (typeof b?.name === 'string') out.name = b.name.trim().slice(0, 80)
  if (typeof b?.description === 'string') out.description = b.description.trim().slice(0, 500) || null
  if (b?.unit_price !== undefined && b.unit_price !== '' && Number.isFinite(Number(b.unit_price))) out.unit_price = Math.max(0, Math.round(Number(b.unit_price) * 100) / 100)
  if (b?.quantity !== undefined && Number(b.quantity) > 0) out.quantity = Math.round(Number(b.quantity) * 100) / 100
  if (PRESET_UNITS.includes(b?.unit)) out.unit = b.unit
  if (typeof b?.active === 'boolean') out.active = b.active
  if (b?.position !== undefined && Number.isFinite(Number(b.position))) out.position = Math.round(Number(b.position))
  return out
}
