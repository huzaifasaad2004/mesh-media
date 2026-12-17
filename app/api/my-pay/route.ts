import { NextResponse } from 'next/server'
import { createClient as createAdmin } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

const admin = () => createAdmin(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

export async function GET() {
  const supabase = createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

  const db = admin()
  const [{ data: salary }, { data: payments }] = await Promise.all([
    db.from('salaries').select('*').eq('profile_id', user.id).is('effective_to', null).order('effective_from', { ascending: false }).limit(1).maybeSingle(),
    db.from('salary_payments').select('*').eq('profile_id', user.id).order('payment_date', { ascending: false }),
  ])
  // Freelancers on the team (e.g. paid per shoot) are linked to a contractor
  // record — show their per-job payments alongside (or instead of) a salary.
  const { data: contractor } = await db.from('contractors').select('id').eq('user_id', user.id).maybeSingle()
  const { data: jobs } = contractor
    ? await db.from('contractor_payments')
      .select('id, amount, currency, description, payment_date, project:projects(name)')
      .eq('contractor_id', contractor.id).order('payment_date', { ascending: false }).limit(100)
    : { data: [] as any[] }
  return NextResponse.json({ salary: salary ?? null, payments: payments ?? [], jobs: jobs ?? [] })
}
