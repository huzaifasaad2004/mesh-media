import type { SupabaseClient, User } from '@supabase/supabase-js'
import { listClientPackages, packageForMonth } from '@/lib/clientPackages'
import { CONTENT_PLATFORMS, DELIVERABLE_LABEL, DELIVERABLE_TYPES, isDeliverableType, isPlatform, type ContentPlatform, type DeliverableType } from '@/lib/deliverables'
import { addDays, daysBetween, dubaiToday, isWorkingDay, monthLabel, monthRange } from '@/lib/taskDates'
import { planTasks, type TemplateDef, type TemplateLine } from '@/lib/taskTemplates'
import { logActivity } from '@/lib/activityLog'
import { notifyUsers } from '@/lib/notify'
import { geminiJson, clip, clipList, ENGINE_MODEL } from '@/lib/contentEngine/ai'
import { seasonByKey, seasonPromptBlock, seasonsForMonth, type Season } from '@/lib/contentEngine/seasons'
import { bestPostTime, getClientInsights, insightsPromptBlock } from '@/lib/contentEngine/performance'

/**
 * Aether's monthly content plan: for a client + month, draft every piece
 * the client's package promises (e.g. 40 short videos + 2 long videos) —
 * hook, outline, shot list, caption, platform and date — grounded in the
 * client's brand info, what performed best, and the UAE season. Staff
 * review it, then approved ideas become tasks (task-template engine) and,
 * optionally, 'planned' content items on the calendar.
 *
 * Generation runs in chunks (≤ CHUNK ideas per call) so each request stays
 * well inside the serverless time limit and the UI can show progress.
 * `db` is a service-role client; routes gate access first.
 */

export const MAX_PLAN_ITEMS = 80
export const CHUNK = 14

export type PlanTarget = { deliverable_type: DeliverableType; quantity: number }
export type PlanStatus = 'draft' | 'tasks_created' | 'archived'
export type ItemStatus = 'proposed' | 'approved' | 'discarded' | 'created'

export type PlanRow = {
  id: string
  client_id: string
  month: string
  status: PlanStatus
  brief: string | null
  season_keys: string[]
  targets: PlanTarget[]
  grounding: Grounding
  model: string | null
  created_by: string | null
  tasks_created_at: string | null
  created_at: string
  updated_at: string
}

export type PlanItemRow = {
  id: string
  plan_id: string
  client_id: string
  position: number
  deliverable_type: DeliverableType
  platform: ContentPlatform | null
  suggested_date: string | null
  post_time: string | null
  title: string
  hook: string | null
  outline: string | null
  shot_list: string[]
  caption: string | null
  angle: string | null
  season_key: string | null
  status: ItemStatus
  task_id: string | null
  content_item_id: string | null
  edited: boolean
  created_at: string
  updated_at: string
}

export type Grounding = {
  company_name: string
  industry: string | null
  website: string | null
  brand_notes: string | null
  notes: string[]
  kb: { title: string; excerpt: string }[]
  insights: string
  best_time: string
  recent_titles: string[]
  package_name: string | null
}

export const ROLE_FOR: Record<DeliverableType, string> = {
  short_video: 'Video editor', long_video: 'Video editor', static_post: 'Designer', carousel: 'Designer',
  story: 'Designer', photo_shoot: 'Photographer', other: 'Content creator',
}
/** Working days between the task being due and the post going out. */
const LEAD_WORKDAYS: Record<DeliverableType, number> = {
  short_video: 3, long_video: 5, static_post: 2, carousel: 3, story: 2, photo_shoot: 0, other: 2,
}
const DEFAULT_PLATFORM: Record<DeliverableType, ContentPlatform | null> = {
  short_video: 'instagram', long_video: 'youtube', static_post: 'instagram', carousel: 'instagram', story: 'instagram', photo_shoot: null, other: 'instagram',
}
const MEDIA_TYPE: Record<DeliverableType, string | null> = {
  short_video: 'video', long_video: 'video', static_post: 'image', carousel: 'carousel', story: 'image', photo_shoot: 'image', other: null,
}
const TYPE_BRIEF: Record<DeliverableType, string> = {
  short_video: 'Vertical 9:16 Reels / TikTok, 15–45 seconds. Outline = beat-by-beat script with on-screen text.',
  long_video: 'A 2–6 minute piece (YouTube / Facebook / IG). Outline = chapters with talking points.',
  static_post: 'Single 4:5 image post. Outline = the visual concept + any on-image text.',
  carousel: '5–8 slide carousel. Outline = slide-by-slide content.',
  story: 'Instagram Story sequence of 3–5 frames with one interactive sticker (poll / quiz / question / countdown). Outline = frame-by-frame.',
  photo_shoot: 'A photo shoot concept. Outline = direction / mood / styling; shot list = the must-get shots; caption may be empty.',
  other: 'Another deliverable (e.g. UGC brief, blog teaser, newsletter visual).',
}

