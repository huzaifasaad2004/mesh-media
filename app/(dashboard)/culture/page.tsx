import CultureView from '@/components/culture/CultureView'

export const dynamic = 'force-dynamic'

export default function CulturePage({ searchParams }: { searchParams: { tab?: string } }) {
  return <CultureView initialTab={searchParams.tab} />
}
