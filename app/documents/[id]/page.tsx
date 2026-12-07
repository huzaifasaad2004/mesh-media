'use client'

import { useEffect, useState, useMemo } from 'react'
import { useParams, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft, Download, ShieldCheck, CheckCircle2, Circle } from 'lucide-react'
import SignaturePad from '@/components/esign/SignaturePad'
import PdfPageCanvas from '@/components/esign/PdfPageCanvas'
import Modal from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { formatDate, statusColor, statusLabel } from '@/lib/utils'
import { documentFileHref } from '@/lib/documentFileLinks'

const STAFF_ROLES = ['owner', 'admin', 'manager', 'member', 'viewer']
const PALETTE = ['#6E1318', '#4A5A6E', '#B8801F', '#4F7A4A', '#7A4A6E', '#2A6E6E']

export default function DocumentSignerPage() {
  const { id } = useParams<{ id: string }>()
  const searchParams = useSearchParams()
  const token = searchParams.get('token')
  const [me, setMe] = useState<{ role: string; full_name: string | null; email?: string } | null>(null)
  const [doc, setDoc] = useState<any>(null)
  const [viewerRecipient, setViewerRecipient] = useState<any>(null) // the recipient this visitor signs as (decided server-side)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [page, setPage] = useState(1)
  const [numPages, setNumPages] = useState(1)
  const [renderSize, setRenderSize] = useState({ width: 0, height: 0 })
  const [activeField, setActiveField] = useState<any>(null)
  const [fieldSubmitting, setFieldSubmitting] = useState(false)
  const toast = useToast()

  const colorFor = useMemo(() => {
    const map = new Map<string, string>()
    ;(doc?.recipients ?? []).forEach((r: any, i: number) => map.set(r.id, PALETTE[i % PALETTE.length]))
    return (rid: string) => map.get(rid) ?? '#6E1318'
  }, [doc])

  const load = async () => {
    try {
      if (token) {
        const docRes = await fetch(`/api/documents/${id}/public?token=${token}`)
        const docData = await docRes.json()
        if (!docRes.ok) throw new Error(docData.error ?? 'Failed to load document')
        setDoc(docData)
        setViewerRecipient(docData.viewer)
      } else {
        const [meRes, docRes] = await Promise.all([fetch('/api/profiles/me'), fetch(`/api/documents/${id}`)])
        const meData = await meRes.json().catch(() => null)
        const docData = await docRes.json()
        if (!docRes.ok) throw new Error(docData.error ?? 'Failed to load document')
        setMe(meRes.ok ? meData : null)
        setDoc(docData)
        setViewerRecipient(docData.viewer ?? null)
      }
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [id, token]) // eslint-disable-line react-hooks/exhaustive-deps

  const submitFieldValue = async (value: string) => {
    if (!activeField) return
    setFieldSubmitting(true)
    const res = await fetch(`/api/documents/${id}/fields/${activeField.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value, token: token || undefined }),
    })
    const d = await res.json()
    setFieldSubmitting(false)
    if (res.ok) {
      toast.success(d.status === 'signed' ? 'All fields complete — document signed!' : 'Field saved')
      if (d.mergeError) toast.error(`Field saved, but the final merged PDF failed to generate: ${d.mergeError}`)
      setActiveField(null)
      load()
    } else toast.error(d.error ?? 'Failed to save field')
  }

  if (loading) return <div className="min-h-screen flex items-center justify-center text-gray-400 text-sm">Loading document…</div>
  if (error || !doc) return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="text-center">
        <p className="text-sm" style={{ color: 'var(--danger, #B23A2E)' }}>{error || 'Document not found'}</p>
        {!token && <Link href="/login" className="text-brand-600 text-sm hover:underline mt-2 inline-block">Sign in</Link>}
      </div>
    </div>
  )

  const isStaff = me ? STAFF_ROLES.includes(me.role) : false
  const backHref = token ? null : isStaff ? '/documents' : '/portal'
  const hasFields = (doc.fields?.length ?? 0) > 0

  if (!hasFields) return (
    <LegacySignerView doc={doc} me={me} isStaff={isStaff} backHref={backHref ?? '/documents'} onSigned={load} />
  )

  // Whoever is looking at this page "is" one specific recipient: the token
  // holder if via a personal link, otherwise the server's pick for the
  // logged-in user (email match, else staff → agency, client → client).
  const myRecipient = viewerRecipient ? doc.recipients?.find((r: any) => r.id === viewerRecipient.id) : null

  const pageFields = (doc.fields ?? []).filter((f: any) => f.page_number === page)
  const filledCount = (doc.fields ?? []).filter((f: any) => f.value).length
  const canFill = (f: any) => f.recipient_id === myRecipient?.id && !f.value
  const myOpenFields = (doc.fields ?? []).filter(canFill)
  const myOpenPages = Array.from(new Set<number>(myOpenFields.map((f: any) => f.page_number))).sort((a, b) => a - b)
  const myFieldCount = (doc.fields ?? []).filter((f: any) => f.recipient_id === myRecipient?.id).length
  const fileHref = (version: 'original' | 'signed' | 'certificate' = 'original') => documentFileHref(id, version, token)

  return (
    <div className="min-h-screen bg-paper-0">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6">
        {backHref && (
          <Link href={backHref} className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700 mb-4">
            <ArrowLeft className="w-4 h-4" /> Back
          </Link>
        )}

        <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
          <div>
            <h1 className="text-2xl font-display" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>{doc.title}</h1>
            <p className="text-sm text-gray-500 mt-0.5">{filledCount} / {(doc.fields ?? []).length} fields complete</p>
          </div>
          <div className="flex items-center gap-2">
            {doc.completion_certificate_url && (
              <a href={fileHref('certificate')} target="_blank" rel="noreferrer" className="btn-secondary btn-sm">
                <ShieldCheck className="w-3.5 h-3.5" /> Certificate
              </a>
            )}
            {doc.merged_file_url && (
              <a href={fileHref('signed')} target="_blank" rel="noreferrer" className="btn-secondary btn-sm">
                <Download className="w-3.5 h-3.5" /> Signed PDF
              </a>
            )}
            <span className={`badge ${statusColor(doc.status)}`}>{statusLabel(doc.status)}</span>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 mb-4">
          {(doc.recipients ?? []).map((r: any) => (
            <span key={r.id} className="text-xs px-2.5 py-1 rounded-full flex items-center gap-1.5" style={{ background: `${colorFor(r.id)}14`, color: colorFor(r.id) }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: colorFor(r.id) }} />
              {r.name} {r.signed_at ? '✓ signed' : '· pending'}
            </span>
          ))}
        </div>

        {doc.status !== 'signed' && doc.status !== 'cancelled' && (
          <div className="mb-4 rounded-lg border px-4 py-3 text-sm" style={myOpenFields.length ? { borderColor: '#D98A8E', background: '#6E131808' } : { borderColor: 'var(--sand-300, #E5DDD0)' }}>
            {myOpenFields.length > 0 ? (
              <>
                <p className="font-medium text-ink">
                  {myRecipient?.name ? `${myRecipient.name}, you` : 'You'} have {myOpenFields.length} {myOpenFields.length === 1 ? 'box' : 'boxes'} to fill
                  {numPages > 1 && ` — on page ${myOpenPages.join(', ')}`}.
                </p>
                <p className="text-taupe-600 mt-0.5">Tap each highlighted box that says &ldquo;Click to add&rdquo;. Everything saves as you go.</p>
                {numPages > 1 && !myOpenPages.includes(page) && (
                  <button className="btn-primary btn-sm mt-2" onClick={() => setPage(myOpenPages[0])}>Go to page {myOpenPages[0]}</button>
                )}
              </>
            ) : myRecipient && myFieldCount > 0 ? (
              <p className="text-taupe-600">You&apos;ve completed your part — thank you. Everyone will get the signed copy by email once all parties have signed.</p>
            ) : (
              <p className="text-taupe-600">
                There&apos;s nothing for you to sign on this document{myRecipient ? '' : ' with this account'}.
                {!token && !isStaff && ' If you were asked to sign, use the personal link in the email you received.'}
              </p>
            )}
          </div>
        )}

        {numPages > 1 && (
          <div className="flex items-center gap-2 text-xs mb-3">
            <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="btn-secondary btn-sm">Prev</button>
            <span>Page {page} / {numPages}</span>
            <button onClick={() => setPage((p) => Math.min(numPages, p + 1))} disabled={page === numPages} className="btn-secondary btn-sm">Next</button>
          </div>
        )}

        <div className="relative inline-block max-w-full">
          <PdfPageCanvas fileUrl={fileHref()} pageNumber={page} width={700} onDocumentLoad={setNumPages} onPageRender={setRenderSize}>
            {pageFields.map((f: any) => {
              const style = {
                left: f.x * renderSize.width, top: f.y * renderSize.height,
                width: f.width * renderSize.width, height: f.height * renderSize.height,
              }
              const color = colorFor(f.recipient_id)
              if (f.value) {
                return (
                  <div key={f.id} className="absolute flex items-center justify-center rounded border-2 bg-white/90 overflow-hidden" style={{ ...style, borderColor: color }}>
                    {f.field_type === 'signature'
                      ? <img src={f.value} alt="" className="max-h-full max-w-full object-contain" />
                      : <span className="text-xs font-medium truncate px-1" style={{ fontFamily: f.field_type === 'name' ? 'var(--font-cormorant), Georgia, serif' : undefined }}>{f.value}</span>}
                  </div>
                )
              }
              return (
                <button
                  key={f.id}
                  disabled={!canFill(f)}
                  onClick={() => setActiveField(f)}
                  className="absolute flex items-center justify-center rounded border-2 border-dashed text-[10px] font-medium disabled:cursor-not-allowed"
                  style={{ ...style, borderColor: color, color, background: canFill(f) ? `${color}14` : 'transparent' }}
                >
                  {canFill(f) ? `Click to add ${f.field_type}` : `${f.field_type} pending`}
                </button>
              )
            })}
          </PdfPageCanvas>
        </div>

        <Modal isOpen={!!activeField} onClose={() => setActiveField(null)} title={activeField ? `Fill ${activeField.field_type} field` : ''}>
          {activeField?.field_type === 'signature' ? (
            <SignaturePad
              defaultName={myRecipient?.name ?? me?.full_name ?? ''}
              submitting={fieldSubmitting}
              submitLabel="Save signature"
              onSubmit={(payload) => submitFieldValue(payload.dataUrl ?? payload.name)}
            />
          ) : activeField ? (
            <FieldTextInput
              fieldType={activeField.field_type}
              defaultValue={activeField.field_type === 'date' ? new Date().toISOString().slice(0, 10) : (myRecipient?.name ?? me?.full_name ?? '')}
              submitting={fieldSubmitting}
              onSubmit={submitFieldValue}
            />
          ) : null}
        </Modal>
      </div>
    </div>
  )
}

// Old whole-document signature flow, kept as-is for documents created before
// field placement existed (no document_fields rows) — /api/documents/[id]/sign unchanged.
function LegacySignerView({ doc, me, isStaff, backHref, onSigned }: {
  doc: any; me: { role: string; full_name: string | null } | null; isStaff: boolean; backHref: string; onSigned: () => void
}) {
  const { id } = useParams<{ id: string }>()
  const [signingParty, setSigningParty] = useState<'agency' | 'client' | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [live, setLive] = useState<{ name: string; dataUrl: string | null }>({ name: '', dataUrl: null })
  const toast = useToast()

  const submitSignature = async (party: 'agency' | 'client', payload: { name: string; dataUrl: string | null }) => {
    setSubmitting(true)
    const res = await fetch(`/api/documents/${id}/sign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ party, signer_name: payload.name, signature_data: payload.dataUrl }),
    })
    const d = await res.json()
    setSubmitting(false)
    if (res.ok) { toast.success('Signed successfully'); setSigningParty(null); onSigned() }
    else toast.error(d.error ?? 'Failed to sign')
  }

  const agencySig = doc.signatures?.find((s: any) => s.party === 'agency')
  const clientSig = doc.signatures?.find((s: any) => s.party === 'client')
  const canSignAgency = isStaff && !agencySig
  const canSignClient = me && !isStaff && !clientSig

  return (
    <div className="min-h-screen bg-paper-0">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6">
        <Link href={backHref} className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700 mb-4">
          <ArrowLeft className="w-4 h-4" /> Back
        </Link>

        <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
          <div>
            <h1 className="text-2xl font-display" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>{doc.title}</h1>
            <p className="text-sm text-gray-500 mt-0.5">{doc.client?.company_name}</p>
          </div>
          <span className={`badge ${statusColor(doc.status)}`}>{statusLabel(doc.status)}</span>
        </div>

        <div className="card overflow-hidden mb-5 relative" style={{ height: 600 }}>
          <iframe src={documentFileHref(id)} title={doc.title} className="w-full h-full border-0" />
          <div className="absolute left-0 right-0 bottom-0 grid grid-cols-2 border-t border-sand-300 bg-white/95 backdrop-blur-sm text-xs">
            <div className="px-3 py-2 border-r border-sand-200">
              <p className="text-[10px] uppercase tracking-wider text-taupe-500 mb-1">Agency signs here</p>
              {agencySig ? (
                <div className="flex items-center gap-2">
                  {agencySig.signature_data && <img src={agencySig.signature_data} alt="" className="h-8" />}
                  <span className="text-umber-700 font-medium" style={agencySig.signature_data ? {} : { fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 16 }}>{agencySig.signer_name}</span>
                </div>
              ) : signingParty === 'agency' && (live.name || live.dataUrl) ? (
                <div className="flex items-center gap-2 opacity-60">
                  {live.dataUrl && <img src={live.dataUrl} alt="" className="h-8" />}
                  <span className="text-umber-700" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 16 }}>{live.name}</span>
                </div>
              ) : (
                <span className="text-taupe-400">Unsigned</span>
              )}
            </div>
            <div className="px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-taupe-500 mb-1">Client signs here</p>
              {clientSig ? (
                <div className="flex items-center gap-2">
                  {clientSig.signature_data && <img src={clientSig.signature_data} alt="" className="h-8" />}
                  <span className="text-umber-700 font-medium" style={clientSig.signature_data ? {} : { fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 16 }}>{clientSig.signer_name}</span>
                </div>
              ) : signingParty === 'client' && (live.name || live.dataUrl) ? (
                <div className="flex items-center gap-2 opacity-60">
                  {live.dataUrl && <img src={live.dataUrl} alt="" className="h-8" />}
                  <span className="text-umber-700" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif', fontSize: 16 }}>{live.name}</span>
                </div>
              ) : (
                <span className="text-taupe-400">Unsigned</span>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5">
          <div className="card p-4">
            <div className="flex items-center gap-2 mb-2">
              {agencySig ? <CheckCircle2 className="w-4 h-4 text-green-600" /> : <Circle className="w-4 h-4 text-gray-300" />}
              <span className="font-semibold text-sm">Agency</span>
            </div>
            {agencySig ? (
              <div>
                {agencySig.signature_data && <img src={agencySig.signature_data} alt="Agency signature" className="h-12 mb-1" />}
                <p className="text-xs text-gray-500">Signed by {agencySig.signer_name} · {formatDate(agencySig.signed_at)}</p>
              </div>
            ) : canSignAgency ? (
              <button className="btn-primary btn-sm" onClick={() => { setSigningParty('agency'); setLive({ name: '', dataUrl: null }) }}>Sign as Agency</button>
            ) : (
              <p className="text-xs text-gray-400">Awaiting signature</p>
            )}
          </div>

          <div className="card p-4">
            <div className="flex items-center gap-2 mb-2">
              {clientSig ? <CheckCircle2 className="w-4 h-4 text-green-600" /> : <Circle className="w-4 h-4 text-gray-300" />}
              <span className="font-semibold text-sm">Client</span>
            </div>
            {clientSig ? (
              <div>
                {clientSig.signature_data && <img src={clientSig.signature_data} alt="Client signature" className="h-12 mb-1" />}
                <p className="text-xs text-gray-500">Signed by {clientSig.signer_name} · {formatDate(clientSig.signed_at)}</p>
              </div>
            ) : canSignClient ? (
              <button className="btn-primary btn-sm" onClick={() => { setSigningParty('client'); setLive({ name: '', dataUrl: null }) }}>Sign as Client</button>
            ) : (
              <p className="text-xs text-gray-400">Awaiting signature</p>
            )}
          </div>
        </div>

        {signingParty && (
          <div className="card p-5">
            <h3 className="mb-3">Sign as {signingParty === 'agency' ? 'Agency' : 'Client'}</h3>
            <p className="text-xs text-taupe-500 mb-3">
              Watch the {signingParty === 'agency' ? 'left' : 'right'} side of the document preview above — that&apos;s exactly where this signature will be stamped.
            </p>
            <SignaturePad
              defaultName={me?.full_name ?? ''}
              submitting={submitting}
              onSubmit={(payload) => submitSignature(signingParty, payload)}
              onLiveChange={setLive}
              submitLabel="Confirm Signature"
            />
            <button className="btn-ghost btn-sm mt-2" onClick={() => { setSigningParty(null); setLive({ name: '', dataUrl: null }) }}>Cancel</button>
          </div>
        )}
      </div>
    </div>
  )
}

function FieldTextInput({ fieldType, defaultValue, submitting, onSubmit }: {
  fieldType: 'name' | 'date'
  defaultValue: string
  submitting: boolean
  onSubmit: (value: string) => void
}) {
  const [value, setValue] = useState(defaultValue)
  return (
    <div className="space-y-3">
      <input
        type={fieldType === 'date' ? 'date' : 'text'}
        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={fieldType === 'name' ? 'Full name' : undefined}
      />
      <button className="btn-primary w-full justify-center" disabled={!value.trim() || submitting} onClick={() => onSubmit(value.trim())}>
        Save
      </button>
    </div>
  )
}