export const monthFirst = (month: string) => `${month}-01`
export const toMonth = (d: string) => d.slice(0, 7)

/* ───────────────────────── loading ───────────────────────── */

export async function loadPlan(db: SupabaseClient, planId: string): Promise<{ plan: PlanRow; items: PlanItemRow[] } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(planId)) return null
  const { data: plan } = await db.from('content_plans').select('*').eq('id', planId).maybeSingle()
  if (!plan) return null
  const { data: items } = await db.from('content_plan_items').select('*').eq('plan_id', planId).order('position').limit(500)
  return { plan: normalisePlan(plan), items: (items ?? []).map(normaliseItem) }
}

function normalisePlan(row: any): PlanRow {
  return {
    ...row,
    month: String(row.month).slice(0, 10),
    season_keys: Array.isArray(row.season_keys) ? row.season_keys : [],
    targets: (Array.isArray(row.targets) ? row.targets : []).filter((t: any) => isDeliverableType(t?.deliverable_type) && Number(t?.quantity) > 0)
      .map((t: any) => ({ deliverable_type: t.deliverable_type, quantity: Number(t.quantity) })),
    grounding: (row.grounding ?? {}) as Grounding,
  }
}

export function normaliseItem(row: any): PlanItemRow {
  return { ...row, shot_list: Array.isArray(row.shot_list) ? row.shot_list.filter((s: unknown) => typeof s === 'string') : [] }
}

/** Per-type: target vs ideas that still count (not discarded). */
export function remainingByType(plan: PlanRow, items: PlanItemRow[]) {
  return plan.targets.map((t) => {
    const have = items.filter((i) => i.deliverable_type === t.deliverable_type && i.status !== 'discarded').length
    return { deliverable_type: t.deliverable_type, target: t.quantity, have, remaining: Math.max(0, t.quantity - have) }
  })
}

/** Validate a targets body: [{ deliverable_type, quantity }]. */
export function cleanTargets(value: unknown): PlanTarget[] | null {
  if (!Array.isArray(value)) return null
  const out: PlanTarget[] = []
  for (const raw of value) {
    const type = (raw as any)?.deliverable_type
    const qty = Math.round(Number((raw as any)?.quantity))
    if (!isDeliverableType(type) || !Number.isFinite(qty) || qty < 0 || qty > MAX_PLAN_ITEMS) return null
    if (qty === 0 || out.some((t) => t.deliverable_type === type)) continue
    out.push({ deliverable_type: type, quantity: qty })
  }
  if (out.reduce((s, t) => s + t.quantity, 0) > MAX_PLAN_ITEMS) return null
  return out
}

/** The client's package for that month → plan targets (capped). */
export async function packageTargets(db: SupabaseClient, clientId: string, month: string): Promise<{ name: string | null; targets: PlanTarget[] }> {
  const packages = await listClientPackages(db, clientId).catch(() => [])
  const pkg = packageForMonth(packages, month)
  if (!pkg) return { name: null, targets: [] }
  let budget = MAX_PLAN_ITEMS
  const targets: PlanTarget[] = []
  for (const i of pkg.items) {
    const q = Math.min(i.quantity, budget)
    if (q > 0) targets.push({ deliverable_type: i.deliverable_type, quantity: q })
    budget -= q
  }
  return { name: pkg.name, targets }
}

