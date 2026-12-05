'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, MessageCircle, Package, Plus, Trash2, Save, Loader2, Star } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { formatCurrency, cn } from '@/lib/utils'
import { fillTemplate, type WaTemplate } from '@/lib/salesContact'
import { loadTemplates } from '@/components/crm/SalesSpeed'

type Preset = { id: string; name: string; description: string | null; unit_price: number; quantity: number; unit: string; active: boolean; position: number }

const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }
const UNITS = ['month', 'project', 'one-off', 'hour', 'day', 'item']
const SAMPLE = { contact_name: 'Sara Ahmed', company_name: 'Bloom Café', campaign: 'Café launch — Dec', ad: 'Reel 1', my_name: 'Huzaifa' }
const PLACEHOLDERS = [
  ['{first_name}', 'Lead’s first name'], ['{company}', 'Their company'], ['{my_name}', 'Your first name'],
  ['{agency}', 'Mesh Media'], ['{campaign}', 'Ad campaign name*'], ['{ad}', 'Ad name*'],
]

/** Settings → Sales: WhatsApp greeting templates + the price list for proposals. */
export default function SalesSettingsPage() {
  return (
    <div className="max-w-4xl">
      <div className="page-header">
        <div className="flex items-center gap-3">
          <Link href="/settings" className="text-taupe-500 hover:text-umber-700" aria-label="Back to settings"><ArrowLeft className="w-4 h-4" /></Link>
          <div>
            <h1>Sales</h1>
            <p className="text-taupe-600 text-sm mt-0.5">WhatsApp greetings and the packages used for one-tap proposals</p>
          </div>
        </div>
      </div>
      <div className="space-y-6">
        <Templates />
        <Presets />
      </div>
    </div>
  )
}

/* ───────────── WhatsApp templates ───────────── */

function Templates() {
  const toast = useToast()
  const [list, setList] = useState<WaTemplate[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/sales/whatsapp-templates')
    const d = await res.json().catch(() => [])
    if (!res.ok) { setError(d.error ?? 'Could not load templates'); setList([]); return }
    setError(null); setList(d)
    loadTemplates(true)
  }, [])
  useEffect(() => { load() }, [load])

  const save = async (t: Partial<WaTemplate> & { id?: string }) => {
    setBusy(t.id ?? 'new')
    const res = await fetch(t.id ? `/api/sales/whatsapp-templates/${t.id}` : '/api/sales/whatsapp-templates', {
      method: t.id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(t),
    })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { toast.error(d.error ?? 'Could not save'); return false }
    toast.success('Saved'); load(); return true
  }
  const remove = async (t: WaTemplate) => {
    if (!confirm(`Delete “${t.name}”?`)) return
    setBusy(t.id)
    const res = await fetch(`/api/sales/whatsapp-templates/${t.id}`, { method: 'DELETE' })
    setBusy(null)
    if (!res.ok) { toast.error((await res.json().catch(() => ({}))).error ?? 'Could not delete'); return }
    load()
  }

  return (
    <section className="card p-5 lg:p-6">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 text-white" style={{ background: '#1F8F4E' }}><MessageCircle className="w-4.5 h-4.5" /></div>
        <div className="flex-1">
          <h2 className="text-2xl text-ink" style={DISPLAY}>WhatsApp greetings</h2>
          <p className="text-sm text-taupe-500">The WhatsApp button on every lead opens the chat with one of these ready to send. The starred one per language is used by the phone alert’s WhatsApp button; Arabic is picked automatically when the lead’s name is in Arabic.</p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {PLACEHOLDERS.map(([k, v]) => <span key={k} className="badge normal-case bg-paper-200 text-umber-700" title={v}><code>{k}</code>&nbsp;· {v}</span>)}
      </div>
      <p className="text-xs text-taupe-500 mt-1.5">*Campaign and ad names are what you called them in Ads Manager — only use them if they read well to a customer.</p>

      {error && <p className="text-sm mt-3" style={{ color: 'var(--danger)' }}>{error}</p>}
      <div className="mt-5 space-y-4">
        {!list ? (
          <div className="space-y-3 animate-pulse">{[1, 2].map((i) => <div key={i} className="h-36 rounded-xl bg-paper-100" />)}</div>
        ) : (
          <>
            {list.map((t) => <TemplateEditor key={t.id} t={t} busy={busy === t.id} onSave={save} onDelete={() => remove(t)} />)}
            {list.length === 0 && <p className="text-sm text-taupe-500">No templates yet — add your first greeting below.</p>}
            <TemplateEditor key={`new-${list.length}`} busy={busy === 'new'} onSave={save} />
          </>
        )}
      </div>
    </section>
  )
}

