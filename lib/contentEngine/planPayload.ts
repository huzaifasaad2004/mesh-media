import { loadPlan, remainingByType, ROLE_FOR, toMonth } from '@/lib/contentEngine/plan'
import { seasonsForMonth, seasonByKey, seasonDates } from '@/lib/contentEngine/seasons'
import { DELIVERABLE_TYPES } from '@/lib/deliverables'

/** Shape the editor (website + app) reads. Grounding is summarised, never raw. */
export function planPayload(found: NonNullable<Awaited<ReturnType<typeof loadPlan>>>, canEdit: boolean) {
  const { plan, items } = found
  const month = toMonth(plan.month)
  const seasons = seasonsForMonth(month)
  for (const k of plan.season_keys) {
    const s = seasonByKey(k)
    if (s && !seasons.some((x) => x.key === s.key)) seasons.push(s)
  }
  return {
    plan: {
      id: plan.id, client_id: plan.client_id, month, status: plan.status, brief: plan.brief, season_keys: plan.season_keys, targets: plan.targets,
      created_at: plan.created_at, tasks_created_at: plan.tasks_created_at, company_name: plan.grounding.company_name ?? null,
      grounding: {
        package_name: plan.grounding.package_name ?? null,
        notes: plan.grounding.notes?.length ?? 0,
        kb: (plan.grounding.kb ?? []).map((a) => a.title),
        insights: plan.grounding.insights ?? null,
        best_time: plan.grounding.best_time ?? null,
      },
    },
    items,
    remaining: remainingByType(plan, items),
    seasons: seasons.map((s) => ({ key: s.key, name: s.name, dates: seasonDates(s), estimate: s.estimate, applied: plan.season_keys.includes(s.key), summary: s.template.summary })),
    roles: Array.from(new Set(DELIVERABLE_TYPES.map((t) => ROLE_FOR[t]))),
    can_edit: canEdit,
  }
}