/** Everything Aether is told about the client (stored on the plan). */
export async function buildGrounding(db: SupabaseClient, clientId: string, packageName: string | null): Promise<Grounding> {
  const [{ data: client }, { data: notes }, { data: recent }] = await Promise.all([
    db.from('clients').select('company_name, industry, website, notes').eq('id', clientId).maybeSingle(),
    db.from('client_notes').select('content, created_at').eq('client_id', clientId).order('created_at', { ascending: false }).limit(12),
    db.from('content_items').select('title').eq('client_id', clientId).order('created_at', { ascending: false }).limit(40),
  ])
  const name = client?.company_name ?? 'the client'
  const safeName = name.replace(/[%_,()]/g, ' ').trim()
  const { data: kb } = safeName.length >= 3
    ? await db.from('kb_articles').select('title, content').eq('status', 'published').or(`title.ilike.%${safeName}%,content.ilike.%${safeName}%`).limit(3)
    : { data: [] as any[] }
  const insights = await getClientInsights(db, clientId, { maxAgeHours: 24 * 14 }).catch(() => null)
  return {
    company_name: name,
    industry: client?.industry ?? null,
    website: client?.website ?? null,
    brand_notes: client?.notes ? String(client.notes).slice(0, 2500) : null,
    notes: (notes ?? []).map((n: any) => String(n.content ?? '').slice(0, 400)).filter(Boolean),
    kb: (kb ?? []).map((a: any) => ({ title: a.title, excerpt: String(a.content ?? '').replace(/\s+/g, ' ').slice(0, 700) })),
    insights: insightsPromptBlock(insights),
    best_time: bestPostTime(insights),
    recent_titles: (recent ?? []).map((r: any) => r.title).filter(Boolean),
    package_name: packageName,
  }
}

/* ───────────────────────── generation ───────────────────────── */

type RawIdea = { title?: string; hook?: string; outline?: string; shot_list?: string[]; caption?: string; platform?: string; suggested_day?: number; angle?: string; season_key?: string }

const SYSTEM = [
  'You are Aether, senior content strategist at Mesh Media — a 360° creative & marketing agency in Abu Dhabi, UAE.',
  'You plan social content for UAE / Gulf brands. Every idea must be specific, visual and executable by a videographer or designer tomorrow.',
  'Ground every idea in the brand information you are given. NEVER invent prices, offers, product names, awards or claims — write a [placeholder] such as [offer] or [product] when unsure.',
  'Hooks must stop the scroll in the first two seconds (12 words max).',
  'Be culturally right for the UAE: modest, respectful, inclusive; follow any season cautions.',
  'Write in English. Add a short Arabic line to a caption only if the brand notes suggest an Arabic-speaking audience.',
].join(' ')

function itemSchema() {
  return {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            hook: { type: 'string' },
            outline: { type: 'string' },
            shot_list: { type: 'array', items: { type: 'string' } },
            caption: { type: 'string' },
            platform: { type: 'string', enum: [...CONTENT_PLATFORMS] },
            suggested_day: { type: 'integer' },
            angle: { type: 'string' },
            season_key: { type: 'string' },
          },
          required: ['title', 'hook', 'outline', 'shot_list', 'caption', 'platform', 'suggested_day', 'angle'],
        },
      },
    },
    required: ['items'],
  }
}