function TemplateEditor({ t, busy, onSave, onDelete }: { t?: WaTemplate; busy: boolean; onSave: (t: any) => Promise<boolean>; onDelete?: () => void }) {
  const [name, setName] = useState(t?.name ?? '')
  const [language, setLanguage] = useState<'en' | 'ar'>(t?.language ?? 'en')
  const [body, setBody] = useState(t?.body ?? '')
  const isNew = !t
  const dirty = !t || name !== t.name || language !== t.language || body !== t.body
  const ar = language === 'ar'
  return (
    <div className={cn('rounded-xl border p-4', isNew ? 'border-dashed border-sand-300 bg-paper-50' : 'border-sand-300 bg-white')}>
      <div className="flex flex-wrap items-center gap-2">
        <input className="input !w-auto flex-1 min-w-[160px]" placeholder={isNew ? 'New template name' : 'Name'} value={name} onChange={(e) => setName(e.target.value)} />
        <select className="input !w-auto" value={language} onChange={(e) => setLanguage(e.target.value as 'en' | 'ar')} aria-label="Language">
          <option value="en">English</option>
          <option value="ar">العربية</option>
        </select>
        {t && (
          <button onClick={() => onSave({ id: t.id, is_default: !t.is_default })} disabled={busy}
            className={cn('btn-ghost btn-sm', t.is_default && '!text-brand-600')} title={t.is_default ? 'Default for this language' : 'Make default for this language'}>
            <Star className={cn('w-4 h-4', t.is_default && 'fill-current')} /> {t.is_default ? 'Default' : 'Make default'}
          </button>
        )}
      </div>
      <div className="grid gap-3 mt-3 md:grid-cols-2">
        <textarea className="input min-h-[110px]" dir={ar ? 'rtl' : undefined} placeholder={ar ? 'مرحباً {first_name}…' : 'Hi {first_name}, this is {my_name} from {agency}…'}
          value={body} onChange={(e) => setBody(e.target.value)} />
        <div className="rounded-xl p-3 text-sm whitespace-pre-line" dir={ar ? 'rtl' : undefined} style={{ background: 'rgba(31,143,78,0.10)' }}>
          <p className="text-[10px] uppercase tracking-widest text-taupe-500 mb-1" dir="ltr">Preview</p>
          <p className="text-ink">{body ? fillTemplate(body, SAMPLE) : '—'}</p>
        </div>
      </div>
      <div className="flex justify-end gap-2 mt-3">
        {onDelete && <button className="btn-ghost btn-sm !text-red-700" onClick={onDelete} disabled={busy}><Trash2 className="w-3.5 h-3.5" /> Delete</button>}
        <button className="btn-primary btn-sm" disabled={busy || !dirty || !name.trim() || !body.trim()}
          onClick={async () => { const ok = await onSave({ ...(t ? { id: t.id } : {}), name, language, body }); if (ok && isNew) { setName(''); setBody('') } }}>
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : isNew ? <Plus className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />} {isNew ? 'Add template' : 'Save'}
        </button>
      </div>
    </div>
  )
}

/* ───────────── price list ───────────── */

