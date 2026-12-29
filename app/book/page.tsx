import type { Metadata } from 'next'
import BookingWidget from '@/components/booking/BookingWidget'

export const metadata: Metadata = { title: 'Book a call · Mesh Media', description: 'Pick a time that suits you — we’ll send a Google Meet invite.' }

// Public booking page (no sign-in): only booking types marked "public".
export default function BookPage() {
  return (
    <div className="min-h-screen bg-paper-0">
      <div className="max-w-2xl mx-auto px-4 py-10 sm:py-16">
        <div className="text-center mb-8">
          <div className="text-xs font-semibold uppercase tracking-[0.2em] text-taupe-500">Mesh Media · Abu Dhabi</div>
          <h1 className="font-display text-4xl sm:text-5xl text-ink mt-2">Book a time with us</h1>
          <p className="mt-3 text-taupe-600">Only times when our team is genuinely free are shown. You’ll get an invite straight away.</p>
        </div>
        <BookingWidget guest />
      </div>
    </div>
  )
}