function contextBlock(plan: PlanRow, seasons: Season[], avoid: string[]) {
  const g = plan.grounding
  const label = monthLabel(toMonth(plan.month))
  return [
    `CLIENT: ${g.company_name}${g.industry ? ` — industry: ${g.industry}` : ''}${g.website ? ` — website: ${g.website}` : ''}`,
    g.brand_notes ? `BRAND NOTES:\n${g.brand_notes}` : '',
    g.notes.length ? `RECENT CLIENT NOTES (newest first):\n${g.notes.map((n) => `- ${n}`).join('\n')}` : '',
    g.kb.length ? `KNOWLEDGE BASE:\n${g.kb.map((a) => `- ${a.title}: ${a.excerpt}`).join('\n')}` : '',
    `WHAT HAS PERFORMED (organic Instagram/Facebook data):\n${g.insights || 'No data yet.'}`,
    seasons.length ? `UAE CALENDAR FOR ${label.toUpperCase()} (use the key in season_key when an idea is for that occasion):\n${seasonPromptBlock(seasons)}` : `UAE CALENDAR: no major occasions in ${label}.`,
    plan.brief ? `STAFF BRIEF (follow this):\n${plan.brief}` : '',
    avoid.length ? `ALREADY PLANNED OR RECENTLY POSTED — do not repeat these hooks or concepts:\n${avoid.slice(0, 80).map((a) => `- ${a}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n')
}

/** Earliest day an idea may be scheduled (today, for the current month). */
function firstDay(month: string) {
  const { start } = monthRange(month)
  const today = dubaiToday()
  return start < today ? today : start
}

/** Spread n dates evenly over [from, to]. */
function spread(n: number, from: string, to: string) {
  const span = Math.max(0, daysBetween(from, to))
  return Array.from({ length: n }, (_, i) => addDays(from, Math.round(((i + 0.5) * (span + 1)) / n - 0.5)))
}

function cleanIdeas(raw: RawIdea[], type: DeliverableType, plan: PlanRow, allowedSeasons: Set<string>, count: number) {
  const month = toMonth(plan.month)
  const { end } = monthRange(month)
  const from = firstDay(month)
  const fallback = spread(count, from, end)
  return raw.slice(0, count).map((r, i) => {
    const day = Math.round(Number(r.suggested_day))
    const candidate = Number.isFinite(day) && day >= 1 && day <= 31 ? `${month}-${String(day).padStart(2, '0')}` : null
    const date = candidate && candidate >= from && candidate <= end ? candidate : fallback[i] ?? from
    const platform = isPlatform(r.platform) ? r.platform : DEFAULT_PLATFORM[type]
    const seasonKey = r.season_key && allowedSeasons.has(r.season_key) ? r.season_key : null
    const title = clip(r.title, 120) || clip(r.hook, 120) || `${DELIVERABLE_LABEL[type].one} idea`
    return {
      deliverable_type: type,
      platform,
      suggested_date: date,
      post_time: plan.grounding.best_time ?? '19:00',
      title: title.replace(/[{}]/g, ''),
      hook: clip(r.hook, 300) || null,
      outline: clip(r.outline, 3000) || null,
      shot_list: clipList(r.shot_list, 10, 200),
      caption: clip(r.caption, 2200) || null,
      angle: clip(r.angle, 60) || null,
      season_key: seasonKey,
    }
  })
}

export type IdeaDraft = ReturnType<typeof cleanIdeas>[number]

/** One Gemini call: `count` ideas of one deliverable type. */
export async function draftIdeas(plan: PlanRow, opts: { type: DeliverableType; count: number; avoid: string[]; seasonKey?: string | null; note?: string | null }): Promise<IdeaDraft[]> {
  const month = toMonth(plan.month)
  const seasons = seasonsForMonth(month)
  for (const key of [...plan.season_keys, opts.seasonKey].filter((k): k is string => !!k)) {
    const s = seasonByKey(key)
    if (s && !seasons.some((x) => x.key === s.key)) seasons.push(s)
  }
  const allowed = new Set(seasons.map((s) => s.key))
  const from = firstDay(month)
  const lastDay = Number(monthRange(month).end.slice(8, 10))
  const firstAllowed = Number(from.slice(8, 10))
  const focus = opts.seasonKey ? seasonByKey(opts.seasonKey) : null
  const applied = plan.season_keys.map(seasonByKey).filter((s): s is Season => !!s)
  const label = DELIVERABLE_LABEL[opts.type]

  const task = [
    `TASK: Write ${opts.count} ${opts.count === 1 ? label.one : label.many} idea${opts.count === 1 ? '' : 's'} for ${plan.grounding.company_name}, to post in ${monthLabel(month)}.`,
    `Format: ${TYPE_BRIEF[opts.type]}`,
    focus
      ? `Every idea must be for ${focus.name} (season_key "${focus.key}") — use its angles and respect its cautions; place suggested_day close to the occasion (or in its prep window if it is next month).`
      : applied.length
        ? `The team chose these campaigns for the month: ${applied.map((s) => `${s.name} (${s.key})`).join(', ')} — make roughly a third of the ideas for them.`
        : '',
    opts.note ? `Staff note for this idea: ${opts.note}` : '',
    `Fields: title (internal working title, max 8 words); hook (the first spoken / on-screen line); outline (3–6 short lines separated by \\n); shot_list (3–7 specific shots naming the shot type — drone, wide, close-up, macro, POV, top-down, handheld, slow-motion, talking head…); caption (ready to post, with a call to action and 2–5 relevant hashtags); platform; suggested_day (a day of the month between ${firstAllowed} and ${lastDay}, spread across the month, avoid stacking the same day); angle (content pillar in 2–4 words); season_key (from the calendar keys above, or empty).`,
    'Vary the angles (education, behind-the-scenes, product / service hero, social proof, trend, community, offer) and lean into what has performed best.',
  ].filter(Boolean).join('\n')

  const out = await geminiJson<{ items?: RawIdea[] }>({
    system: SYSTEM,
    prompt: `${contextBlock(plan, seasons, opts.avoid)}\n\n${task}`,
    schema: itemSchema(),
    temperature: 0.9,
    maxOutputTokens: Math.min(16000, 1200 + opts.count * 700),
  })
  const ideas = cleanIdeas(Array.isArray(out.items) ? out.items : [], opts.type, plan, allowed, opts.count)
  if (!ideas.length) throw new Error('Aether didn’t come up with ideas this time — please try again.')
  return ideas
}

/** Hooks/titles to steer away from (this plan + recent content). */
export function avoidList(plan: PlanRow, items: PlanItemRow[]) {
  return [
    ...items.filter((i) => i.status !== 'discarded').map((i) => i.hook || i.title),
    ...(plan.grounding.recent_titles ?? []).slice(0, 25),
  ].filter(Boolean) as string[]
}

/** Next chunk to draft: the type with the most still to plan. */
export function nextChunk(plan: PlanRow, items: PlanItemRow[]) {
  const rem = remainingByType(plan, items).filter((r) => r.remaining > 0).sort((a, b) => b.remaining - a.remaining)
  if (!rem.length) return null
  return { type: rem[0].deliverable_type, count: Math.min(CHUNK, rem[0].remaining) }
}

/** Drafts the next chunk and stores it. Returns the new rows. */
export async function generateNext(db: SupabaseClient, plan: PlanRow, items: PlanItemRow[]): Promise<PlanItemRow[]> {
  const chunk = nextChunk(plan, items)
  if (!chunk) return []
  const ideas = await draftIdeas(plan, { type: chunk.type, count: chunk.count, avoid: avoidList(plan, items) })
  const start = items.reduce((m, i) => Math.max(m, i.position), 0) + 1
  const { data, error } = await db.from('content_plan_items').insert(ideas.map((idea, i) => ({
    ...idea, plan_id: plan.id, client_id: plan.client_id, position: start + i, status: 'proposed',
  }))).select('*')
  if (error) throw new Error(error.message)
  await db.from('content_plans').update({ model: ENGINE_MODEL }).eq('id', plan.id)
  return (data ?? []).map(normaliseItem)
}

/** Re-angles up to a third of the untouched ideas for a season (one tap). */
export async function applySeason(db: SupabaseClient, plan: PlanRow, items: PlanItemRow[], seasonKey: string): Promise<{ replaced: number; plan: PlanRow }> {
  const season = seasonByKey(seasonKey)
  if (!season) throw new Error('Unknown season')
  const keys = Array.from(new Set([...plan.season_keys, season.key]))
  await db.from('content_plans').update({ season_keys: keys }).eq('id', plan.id)
  const updatedPlan = { ...plan, season_keys: keys }

  const live = items.filter((i) => i.status !== 'discarded')
  const replaceable = items.filter((i) => i.status === 'proposed' && !i.edited && i.season_key !== season.key)
  if (!replaceable.length) return { replaced: 0, plan: updatedPlan }
  const already = live.filter((i) => i.season_key === season.key).length
  const want = Math.max(0, Math.min(replaceable.length, 12, Math.max(2, Math.round(live.length * 0.3)) - already))
  if (!want) return { replaced: 0, plan: updatedPlan }

  // Take a proportional slice of each type (videos stay videos).
  const byType = new Map<DeliverableType, PlanItemRow[]>()
  for (const i of replaceable) byType.set(i.deliverable_type, [...(byType.get(i.deliverable_type) ?? []), i])
  const picks: PlanItemRow[] = []
  for (const [, list] of Array.from(byType.entries())) {
    const n = Math.max(1, Math.round((list.length / replaceable.length) * want))
    picks.push(...list.slice(0, n))
  }
  const chosen = picks.slice(0, want)
  const groups = new Map<DeliverableType, PlanItemRow[]>()
  for (const i of chosen) groups.set(i.deliverable_type, [...(groups.get(i.deliverable_type) ?? []), i])

  let replaced = 0
  const avoid = avoidList(updatedPlan, items)
  for (const [type, list] of Array.from(groups.entries())) {
    const ideas = await draftIdeas(updatedPlan, { type, count: list.length, avoid, seasonKey: season.key })
    for (let k = 0; k < list.length && k < ideas.length; k++) {
      const { error } = await db.from('content_plan_items').update({ ...ideas[k], season_key: season.key }).eq('id', list[k].id).eq('status', 'proposed')
      if (!error) replaced++
    }
  }
  return { replaced, plan: updatedPlan }
}

/** A fresh take on one idea (same type, same date unless it was unset). */
export async function regenerateItem(db: SupabaseClient, plan: PlanRow, items: PlanItemRow[], item: PlanItemRow, note?: string | null): Promise<PlanItemRow> {
  const [idea] = await draftIdeas(plan, { type: item.deliverable_type, count: 1, avoid: avoidList(plan, items), seasonKey: item.season_key, note })
  const { data, error } = await db.from('content_plan_items').update({
    ...idea,
    suggested_date: item.suggested_date ?? idea.suggested_date,
    post_time: item.post_time ?? idea.post_time,
    season_key: item.season_key ?? idea.season_key,
    status: item.status === 'approved' ? 'proposed' : item.status,
    edited: false,
  }).eq('id', item.id).select('*').single()
  if (error || !data) throw new Error(error?.message ?? 'Couldn’t save the new idea')
  return normaliseItem(data)
}

/** Validates staff edits to one idea. Returns only the keys present. */
export function cleanItemEdit(body: Record<string, unknown>): { fields: Record<string, unknown> } | { error: string } {
  const f: Record<string, unknown> = {}
  const text = (k: string, max: number, required = false) => {
    if (!(k in body)) return
    const v = typeof body[k] === 'string' ? (body[k] as string).trim().slice(0, max) : ''
    if (required && !v) throw new Error(`${k.replace('_', ' ')} can’t be empty`)
    f[k] = v || null
  }
  try {
    text('title', 120, true)
    text('hook', 300)
    text('outline', 3000)
    text('caption', 2200)
    text('angle', 60)
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Invalid' }
  }
  if ('shot_list' in body) {
    const list = Array.isArray(body.shot_list) ? body.shot_list : typeof body.shot_list === 'string' ? (body.shot_list as string).split('\n') : null
    if (!list) return { error: 'Shot list must be a list' }
    f.shot_list = list.map((s) => (typeof s === 'string' ? s.trim().slice(0, 200) : '')).filter(Boolean).slice(0, 12)
  }
  if ('platform' in body) {
    if (body.platform === null || body.platform === '') f.platform = null
    else if (isPlatform(body.platform)) f.platform = body.platform
    else return { error: 'Unknown platform' }
  }
  if ('deliverable_type' in body) {
    if (!isDeliverableType(body.deliverable_type)) return { error: 'Unknown deliverable type' }
    f.deliverable_type = body.deliverable_type
  }
  if ('suggested_date' in body) {
    const v = body.suggested_date
    if (v === null || v === '') f.suggested_date = null
    else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))) f.suggested_date = v
    else return { error: 'Pick a valid date' }
  }
  if ('post_time' in body) {
    const v = body.post_time
    if (v === null || v === '') f.post_time = null
    else if (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) f.post_time = v
    else return { error: 'Pick a valid time (HH:MM)' }
  }
  if ('status' in body) {
    if (!['proposed', 'approved', 'discarded'].includes(String(body.status))) return { error: 'Unknown status' }
    f.status = body.status
  }
  return { fields: f }
}

