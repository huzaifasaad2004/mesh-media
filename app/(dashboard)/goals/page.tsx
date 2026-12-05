'use client'

import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Pencil, Plus, Target, Trash2, Users } from 'lucide-react'
import Modal from '@/components/ui/Modal'
import EmptyState from '@/components/ui/EmptyState'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/lib/utils'
import { GoalRing, scopeLabel, useGoals, type Goal, type GoalsData } from '@/components/cockpit/GoalRings'
import { DISPLAY, PACE, goalValue, monthLabel, shiftMonth } from '@/components/cockpit/format'

const TEAM_COLORS = ['#6E1318', '#C79A5B', '#4A5A6E', '#4F7A4A', '#7A4A6E', '#3E6E6A', '#B8801F', '#8E4A2E']

type Draft = { id?: string; scope: 'company' | 'team' | 'person'; team_id: string; user_id: string; metric: string; target: string; note: string }

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error ?? 'Something went wrong')
  return json
}

function GoalCard({ goal, onEdit, onDelete }: { goal: Goal; onEdit: () => void; onDelete: () => void }) {
  const pace = PACE[goal.pace] ?? PACE.on_track
  return (
    <div className="card group relative flex flex-col items-center p-4 text-center">
      <GoalRing goal={goal} size={104} />
      {goal.expected !== null && goal.pace !== 'done' && (
        <p className="mt-2 text-[11px] text-taupe-500">On pace: {goalValue(goal.expected, goal.unit)} by today</p>
      )}
      {goal.note && <p className="mt-1 line-clamp-2 text-xs italic text-taupe-600">“{goal.note}”</p>}
      {goal.can_edit && (
        <div className="absolute right-2 top-2 flex gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
          <button onClick={onEdit} className="rounded-lg p-1.5 text-taupe-500 hover:bg-paper-100 hover:text-ink" aria-label={`Edit ${goal.label}`}><Pencil className="h-3.5 w-3.5" /></button>
          <button onClick={onDelete} className="rounded-lg p-1.5 text-taupe-500 hover:bg-red-50 hover:text-red-600" aria-label={`Delete ${goal.label}`}><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      )}
      <span className="sr-only">{pace.label}</span>
    </div>
  )
}

function Section({ title, kicker, color, goals, onEdit, onDelete, empty }: {
  title: string; kicker: string; color?: string; goals: Goal[]; onEdit: (g: Goal) => void; onDelete: (g: Goal) => void; empty?: string
}) {
  return (
    <section>
      <div className="mb-3 flex items-center gap-2">
        {color && <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />}
        <p className="section-title !mb-0">{kicker}</p>
        <h2 className="text-xl text-ink" style={DISPLAY}>{title}</h2>
      </div>
      {goals.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {goals.map((g) => <GoalCard key={g.id} goal={g} onEdit={() => onEdit(g)} onDelete={() => onDelete(g)} />)}
        </div>
      ) : <p className="rounded-xl bg-paper-50 px-4 py-3 text-sm text-taupe-600">{empty ?? 'No goals yet.'}</p>}
    </section>
  )
}

