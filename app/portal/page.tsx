import { createClient } from '@/lib/supabase/server'
import { serviceRole } from '@/lib/apiAuth'
import { documentFileHref } from '@/lib/signableDocuments'
import { formatCurrency, formatDate, statusColor, statusLabel } from '@/lib/utils'
import Link from 'next/link'
import { FileText, FolderOpen, FileSignature, FileBarChart, ImageUp, ExternalLink, BarChart3, Download, ShieldCheck } from 'lucide-react'
import PortalQuoteActions from '@/components/portal/PortalQuoteActions'
import PortalContentActions from '@/components/portal/PortalContentActions'
import PortalRequests from '@/components/portal/PortalRequests'
import PackageTrackerView from '@/components/portal/PackageTrackerView'
import { PortalRecapSummary } from '@/components/portal/PortalRecapReels'
import AdResultsView from '@/components/portal/AdResultsView'
import PayNowButton from '@/components/portal/PayNowButton'
import ReferAFriend from '@/components/portal/ReferAFriend'

export const dynamic = 'force-dynamic'

export default async function PortalPage() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()

  // RLS scopes every query below to this client's own rows
  const reportStart = new Date(); reportStart.setDate(reportStart.getDate() - 29)
  const [{ data: clients }, { data: projects }, { data: invoices }, { data: quotations }, { data: files }, { data: documents }, { data: reports }, { data: contentItems }, { data: campaignMetrics }] =
    await Promise.all([
      supabase.from('portal_clients').select('*'),
      supabase.from('projects').select('*').order('created_at', { ascending: false }),
      supabase.from('invoices').select('*').order('issue_date', { ascending: false }).limit(10),
      supabase.from('quotations').select('*').order('issue_date', { ascending: false }).limit(10),
      supabase.from('files').select('*').order('created_at', { ascending: false }).limit(8),
      supabase.from('signable_documents').select('*, signatures:document_signatures(party, signed_at)').neq('status', 'cancelled').order('created_at', { ascending: false }).limit(50),
      supabase.from('client_reports').select('*').order('period', { ascending: false }).limit(12),
      supabase.from('portal_content_items').select('*').in('status', ['pending_client', 'client_approved', 'client_declined']).order('created_at', { ascending: false }).limit(10),
      supabase.from('campaign_metrics_daily').select('impressions, clicks, leads, conversions, spend').gte('metric_date', reportStart.toISOString().slice(0, 10)),
    ])

  // Signers live in document_recipients, which RLS keeps staff-only — read them for the
  // documents RLS already showed this client. Field-based documents mark a signer done via
  // recipients.signed_at; only old whole-document ones use document_signatures.
  const docIds = (documents ?? []).map((d: any) => d.id)
  const { data: docRecipients } = docIds.length
    ? await serviceRole().from('document_recipients').select('document_id, role, signed_at').in('document_id', docIds)
    : { data: [] as { document_id: string; role: string; signed_at: string | null }[] }
  const recipientsByDoc = new Map<string, { role: string; signed_at: string | null }[]>()
  for (const r of docRecipients ?? []) recipientsByDoc.set(r.document_id, [...(recipientsByDoc.get(r.document_id) ?? []), r])
  const clientStillToSign = (d: any) => {
    const recipients = recipientsByDoc.get(d.id)
    if (!recipients?.length) return !d.signatures?.some((s: any) => s.party === 'client')
    return recipients.some((r) => r.role === 'client' && !r.signed_at)
  }
  const openDocuments = (documents ?? []).filter((d: any) => d.status !== 'signed')
  // A document still in 'sent' with signers attached has no signature boxes yet — the agency
  // is still preparing it, so it isn't shown until there's something to sign.
  const inPreparation = (d: any) => d.status === 'sent' && !!recipientsByDoc.get(d.id)?.length
  const pendingDocuments = openDocuments.filter((d: any) => !inPreparation(d) && clientStillToSign(d))
  const hasClientSigner = (d: any) => {
    const recipients = recipientsByDoc.get(d.id)
    return !recipients?.length || recipients.some((r) => r.role === 'client')
  }
  const waitingOnAgency = openDocuments.filter((d: any) => !inPreparation(d) && hasClientSigner(d) && !clientStillToSign(d))
  const signedDocuments = (documents ?? []).filter((d: any) => d.status === 'signed')

  const companyName = clients?.[0]?.company_name ?? user?.email ?? 'there'
  const showResults = (clients?.[0] as { portal_show_ad_results?: boolean } | undefined)?.portal_show_ad_results !== false
  const openInvoices = (invoices ?? []).filter(i => ['sent', 'overdue', 'partially_paid'].includes(i.status))
  // Show quotes needing a decision, plus recently decided ones
  const portalQuotes = (quotations ?? []).filter(q => ['sent', 'draft', 'accepted', 'declined'].includes(q.status))
  const pendingQuotes = portalQuotes.filter(q => ['sent', 'draft'].includes(q.status))

  return (
    <div>
      <h1 className="text-3xl font-semibold text-ink" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>
        Welcome back, {companyName}
      </h1>
      <p className="text-sm text-taupe-600 mt-1 mb-6">Here&apos;s everything in motion with your brand.</p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

        {/* This month's package — hidden until a package is set up or something is delivered */}
        <div className="md:col-span-2 space-y-2">
          <PortalRecapSummary />
          <PackageTrackerView endpoint="/api/portal/package" variant="summary" hideWhenEmpty />
        </div>

        {/* Paid ads this month (the agency can hide this per client) */}
        {showResults && campaignMetrics && campaignMetrics.length > 0 && (
          <div className="md:col-span-2 space-y-2">
            <AdResultsView endpoint="/api/portal/ad-results" variant="summary" />
            <Link href="/portal/results" className="inline-flex items-center gap-1 text-sm text-brand-600 hover:underline px-1">
              <BarChart3 className="w-4 h-4" /> See full results
            </Link>
          </div>
        )}

        {/* Refer a friend — personal link + credit */}
        <ReferAFriend variant="card" />

        {/* Projects */}
        <div className="card p-5">
          <h2 className="text-lg font-semibold mb-4" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>Your projects</h2>
          {projects && projects.length > 0 ? (
            <div className="space-y-4">
              {projects.slice(0, 4).map((p: any) => (
                <div key={p.id}>
                  <div className="flex justify-between text-sm mb-1.5">
                    <span className="text-ink">{p.name}</span>
                    <span className={`badge ${statusColor(p.status)}`}>{statusLabel(p.status)}</span>
                  </div>
                  {p.description && <p className="text-xs text-taupe-600 line-clamp-1">{p.description}</p>}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-taupe-500 py-4">No active projects yet.</p>
          )}
        </div>

        {/* Quotations — approve / decline right here */}
        <div className="card p-5" style={pendingQuotes.length > 0 ? { borderColor: '#D98A8E' } : {}}>
          <h2 className="text-lg font-semibold mb-1" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>
            {pendingQuotes.length > 0 ? 'Awaiting your review' : 'Quotations'}
          </h2>
          {portalQuotes.length > 0 ? (
            <div className="divide-y divide-paper-200 mt-2">
              {portalQuotes.map((q: any) => (
                <div key={q.id} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-ink">{q.quote_number}</p>
                      <p className="text-xs text-taupe-600">{formatCurrency(q.total)}{q.expiry_date ? ` · valid until ${formatDate(q.expiry_date)}` : ''}</p>
                    </div>
                    {q.subject && <span className="text-xs text-taupe-500 text-right max-w-[45%] truncate">{q.subject}</span>}
                  </div>
                  <PortalQuoteActions quoteId={q.id} quoteStatus={q.status} />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-taupe-500 py-4">Nothing awaiting your review.</p>
          )}
        </div>

        {/* Invoices */}
        <div className="card p-5 md:col-span-2">
          <div className="flex items-baseline justify-between mb-4">
            <h2 className="text-lg font-semibold" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>Invoices</h2>
            <Link href="/portal/billing" className="text-xs text-brand-600 hover:underline">{openInvoices.length} open · Billing &amp; receipts</Link>
          </div>
          {invoices && invoices.length > 0 ? (
            <div className="divide-y divide-paper-200">
              {invoices.map((inv: any) => (
                <div key={inv.id} className="flex items-center justify-between py-3 gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{inv.invoice_number}</p>
                    <p className="text-xs text-taupe-600">
                      {formatCurrency(inv.total)}
                      {inv.status === 'partially_paid' ? ` · ${formatCurrency(inv.total - (inv.amount_paid ?? 0))} remaining` : ''}
                      {inv.due_date && ['sent', 'overdue', 'partially_paid'].includes(inv.status) ? ` · due ${formatDate(inv.due_date)}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className={`badge ${statusColor(inv.status)} hidden sm:inline-flex`}>{statusLabel(inv.status)}</span>
                    {['sent', 'overdue', 'partially_paid'].includes(inv.status) && Number(inv.total) - Number(inv.amount_paid ?? 0) > 0 && (
                      <PayNowButton invoiceId={inv.id} label="Pay" />
                    )}
                    <a href={`/invoice/${inv.id}`} target="_blank" rel="noopener noreferrer"
                      className="w-7 h-7 flex items-center justify-center rounded text-taupe-500 hover:text-brand-600 hover:bg-brand-50 transition-colors" title="View invoice">
                      <FileText className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-taupe-500 py-4">No invoices yet.</p>
          )}
        </div>

        {/* Files */}
        <div className="card p-5 md:col-span-2">
          <h2 className="text-lg font-semibold mb-4" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>Files &amp; deliverables</h2>
          {files && files.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {files.map((f: any) => (
                <a key={f.id} href={f.storage_path ? `/api/files/${f.id}/download` : f.drive_url ?? '#'} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-2 bg-paper-100 border border-sand-300 rounded-lg px-3 py-2 text-xs text-umber-700 hover:border-brand-300 transition-colors">
                  <FolderOpen className="w-3.5 h-3.5" />
                  {f.name}
                </a>
              ))}
            </div>
          ) : (
            <p className="text-sm text-taupe-500 py-4">No files shared yet.</p>
          )}
        </div>

        {/* Monthly Impact Reports */}
        {reports && reports.length > 0 && (
          <div className="card p-5 md:col-span-2">
            <h2 className="text-lg font-semibold mb-4 flex items-center gap-2" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>
              <FileBarChart className="w-4 h-4 text-brand-600" /> Monthly Reports
            </h2>
            <div className="flex flex-wrap gap-2">
              {reports.map((r: any) => (
                <a key={r.id} href={r.pdf_url} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-2 bg-paper-100 border border-sand-300 rounded-lg px-3 py-2 text-xs text-umber-700 hover:border-brand-300 transition-colors">
                  <FileBarChart className="w-3.5 h-3.5" />
                  {new Date(`${r.period}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Content awaiting your review */}
        {contentItems && contentItems.length > 0 && (
          <div className="card p-5 md:col-span-2" style={contentItems.some((c: any) => c.status === 'pending_client') ? { borderColor: '#D98A8E' } : {}}>
            <h2 className="text-lg font-semibold mb-1 flex items-center gap-2" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>
              <ImageUp className="w-4 h-4 text-brand-600" /> Content review
            </h2>
            <div className="divide-y divide-paper-200 mt-2">
              {contentItems.map((c: any) => (
                <div key={c.id} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-ink">{c.title}</p>
                      {c.description && <p className="text-xs text-taupe-600 mt-0.5">{c.description}</p>}
                    </div>
                    <Link href={`/portal/content/${c.id}`} className="text-xs text-brand-600 hover:underline inline-flex items-center gap-1 flex-shrink-0">
                      <ExternalLink className="w-3 h-3" /> Open &amp; comment
                    </Link>
                  </div>
                  <PortalContentActions itemId={c.id} itemStatus={c.status} />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Documents needing your signature */}
        {pendingDocuments.length > 0 && (
          <div className="card p-5 md:col-span-2" style={{ borderColor: '#D98A8E' }}>
            <h2 className="text-lg font-semibold mb-4 flex items-center gap-2" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>
              <FileSignature className="w-4 h-4 text-brand-600" /> Documents awaiting your signature
            </h2>
            <div className="divide-y divide-paper-200">
              {pendingDocuments.map((doc: any) => (
                <div key={doc.id} className="flex items-center justify-between py-3 gap-3">
                  <span className="text-sm font-medium text-ink">{doc.title}</span>
                  <Link href={`/documents/${doc.id}`} className="btn-primary btn-sm flex-shrink-0">Review &amp; Sign</Link>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Contracts & signed documents */}
        {(signedDocuments.length > 0 || waitingOnAgency.length > 0) && (
          <div className="card p-5 md:col-span-2">
            <h2 className="text-lg font-semibold mb-4 flex items-center gap-2" style={{ fontFamily: 'var(--font-cormorant), Georgia, serif' }}>
              <FileSignature className="w-4 h-4 text-brand-600" /> Contracts &amp; signed documents
            </h2>
            <div className="divide-y divide-paper-200">
              {waitingOnAgency.map((doc: any) => (
                <div key={doc.id} className="flex items-center justify-between py-3 gap-3 flex-wrap">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{doc.title}</p>
                    <p className="text-xs text-taupe-500">You&apos;ve signed — waiting for Mesh Media to countersign</p>
                  </div>
                  <Link href={`/documents/${doc.id}`} className="btn-secondary btn-sm flex-shrink-0">View</Link>
                </div>
              ))}
              {signedDocuments.map((doc: any) => (
                <div key={doc.id} className="flex items-center justify-between py-3 gap-3 flex-wrap">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{doc.title}</p>
                    <p className="text-xs text-taupe-500">Fully signed{doc.updated_at ? ` · ${formatDate(doc.updated_at)}` : ''}</p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {doc.completion_certificate_url && (
                      <a href={documentFileHref(doc.id, 'certificate')} target="_blank" rel="noreferrer" className="btn-ghost btn-sm" title="Certificate of Completion">
                        <ShieldCheck className="w-3.5 h-3.5" /> Certificate
                      </a>
                    )}
                    <a href={documentFileHref(doc.id, doc.merged_file_url ? 'signed' : 'original')} target="_blank" rel="noreferrer" className="btn-secondary btn-sm">
                      <Download className="w-3.5 h-3.5" /> Signed PDF
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Requests inbox */}
        <div className="md:col-span-2">
          <PortalRequests />
        </div>
      </div>
    </div>
  )
}