/* ───────────────────────── tasks ───────────────────────── */

function minusWorkdays(day: string, n: number) {
  let d = day
  let left = n
  while (left > 0) {
    d = addDays(d, -1)
    if (isWorkingDay(d)) left--
  }
  return d
}

export type TaskOptions = {
  /** Role ("Video editor") → people (round-robin). */
  role_people: Record<string, string[]>
  /** Everyone else's work is shared round-robin between these. */
  people: string[]
  visibility: 'team' | 'managers'
  make_drafts: boolean
}

export function parseTaskOptions(body: Record<string, unknown>): TaskOptions {
  const ids = (v: unknown) => (Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)))).slice(0, 50) : [])
  const role_people: Record<string, string[]> = {}
  if (body.role_people && typeof body.role_people === 'object') {
    for (const [role, list] of Object.entries(body.role_people as Record<string, unknown>)) {
      const p = ids(list)
      if (p.length) role_people[role.slice(0, 60)] = p
    }
  }
  return { role_people, people: ids(body.people), visibility: body.visibility === 'managers' ? 'managers' : 'team', make_drafts: body.make_drafts !== false }
}

function taskDescription(i: PlanItemRow) {
  return [
    i.hook ? `Hook: ${i.hook}` : '',
    i.outline ? `\nOutline:\n${i.outline}` : '',
    i.shot_list.length ? `\nShot list:\n${i.shot_list.map((s) => `• ${s}`).join('\n')}` : '',
    i.caption ? `\nCaption idea:\n${i.caption}` : '',
    `\n${[i.platform ? `Platform: ${i.platform}` : '', i.suggested_date ? `Post date: ${i.suggested_date}${i.post_time ? ` ${i.post_time}` : ''}` : ''].filter(Boolean).join(' · ')}`,
    '\n— Drafted with Aether (Content Studio)',
  ].filter(Boolean).join('\n').slice(0, 4000)
}