function TeamsModal({ data, open, onClose, onSaved }: { data: GoalsData; open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [editing, setEditing] = useState<{ id?: string; name: string; color: string; members: string[] } | null>(null)
  const [saving, setSaving] = useState(false)
  const teamOf = new Map(data.teams.flatMap((t) => t.members.map((m) => [m.id, t.name] as const)))

  const save = async () => {
    if (!editing) return
    setSaving(true)
    try {
      const body = { name: editing.name, color: editing.color, member_ids: editing.members }
      if (editing.id) await send(`/api/cockpit/teams/${editing.id}`, 'PUT', body)
      else await send('/api/cockpit/teams', 'POST', body)
      toast.success('Team saved')
      setEditing(null)
      onSaved()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }
  const remove = async (id: string, name: string) => {
    if (!confirm(`Delete the team “${name}”? Its team goals are deleted too; people stay.`)) return
    try { await send(`/api/cockpit/teams/${id}`, 'DELETE'); toast.success('Team deleted'); onSaved() } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not delete') }
  }

  return (
    <Modal isOpen={open} onClose={() => { setEditing(null); onClose() }} title={editing ? (editing.id ? 'Edit team' : 'New team') : 'Teams'} size="lg">
      {editing ? (
        <div className="space-y-4">
          <div>
            <label className="label" htmlFor="team-name">Name</label>
            <input id="team-name" className="input" value={editing.name} maxLength={60} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Video, Social, Accounts" />
          </div>
          <div>
            <p className="label">Colour</p>
            <div className="flex flex-wrap gap-2">
              {TEAM_COLORS.map((c) => (
                <button key={c} type="button" onClick={() => setEditing({ ...editing, color: c })} aria-label={`Colour ${c}`}
                  className={cn('h-8 w-8 rounded-full ring-offset-2', editing.color === c && 'ring-2 ring-ink')} style={{ background: c }} />
              ))}
            </div>
          </div>
          <div>
            <p className="label">Who’s in it</p>
            <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-sand-300 p-2">
              {data.people.map((p) => {
                const on = editing.members.includes(p.id)
                const other = teamOf.get(p.id)
                return (
                  <label key={p.id} className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-paper-50">
                    <input type="checkbox" checked={on} onChange={() => setEditing({ ...editing, members: on ? editing.members.filter((x) => x !== p.id) : [...editing.members, p.id] })} />
                    <span className="flex-1 text-sm text-ink">{p.name}</span>
                    {other && other !== editing.name && <span className="text-xs text-taupe-500">now in {other}</span>}
                  </label>
                )
              })}
            </div>
            <p className="mt-1 text-xs text-taupe-500">Each person is in one team — ticking someone moves them here.</p>
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setEditing(null)}>Back</button>
            <button className="btn-primary" onClick={save} disabled={saving || !editing.name.trim()}>{saving ? 'Saving…' : 'Save team'}</button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {data.teams.length ? data.teams.map((t) => (
            <div key={t.id} className="flex items-center gap-3 rounded-xl border border-sand-300 p-3">
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: t.color }} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">{t.name}</p>
                <p className="truncate text-xs text-taupe-500">{t.members.map((m) => m.name).join(', ') || 'Nobody yet'}</p>
              </div>
              <button className="btn-ghost btn-sm" onClick={() => setEditing({ id: t.id, name: t.name, color: t.color, members: t.members.map((m) => m.id) })}>Edit</button>
              <button className="btn-ghost btn-sm text-red-600" onClick={() => remove(t.id, t.name)} aria-label={`Delete ${t.name}`}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          )) : <p className="text-sm text-taupe-600">No teams yet. Group people (e.g. Video, Social, Accounts) to give each team its own goals.</p>}
          <button className="btn-primary" onClick={() => setEditing({ name: '', color: TEAM_COLORS[data.teams.length % TEAM_COLORS.length], members: [] })}>
            <Plus className="h-4 w-4" /> New team
          </button>
        </div>
      )}
    </Modal>
  )
}

