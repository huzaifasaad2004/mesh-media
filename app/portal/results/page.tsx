import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import AdResultsView from '@/components/portal/AdResultsView'

export const dynamic = 'force-dynamic'

export default async function PortalResultsPage() {
  // Hidden by the agency for this client → back to the overview (the API
  // refuses too, so this is only about not showing an empty page).
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (user) {
    // portal_clients = the client's own company, without internal fields
    const { data: client } = await supabase.from('portal_clients').select('portal_show_ad_results').limit(1).maybeSingle()
    if (client?.portal_show_ad_results === false) redirect('/portal')
  }
  return <AdResultsView endpoint="/api/portal/ad-results" />
}