/** Lays approved ideas out as tasks through the task-template engine. */
export function layoutTasks(plan: PlanRow, approved: PlanItemRow[], opts: TaskOptions) {
  const month = toMonth(plan.month)
  const { end } = monthRange(month)
  const today = dubaiToday()
  if (end < today) throw new Error('That month is over — make a plan for this month or a later one.')
  const start = firstDay(month)
  const lines: TemplateLine[] = approved.map((i) => {
    const post = i.suggested_date && i.suggested_date >= start ? i.suggested_date : start
    let due = minusWorkdays(post, LEAD_WORKDAYS[i.deliverable_type])
    if (due < start) due = start
    return {
      title: `{client} · ${DELIVERABLE_LABEL[i.deliverable_type].one.replace(/^./, (c) => c.toUpperCase())}: ${i.title.replace(/[{}]/g, '')}`,
      description: taskDescription(i),
      deliverable_type: i.deliverable_type,
      quantity: 1,
      priority: 'medium',
      assignee_id: null,
      role: ROLE_FOR[i.deliverable_type],
      due_offset: Math.max(0, daysBetween(start, due)),
    }
  })
  const def: TemplateDef = { id: `plan:${plan.id}`, name: 'Monthly content plan', description: null, period: 'none', lines }
  return planTasks(def, {
    client_id: plan.client_id, project_id: null, month, start, end, quantities: {}, people: opts.people, role_people: opts.role_people, visibility: opts.visibility,
  }, { clientName: plan.grounding.company_name, today })
}