export default function GoalsPage() {
  const toast = useToast()
  const [month, setMonth] = useState<string | undefined>(undefined)
  const { data, error, loading, reload } = useGoals(month)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [teamsOpen, setTeamsOpen] = useState(false)

  const current = data?.month ?? month
  const thisMonth = data?.today.slice(0, 7)
  const editable = !!current && !!thisMonth && current >= shiftMonth(thisMonth, -1)

  const groups = useMemo(() => {
    if (!data) return null
    const company = data.goals.filter((g) => g.scope === 'company')
    const byTeam = data.teams.map((t) => ({ team: t, goals: data.goals.filter((g) => g.scope === 'team' && g.team_id === t.id) }))
    const mine = data.goals.filter((g) => g.scope === 'person' && g.user_id === data.me)
    const people = new Map<string, Goal[]>()
    for (const g of data.goals.filter((x) => x.scope === 'person' && x.user_id !== data.me)) {
      people.set(g.user_id!, [...(people.get(g.user_id!) ?? []), g])
    }
    return { company, byTeam, mine, people: Array.from(people.values()) }
  }, [data])

  const newDraft = (scope: Draft['scope'], extra: Partial<Draft> = {}): Draft => ({
    scope, team_id: data?.my_team_id ?? data?.teams[0]?.id ?? '', user_id: data?.me ?? '',
    metric: scope === 'company' && data?.can.finance ? 'revenue' : 'tasks_done', target: '', note: '', ...extra,
  })

  const save = async () => {
    if (!draft || !current) return
    setSaving(true)
    try {
      if (draft.id) await send(`/api/cockpit/goals/${draft.id}`, 'PUT', { target: Number(draft.target), note: draft.note })
      else await send('/api/cockpit/goals', 'POST', { ...draft, target: Number(draft.target), month: current })
      toast.success('Goal saved')
      setDraft(null)
      reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  const remove = async (g: Goal) => {
    if (!confirm(`Delete the ${scopeLabel(g)} goal “${g.label}”?`)) return
    try { await send(`/api/cockpit/goals/${g.id}`, 'DELETE'); toast.success('Goal deleted'); reload() } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not delete') }
  }

  const copyLast = async () => {
    if (!current) return
    try {
      const r = await send('/api/cockpit/goals', 'POST', { copy_from: shiftMonth(current, -1), month: current })
      toast.success(r.copied ? `Copied ${r.copied} goal${r.copied === 1 ? '' : 's'} from ${monthLabel(shiftMonth(current, -1), false)}` : 'Nothing new to copy')
      reload()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not copy') }
  }

  const edit = (g: Goal) => setDraft({ id: g.id, scope: g.scope, team_id: g.team_id ?? '', user_id: g.user_id ?? '', metric: g.metric, target: String(g.target), note: g.note ?? '' })
  const metricInfo = data?.metrics.find((m) => m.key === draft?.metric)
  const allowedMetrics = data?.metrics.filter((m) => !draft || m.scopes.includes(draft.scope)) ?? []

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-[220px] flex-1">
          <p className="section-title !mb-1">Targets that fill up as the month goes</p>
          <h1 className="text-4xl text-ink" style={DISPLAY}>Goals</h1>
        </div>
        <div className="flex items-center gap-1 rounded-xl bg-paper-100 p-1">
          <button className="rounded-lg p-1.5 hover:bg-white" aria-label="Previous month" onClick={() => current && setMonth(shiftMonth(current, -1))}><ChevronLeft className="h-4 w-4" /></button>
          <span className="min-w-[130px] text-center text-sm font-medium text-ink">{current ? monthLabel(current) : '…'}</span>
          <button className="rounded-lg p-1.5 hover:bg-white disabled:opacity-40" aria-label="Next month" disabled={!current || !thisMonth || current > thisMonth}
            onClick={() => current && setMonth(shiftMonth(current, 1))}><ChevronRight className="h-4 w-4" /></button>
        </div>
      </div>

      {data && editable && (
        <div className="flex flex-wrap gap-2">
          {data.can.manage && <button className="btn-primary btn-sm" onClick={() => setDraft(newDraft('company'))}><Plus className="h-3.5 w-3.5" /> Company goal</button>}
          {data.can.manage && data.teams.length > 0 && <button className="btn-secondary btn-sm" onClick={() => setDraft(newDraft('team'))}><Plus className="h-3.5 w-3.5" /> Team goal</button>}
          <button className="btn-secondary btn-sm" onClick={() => setDraft(newDraft('person'))}><Plus className="h-3.5 w-3.5" /> {data.can.manage ? 'Personal goal' : 'My goal'}</button>
          <button className="btn-ghost btn-sm" onClick={copyLast}><Copy className="h-3.5 w-3.5" /> Copy last month</button>
          {data.can.manage && <button className="btn-ghost btn-sm" onClick={() => setTeamsOpen(true)}><Users className="h-3.5 w-3.5" /> Teams</button>}
        </div>
      )}

      {loading && !data ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => <div key={i} className="card h-52 animate-pulse" />)}
        </div>
      ) : error && !data ? (
        <div className="card flex items-center justify-between gap-3 p-5 text-sm">
          <span className="text-taupe-600">{error}</span>
          <button className="btn-secondary btn-sm" onClick={reload}>Try again</button>
        </div>
      ) : data && groups ? (
        data.goals.length === 0 ? (
          <div className="card">
            <EmptyState icon={Target} title={`No goals for ${monthLabel(data.month)}`}
              helper={data.can.manage ? 'Set a revenue target, how many leads or videos you want, tasks done or hours tracked — for the company, a team, or one person.' : 'Set your own targets — tasks done, videos, hours or leads. Your manager can add team goals too.'}
              action={editable ? <button className="btn-primary" onClick={() => setDraft(newDraft(data.can.manage ? 'company' : 'person'))}><Plus className="h-4 w-4" /> Add a goal</button> : undefined} />
          </div>
        ) : (
          <>
            <Section kicker="Everyone" title="Company" goals={groups.company} onEdit={edit} onDelete={remove} empty="No company goals this month." />
            {groups.byTeam.filter((t) => t.goals.length || t.team.id === data.my_team_id).map(({ team, goals }) => (
              <Section key={team.id} kicker="Team" title={team.name} color={team.color} goals={goals} onEdit={edit} onDelete={remove} empty="No goals for this team yet." />
            ))}
            <Section kicker="You" title="My goals" goals={groups.mine} onEdit={edit} onDelete={remove} empty="No personal goals — add one to keep yourself on track." />
            {groups.people.map((gs) => (
              <Section key={gs[0].user_id!} kicker="Person" title={gs[0].user_name ?? 'Team member'} goals={gs} onEdit={edit} onDelete={remove} />
            ))}
          </>
        )
      ) : null}

      <Modal isOpen={!!draft} onClose={() => setDraft(null)} title={draft?.id ? 'Edit goal' : 'New goal'} size="md">
        {draft && data && (
          <div className="space-y-4">
            {!draft.id && (
              <>
                <div>
                  <p className="label">For</p>
                  <div className="flex gap-1 rounded-xl bg-paper-100 p-1">
                    {(['company', 'team', 'person'] as const).filter((s) => s === 'person' || data.can.manage).filter((s) => s !== 'team' || data.teams.length).map((s) => (
                      <button key={s} type="button" onClick={() => setDraft({ ...newDraft(s), target: draft.target })}
                        className={cn('flex-1 rounded-lg px-3 py-1.5 text-sm font-medium capitalize', draft.scope === s ? 'bg-white text-ink shadow-sm' : 'text-taupe-600')}>
                        {s === 'person' ? 'A person' : s}
                      </button>
                    ))}
                  </div>
                </div>
                {draft.scope === 'team' && (
                  <div>
                    <label className="label" htmlFor="goal-team">Team</label>
                    <select id="goal-team" className="input" value={draft.team_id} onChange={(e) => setDraft({ ...draft, team_id: e.target.value })}>
                      {data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                )}
                {draft.scope === 'person' && data.can.manage && (
                  <div>
                    <label className="label" htmlFor="goal-person">Person</label>
                    <select id="goal-person" className="input" value={draft.user_id} onChange={(e) => setDraft({ ...draft, user_id: e.target.value })}>
                      {data.people.map((p) => <option key={p.id} value={p.id}>{p.id === data.me ? `${p.name} (me)` : p.name}</option>)}
                    </select>
                  </div>
                )}
                <div>
                  <label className="label" htmlFor="goal-metric">What to measure</label>
                  <select id="goal-metric" className="input" value={draft.metric} onChange={(e) => setDraft({ ...draft, metric: e.target.value })}>
                    {allowedMetrics.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                  </select>
                  {draft.metric === 'videos' && <p className="mt-1 text-xs text-taupe-500">Counts finished tasks marked as a short or long video.</p>}
                  {draft.metric === 'revenue' && <p className="mt-1 text-xs text-taupe-500">Payments received this month, before VAT.</p>}
                </div>
              </>
            )}
            <div>
              <label className="label" htmlFor="goal-target">Target for {current ? monthLabel(current) : 'the month'}{metricInfo?.unit === 'AED' ? ' (AED)' : metricInfo?.unit === 'h' ? ' (hours)' : ''}</label>
              <input id="goal-target" className="input tabular-nums" type="number" inputMode="decimal" min={1} value={draft.target}
                onChange={(e) => setDraft({ ...draft, target: e.target.value })} placeholder={metricInfo?.unit === 'AED' ? '50000' : metricInfo?.unit === 'h' ? '160' : '20'} autoFocus />
            </div>
            <div>
              <label className="label" htmlFor="goal-note">Note (optional)</label>
              <input id="goal-note" className="input" maxLength={200} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="Why this target?" />
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setDraft(null)}>Cancel</button>
              <button className="btn-primary" onClick={save} disabled={saving || !(Number(draft.target) > 0)}>{saving ? 'Saving…' : 'Save goal'}</button>
            </div>
          </div>
        )}
      </Modal>

      {data && <TeamsModal data={data} open={teamsOpen} onClose={() => setTeamsOpen(false)} onSaved={reload} />}
    </div>
  )
}
