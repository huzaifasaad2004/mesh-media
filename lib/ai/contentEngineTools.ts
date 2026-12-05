import type { SupabaseClient } from '@supabase/supabase-js'
import { searchFootage } from '@/lib/contentEngine/footage'
import { seasonFit, upcomingSeasons } from '@/lib/contentEngine/seasons'
import { adLibraryLink } from '@/lib/contentEngine/competitors'

/**
 * Aether tools for the content engine (Content Studio). Read-only, and every
 * query runs on the caller's RLS client (`ctx.db`) — a member only ever gets
 * footage, numbers and competitor notes for clients they can already see.
 * Wired into lib/aiTools.ts in its own clearly marked block.
 */

type Ctx = { db: SupabaseClient; role: string; userId: string }

export const CONTENT_ENGINE_TOOLS = ['find_footage', 'content_whats_working', 'upcoming_seasons', 'competitor_watch'] as const

export const contentEngineDeclarations = [
  {
    name: 'find_footage',
    description: 'Search the agency’s photo / video library (Files + content items, auto-tagged by vision) by describing the shot — e.g. "the Moise store at night, drone shot", "close-up of coffee being poured", "team meeting in the office". Returns matching media with links.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Describe the footage: place, subject, time of day, shot type, people, brand' },
        client_name: { type: 'string', description: 'Optional: only this client’s media' },
        kind: { type: 'string', enum: ['image', 'video'], description: 'Optional: only photos or only videos' },
      },
      required: ['query'],
    },
  },
  {
    name: 'content_whats_working',
    description: 'What is working on a client’s organic Instagram / Facebook: best formats, hook styles, deliverable types and posting times, top posts, and Aether’s “what’s working” bullets — from real post numbers. Use for "what content works for X", "best time to post for X", "which reels did best".',
    parameters: { type: 'object', properties: { client_name: { type: 'string' } }, required: ['client_name'] },
  },
  {
    name: 'upcoming_seasons',
    description: 'UAE / Gulf marketing calendar: occasions coming up (Ramadan, Eid, National Day, DSF, White Friday, Mother’s Day, back to school…) with dates (Islamic dates are estimates), prep lead time, campaign ideas and content angles. Optionally which suit a given client.',
    parameters: {
      type: 'object',
      properties: {
        days: { type: 'integer', description: 'Look-ahead in days (default 42)' },
        client_name: { type: 'string', description: 'Optional: rank by fit for this client' },
      },
    },
  },
  {
    name: 'competitor_watch',
    description: 'A client’s competitors and the latest weekly summary of their running Meta ads (offers, formats, themes, new creatives) from the Ad Library, with links.',
    parameters: { type: 'object', properties: { client_name: { type: 'string' } }, required: ['client_name'] },
  },
]

export const CONTENT_ENGINE_STATUS: Record<string, string> = {
  find_footage: 'Searching the footage library…',
  content_whats_working: 'Reading post performance…',
  upcoming_seasons: 'Checking the UAE calendar…',
  competitor_watch: 'Checking competitor ads…',
}

async function clientByName(db: SupabaseClient, name: unknown): Promise<{ id: string; company_name: string; industry: string | null } | { error: string }> {
  const q = typeof name === 'string' ? name.trim().replace(/[%_,()]/g, ' ').slice(0, 80) : ''
  if (!q) return { error: 'client_name is required' }
  const { data } = await db.from('clients').select('id, company_name, industry').ilike('company_name', `%${q}%`).limit(6)
  const list = (data ?? []) as { id: string; company_name: string; industry: string | null }[]
  if (!list.length) return { error: `No client matching "${q}" that this user can see.` }
  const exact = list.find((c) => c.company_name.toLowerCase() === q.toLowerCase())
  return exact ?? list.sort((a, b) => a.company_name.length - b.company_name.length)[0]
}