export async function staffNames(db: SupabaseClient) {
  const { data: staff } = await db.from('profiles').select('id, full_name, email, role')
    .in('role', ['owner', 'admin', 'manager', 'member', 'viewer']).is('archived_at', null)
  return new Map<string, string>((staff ?? []).map((p: any): [string, string] => [p.id, p.full_name ?? p.email ?? 'Team member']))
}

/** Creates the tasks (+ optional 'planned' calendar items). All-or-nothing for tasks. */
export async function createTasksFromPlan(db: SupabaseClient, user: User, plan: PlanRow, items: PlanItemRow[], opts: TaskOptions) {
  const approved = items.filter((i) => i.status === 'approved').sort((a, b) => (a.suggested_date ?? '').localeCompare(b.suggested_date ?? '') || a.position - b.position)
  if (!approved.length) throw new Error('Approve at least one idea first')
  const layout = layoutTasks(plan, approved, opts)
  const people = await staffNames(db)
  if (layout.assignees.some((id) => !people.has(id))) throw new Error('Someone picked for this work is no longer on the team — choose again')

  const rows = layout.tasks.map((t) => ({
    title: t.title, description: t.description, deliverable_type: t.deliverable_type, priority: t.priority, due_date: t.due_date,
    assigned_to: t.assigned_to, client_id: plan.client_id, project_id: null, visibility: opts.visibility, status: 'todo', created_by: user.id,
  }))
  const created: { id: string; assigned_to: string | null; title: string }[] = []
  for (let i = 0; i < rows.length; i += 200) {
    const { data, error } = await db.from('tasks').insert(rows.slice(i, i + 200)).select('id, assigned_to, title')
    if (error) {
      if (created.length) await db.from('tasks').delete().in('id', created.map((t) => t.id))
      throw new Error(error.message)
    }
    created.push(...((data ?? []) as typeof created))
  }

  // layout.tasks keeps each task's line index = position in `approved`.
  let drafts = 0
  for (let k = 0; k < layout.tasks.length; k++) {
    const item = approved[layout.tasks[k].line]
    const task = created[k]
    if (!item || !task) continue
    let contentId: string | null = null
    if (opts.make_drafts) {
      const scheduled = item.suggested_date ? new Date(`${item.suggested_date}T${item.post_time ?? '19:00'}:00+04:00`).toISOString() : null
      const { data: ci } = await db.from('content_items').insert({
        client_id: plan.client_id, created_by: user.id, title: item.title, description: item.caption, status: 'planned',
        scheduled_for: scheduled, platform: item.platform, deliverable_type: item.deliverable_type,
        media_type: MEDIA_TYPE[item.deliverable_type], task_id: task.id,
      }).select('id').single()
      if (ci) { contentId = ci.id; drafts++ }
    }
    await db.from('content_plan_items').update({ status: 'created', task_id: task.id, content_item_id: contentId }).eq('id', item.id)
  }
  await db.from('content_plans').update({ status: 'tasks_created', tasks_created_at: new Date().toISOString() }).eq('id', plan.id)

  await logActivity(user, 'apply_template', 'content_plan', plan.id, `${plan.grounding.company_name} · ${monthLabel(toMonth(plan.month))} — ${created.length} tasks from Aether’s plan`)

  const byPerson = new Map<string, typeof created>()
  for (const t of created) {
    if (!t.assigned_to || t.assigned_to === user.id) continue
    byPerson.set(t.assigned_to, [...(byPerson.get(t.assigned_to) ?? []), t])
  }
  for (const [userId, tasks] of Array.from(byPerson.entries())) {
    await notifyUsers(db, {
      userIds: [userId],
      title: tasks.length === 1 ? 'New task assigned to you' : `${tasks.length} new tasks assigned to you`,
      body: `${plan.grounding.company_name} · ${monthLabel(toMonth(plan.month))} content plan: ${tasks[0].title}${tasks.length > 1 ? ` and ${tasks.length - 1} more` : ''}`,
      href: tasks.length === 1 ? `/tasks?task=${tasks[0].id}` : '/tasks',
      category: 'task_assignment',
      email: false,
      ...(tasks.length === 1 ? { entityType: 'task' as const, entityId: tasks[0].id } : {}),
    }).catch(() => {})
  }
  return { created: created.length, drafts, task_ids: created.map((t) => t.id) }
}

