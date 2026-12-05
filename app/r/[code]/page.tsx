import type { Metadata } from 'next'
import { serviceRole } from '@/lib/apiAuth'
import { CODE_RE, referrerForCode } from '@/lib/referrals'
import { COMPANY } from '@/lib/company'
import ReferralForm from '@/components/growth/ReferralForm'

// PUBLIC page (middleware: /r/ is a public path). Reads only the referring
// company's name for the code — nothing else about any client.
export const dynamic = 'force-dynamic'
export const metadata: Metadata = {
  title: 'You’ve been referred to Mesh Media',
  description: 'Content, social media and campaigns that grow your brand — Abu Dhabi.',
  robots: { index: false, follow: false },
}

const DISPLAY = { fontFamily: 'var(--font-cormorant), Georgia, serif' }

export default async function ReferralLanding({ params }: { params: { code: string } }) {
  const code = String(params.code ?? '').toUpperCase()
  const ref = CODE_RE.test(code) ? await referrerForCode(serviceRole(), code).catch(() => null) : null

  return (
    <main className="min-h-screen bg-paper-0">
      <div className="relative overflow-hidden text-[#FBF3E8]" style={{ background: 'linear-gradient(135deg, #3B1C14 0%, #5A0F15 45%, #7A1820 100%)' }}>
        <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(circle at 85% 0%, rgba(199,154,91,0.32), transparent 55%)' }} />
        <div className="relative mx-auto max-w-3xl px-5 pb-16 pt-10 sm:px-8 sm:pt-14">
          <div className="flex items-center gap-2.5">
            <img src="/brand/mm_mark_cream.png" alt="" className="h-8 w-7 object-contain" />
            <span className="text-lg" style={DISPLAY}>Mesh Media</span>
          </div>
          <p className="mt-10 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#FBF3E8]/70">
            {ref ? `A personal introduction from ${ref.company}` : 'A personal introduction'}
          </p>
          <h1 className="mt-2 text-4xl leading-[1.05] sm:text-6xl" style={DISPLAY}>
            Content that makes people stop scrolling.
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-relaxed text-[#FBF3E8]/80 sm:text-base">
            {ref
              ? `${ref.company} works with us on their content and campaigns, and thought we could help you too. Leave your details and we’ll be in touch within one working day.`
              : 'Leave your details and we’ll be in touch within one working day.'}
          </p>
        </div>
      </div>

      <div className="relative mx-auto -mt-8 max-w-3xl px-5 pb-16 sm:px-8">
        <div className="grid gap-6 md:grid-cols-[1.3fr_1fr]">
          <div className="card p-5 sm:p-7">
            {ref ? (
              <ReferralForm code={code} referrer={ref.company} />
            ) : (
              <div className="py-6 text-center">
                <h2 className="text-2xl text-ink" style={DISPLAY}>This link isn’t active</h2>
                <p className="mt-2 text-sm text-taupe-600">You can still reach us at <a className="text-brand-600 underline" href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>.</p>
              </div>
            )}
          </div>
          <div className="space-y-4 text-sm text-umber-700">
            {[
              ['Short-form video', 'Reels and TikToks shot, edited and posted every week.'],
              ['Social media, done for you', 'A monthly plan, designs, captions and approvals in one portal.'],
              ['Campaigns that report back', 'Meta and Google ads with live results you can see any time.'],
            ].map(([t, d]) => (
              <div key={t} className="border-l-2 border-brand-600 pl-4">
                <p className="text-xl text-ink" style={DISPLAY}>{t}</p>
                <p className="mt-0.5 text-taupe-600">{d}</p>
              </div>
            ))}
            <p className="pt-2 text-xs text-taupe-500">{COMPANY.name} · Abu Dhabi · {COMPANY.email}</p>
          </div>
        </div>
      </div>
    </main>
  )
}
