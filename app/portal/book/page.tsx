import BookingWidget from '@/components/booking/BookingWidget'

// Signed-in clients: meetings and shoot days, only when the team is free.
export default function PortalBook() {
  return (
    <div className="max-w-2xl">
      <h1 className="font-display text-3xl text-ink">Book a meeting or shoot</h1>
      <p className="mt-1 mb-6 text-taupe-600">Pick a time when your Mesh team is free — it goes straight into everyone’s calendar.</p>
      <BookingWidget via="portal" />
    </div>
  )
}
