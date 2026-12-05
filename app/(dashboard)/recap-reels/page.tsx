import RecapReelsView from '@/components/recap/RecapReelsView'

export const dynamic = 'force-dynamic'

export default function RecapReelsPage({ searchParams }: { searchParams: { month?: string } }) {
  const month = typeof searchParams.month === 'string' && /^\d{4}-\d{2}$/.test(searchParams.month) ? searchParams.month : undefined
  return <RecapReelsView initialMonth={month} />
}