function Presets() {
  const toast = useToast()
  const [list, setList] = useState<Preset[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/sales/presets?all=1')
    const d = await res.json().catch(() => [])
    if (!res.ok) { setError(d.error ?? 'Could not load the price list'); setList([]); return }
    setError(null); setList(d)
  }, [])
  useEffect(() => { load() }, [load])

  const save = async (p: Partial<Preset> & { id?: string }) => {
    setBusy(p.id ?? 'new')
    const res = await fetch(p.id ? `/api/sales/presets/${p.id}` : '/api/sales/presets', {
      method: p.id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p),
    })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { toast.error(d.error ?? 'Could not save'); return false }
    toast.success('Saved'); load(); return true
  }
  const remove = async (p: Preset) => {
    if (!confirm(`Delete “${p.name}” from the price list? Quotations already made keep their lines.`)) return
    setBusy(p.id)
    const res = await fetch(`/api/sales/presets/${p.id}`, { method: 'DELETE' })
    setBusy(null)
    if (!res.ok) { toast.error((await res.json().catch(() => ({}))).error ?? 'Could not delete'); return }
    load()
  }

  return (
    <section className="card p-5 lg:p-6">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 bg-brand-50 rounded-lg flex items-center justify-center flex-shrink-0"><Package className="w-4.5 h-4.5 text-brand-600" /></div>
        <div className="flex-1">
          <h2 className="text-2xl text-ink" style={DISPLAY}>Price list</h2>
          <p className="text-sm text-taupe-500">Packages and services you quote often. “Create proposal” on a lead turns the ones you tick into a draft quotation. The line text is what the client sees.</p>
        </div>
      </div>
      {error && <p className="text-sm mt-3" style={{ color: 'var(--danger)' }}>{error}</p>}
      <div className="mt-5 space-y-3">
        {!list ? (
          <div className="space-y-2 animate-pulse">{[1, 2, 3].map((i) => <div key={i} className="h-16 rounded-xl bg-paper-100" />)}</div>
        ) : (
          <>
            {list.map((p) => <PresetEditor key={p.id} p={p} busy={busy === p.id} onSave={save} onDelete={() => remove(p)} />)}
            {list.length === 0 && <p className="text-sm text-taupe-500">Nothing in the price list yet.</p>}
            <PresetEditor key={`new-${list.length}`} busy={busy === 'new'} onSave={save} />
          </>
        )}
      </div>
    </section>
  )
}

function PresetEditor({ p, busy, onSave, onDelete }: { p?: Preset; busy: boolean; onSave: (p: any) => Promise<boolean>; onDelete?: () => void }) {
  const [name, setName] = useState(p?.name ?? '')
  const [description, setDescription] = useState(p?.description ?? '')
  const [price, setPrice] = useState(p ? String(p.unit_price) : '')
  const [unit, setUnit] = useState(p?.unit ?? 'month')
  const isNew = !p
  const dirty = !p || name !== p.name || description !== (p.description ?? '') || Number(price) !== Number(p.unit_price) || unit !== p.unit
  return (
    <div className={cn('rounded-xl border p-3 sm:p-4', isNew ? 'border-dashed border-sand-300 bg-paper-50' : 'border-sand-300 bg-white', p && !p.active && 'opacity-60')}>
      <div className="grid gap-2 sm:grid-cols-[1.1fr_1.6fr_130px_120px]">
        <input className="input" placeholder={isNew ? 'New package, e.g. Social media package' : 'Name'} value={name} onChange={(e) => setName(e.target.value)} />
        <input className="input" placeholder="Quotation line, e.g. 40 short + 2 long videos per month" value={description} onChange={(e) => setDescription(e.target.value)} />
        <input className="input text-right tabular-nums" inputMode="decimal" placeholder="AED" value={price} onChange={(e) => setPrice(e.target.value)} aria-label="Price in AED" />
        <select className="input" value={unit} onChange={(e) => setUnit(e.target.value)} aria-label="Per">
          {UNITS.map((u) => <option key={u} value={u}>per {u}</option>)}
        </select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5">
        <p className="text-xs text-taupe-500 tabular-nums">{price ? `${formatCurrency(Number(price) || 0)} / ${unit}` : ' '}</p>
        <div className="flex items-center gap-2">
          {p && (
            <label className="flex items-center gap-1.5 text-xs text-umber-700">
              <input type="checkbox" checked={p.active} disabled={busy} onChange={(e) => onSave({ id: p.id, active: e.target.checked })} className="accent-[#6E1318]" /> Offered
            </label>
          )}
          {onDelete && <button className="btn-ghost btn-sm !text-red-700" onClick={onDelete} disabled={busy}><Trash2 className="w-3.5 h-3.5" /></button>}
          <button className="btn-primary btn-sm" disabled={busy || !dirty || !name.trim() || price === ''}
            onClick={async () => {
              const ok = await onSave({ ...(p ? { id: p.id } : {}), name, description, unit_price: Number(price) || 0, unit })
              if (ok && isNew) { setName(''); setDescription(''); setPrice('') }
            }}>
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : isNew ? <Plus className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />} {isNew ? 'Add' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}