/** Preview rows with names + per-person tally (same shape as task templates). */
export async function previewTasks(db: SupabaseClient, plan: PlanRow, items: PlanItemRow[], opts: TaskOptions) {
  const approved = items.filter((i) => i.status === 'approved').sort((a, b) => (a.suggested_date ?? '').localeCompare(b.suggested_date ?? '') || a.position - b.position)
  if (!approved.length) throw new Error('Approve at least one idea first')
  const layout = layoutTasks(plan, approved, opts)
  const people = await staffNames(db)
  const tally = new Map<string, number>()
  for (const t of layout.tasks) tally.set(t.assigned_to ?? '', (tally.get(t.assigned_to ?? '') ?? 0) + 1)
  return {
    count: layout.tasks.length,
    start: layout.start,
    end: layout.end,
    roles: Array.from(new Set(approved.map((i) => ROLE_FOR[i.deliverable_type]))),
    tasks: layout.tasks.map((t) => ({ title: t.title, due_date: t.due_date, deliverable_type: t.deliverable_type, assignee_name: t.assigned_to ? people.get(t.assigned_to) ?? null : null })),
    by_person: Array.from(tally.entries()).map(([id, count]) => ({ id: id || null, name: id ? people.get(id) ?? 'Team member' : 'Unassigned', count })).sort((a, b) => b.count - a.count),
  }
}

/** Every deliverable type (for UIs). */
export const PLAN_TYPES = DELIVERABLE_TYPES