export async function runContentEngineTool(name: string, args: any, ctx: Ctx): Promise<any> {
  const { db } = ctx
  switch (name) {
    case 'find_footage': {
      let clientId: string | null = null
      if (args.client_name) {
        const c = await clientByName(db, args.client_name)
        if ('error' in c) return c
        clientId = c.id
      }
      const { hits, mode } = await searchFootage(db, String(args.query ?? ''), { clientId, kind: args.kind === 'image' || args.kind === 'video' ? args.kind : null, limit: 8 })
      if (!hits.length) return { results: [], message: 'Nothing in the footage library matches yet. New uploads are tagged daily; the Find footage page shows how much is indexed.', link: '/studio/footage' }
      return {
        search_mode: mode,
        results: hits.map((h) => ({
          title: h.title, client: h.client_name, kind: h.kind, description: h.description,
          details: [h.shot_type, h.time_of_day, h.place, h.scene].filter(Boolean).join(' · '),
          open: h.open_url, match: h.score,
        })),
        more: `/studio/footage?q=${encodeURIComponent(String(args.query ?? ''))}`,
      }
    }

    case 'content_whats_working': {
      const c = await clientByName(db, args.client_name)
      if ('error' in c) return c
      const { data } = await db.from('content_insights').select('stats, bullets, posts_count, generated_at').eq('client_id', c.id).maybeSingle()
      if (!data || !data.posts_count) {
        const { count } = await db.from('social_posts').select('id', { count: 'exact', head: true }).eq('client_id', c.id)
        return { client: c.company_name, message: count ? 'Post numbers are in but the summary hasn’t been built yet — open the What’s working page to build it.' : 'No organic post data yet. Connect the client’s Instagram under Campaign Reports; numbers arrive with the next daily sync.', link: `/studio/insights?client=${c.id}` }
      }
      const s: any = data.stats ?? {}
      const top = (gs: any[] | undefined) => (gs ?? []).filter((g) => g.posts >= 2).slice(0, 3).map((g) => ({ label: g.label, posts: g.posts, score: g.score, avg_reach: g.avg_reach, engagement_rate_pct: g.avg_engagement_rate }))
      return {
        client: c.company_name,
        based_on_posts: data.posts_count,
        window_days: s.window_days ?? 90,
        headline: s.headline ?? null,
        bullets: data.bullets ?? [],
        best_formats: top(s.formats),
        best_hook_styles: top(s.hooks),
        best_deliverables: top(s.deliverables),
        best_slot_dubai: s.best_slot ?? null,
        top_posts: (s.top_posts ?? []).slice(0, 4).map((p: any) => ({ hook: p.hook, format: p.format, reach: p.reach, engagement_rate_pct: p.engagement_rate, link: p.permalink })),
        note: 'Score 1.0 = a typical post for this account. Small groups (< 4 posts) are weak signals.',
        updated: data.generated_at,
        link: `/studio/insights?client=${c.id}`,
      }
    }

    case 'upcoming_seasons': {
      const days = Math.min(Math.max(Number(args.days) || 42, 7), 400)
      let industry: string | null = null
      let client: string | null = null
      if (args.client_name) {
        const c = await clientByName(db, args.client_name)
        if ('error' in c) return c
        industry = c.industry
        client = c.company_name
      }
      const list = upcomingSeasons({ days })
        .map((s) => ({ s, fit: seasonFit(s, industry) }))
        .filter((x) => !client || x.fit > 0)
        .sort((a, b) => (client ? b.fit - a.fit : 0) || a.s.date.localeCompare(b.s.date))
      return {
        ...(client ? { client } : {}),
        occasions: list.map(({ s, fit }) => ({
          name: s.name, dates: s.dates_label, estimate: s.estimate, running_now: s.running,
          days_until: s.days_until, start_prep_by: s.prep_from, prep_should_have_started: s.prep_now,
          ...(client ? { fit: fit === 2 ? 'strong' : 'general' } : {}),
          summary: s.template.summary, ideas: s.template.ideas.slice(0, 3), angles: s.template.angles.slice(0, 3), cautions: s.template.cautions,
        })),
        note: 'Islamic dates are estimates until the moon sighting is announced.',
        link: '/studio/seasons',
      }
    }

    case 'competitor_watch': {
      const c = await clientByName(db, args.client_name)
      if ('error' in c) return c
      const [{ data: comps }, { data: digest }] = await Promise.all([
        db.from('competitors').select('name, page_id, notes, last_status, last_checked_at').eq('client_id', c.id).eq('active', true),
        db.from('competitor_digests').select('week_start, summary, ads_count, new_count, status, note').eq('client_id', c.id).order('week_start', { ascending: false }).limit(1).maybeSingle(),
      ])
      if (!comps?.length) return { client: c.company_name, message: 'No competitors added for this client yet.', link: `/studio/competitors?client=${c.id}` }
      return {
        client: c.company_name,
        competitors: comps.map((x: any) => ({ name: x.name, last_checked: x.last_checked_at, status: x.last_status, ad_library: adLibraryLink(x) })),
        latest_digest: digest ?? null,
        link: `/studio/competitors?client=${c.id}`,
      }
    }
  }
  return { error: `Unknown tool: ${name}` }
}
