import type { Metadata } from 'next'
import TvBoard from '@/components/tv/TvBoard'

export const metadata: Metadata = {
  title: 'Mesh Media · Office TV',
  // The page URL carries the screen's secret key on first open — never send
  // it on to image hosts, and keep the page out of search engines.
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

/** Office TV board (public route — the screen's key is checked by /api/tv). */
export default function TvPage() {
  return <TvBoard />
}
