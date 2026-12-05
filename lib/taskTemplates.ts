import { DELIVERABLE_LABELS, normalizeDeliverableType, type DeliverableType } from '@/lib/taskDeliverables'
import { addDays, dubaiToday, isIsoDay, isMonth, monthLabel, monthRange, nextWorkingDay, workingDaysBetween } from '@/lib/taskDates'

/**
 * Task templates: a named list of task lines that creates many tasks at once
 * (e.g. a client's monthly content package). Pure functions — shared by the
 * preview and create routes, so what you preview is exactly what's created.
 */

export type Priority = 'low' | 'medium' | 'high' | 'urgent'
const PRIORITIES: Priority[] = ['low', 'medium', 'high', 'urgent']

export type TemplateLine = {
  /** May use {client}, {month}, {n} and {qty}. */
  title: string
  description?: string | null
  deliverable_type?: DeliverableType | null
  /** How many tasks this line makes (0 = skip it this time). */
  quantity: number
  priority: Priority
  /** Always this person… */
  assignee_id?: string | null
  /** …or whoever is picked for this role when the template is used ("Video editor"). */
  role?: string | null
  /** Days after the start (moved off weekends). null = spread evenly over the period's working days. */
  due_offset?: number | null
}

export type TemplatePeriod = 'none' | 'month'

export type TemplateDef = {
  id: string
  name: string
  description: string | null
  period: TemplatePeriod
  lines: TemplateLine[]
  builtin?: boolean
}

export const MAX_TEMPLATE_LINES = 40
export const MAX_LINE_QUANTITY = 200
export const MAX_TASKS_PER_APPLY = 300

export const BUILTIN_MONTHLY_PACKAGE_ID = 'builtin:monthly-package'

const packageLine = (type: DeliverableType, role: string): TemplateLine => ({
  title: `{client} · ${DELIVERABLE_LABELS[type]} {n}/{qty}`,
  deliverable_type: type,
  quantity: 0,
  priority: 'medium',
  role,
  due_offset: null,
})

/** Built-in: pick a client, a month and how many of each deliverable — the
 *  tasks are spread evenly across that month's working days (Mon–Fri). */
export const MONTHLY_PACKAGE: TemplateDef = {
  id: BUILTIN_MONTHLY_PACKAGE_ID,
  name: 'Monthly content package',
  description: 'Pick a client, a month and how many of each deliverable (e.g. 40 short videos, 2 long videos). Due dates are spread evenly over the month’s working days.',
  period: 'month',
  builtin: true,
  lines: [
    packageLine('short_video', 'Video editor'),
    packageLine('long_video', 'Video editor'),
    packageLine('static_post', 'Designer'),
    packageLine('carousel', 'Designer'),
    packageLine('story', 'Designer'),
    packageLine('photo_shoot', 'Photographer'),
  ],
}

export const BUILTIN_TEMPLATES: TemplateDef[] = [MONTHLY_PACKAGE]

const cleanText = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

/** Validates template lines from a request body. Throws a friendly Error. */
export function parseTemplateLines(input: unknown): TemplateLine[] {
  if (!Array.isArray(input) || input.length === 0) throw new Error('Add at least one task line')
  if (input.length > MAX_TEMPLATE_LINES) throw new Error(`A template can have up to ${MAX_TEMPLATE_LINES} lines`)
  return input.map((raw, i) => {
    const line = (raw ?? {}) as Record<string, unknown>
    const title = cleanText(line.title, 200)
    if (!title) throw new Error(`Line ${i + 1} needs a title`)
    const quantity = line.quantity == null || line.quantity === '' ? 1 : Number(line.quantity)
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_LINE_QUANTITY) throw new Error(`Line ${i + 1}: quantity must be 0–${MAX_LINE_QUANTITY}`)
    const priority = PRIORITIES.includes(line.priority as Priority) ? (line.priority as Priority) : 'medium'
    const offset = line.due_offset == null || line.due_offset === '' ? null : Number(line.due_offset)
    if (offset !== null && (!Number.isInteger(offset) || offset < 0 || offset > 365)) throw new Error(`Line ${i + 1}: due offset must be 0–365 days`)
    let deliverable_type: DeliverableType | null
    try {
      deliverable_type = normalizeDeliverableType(line.deliverable_type)
    } catch {
      throw new Error(`Line ${i + 1}: choose a deliverable type from the list`)
    }
    const assignee = typeof line.assignee_id === 'string' && line.assignee_id ? line.assignee_id : null
    return {
      title,
      description: cleanText(line.description, 4000) || null,
      deliverable_type,
      quantity,
      priority,
      assignee_id: assignee,
      role: assignee ? null : cleanText(line.role, 60) || null,
      due_offset: offset,
    }
  })
}

export type ApplyInput = {
  client_id: string | null
  project_id: string | null
  /** period 'month': which month (YYYY-MM). */
  month: string | null
  /** period 'none': start (default today) and end of the spread window. */
  start: string | null
  end: string | null
  /** Line index → how many (overrides the template's quantity). */
  quantities: Record<string, number>
  /** Who shares lines that have no fixed person/role (round-robin). */
  people: string[]
  /** Role → people for it (round-robin). */
  role_people: Record<string, string[]>
  visibility: 'team' | 'managers'
}

const ids = (value: unknown) =>
  Array.isArray(value) ? Array.from(new Set(value.filter((v): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)))).slice(0, 50) : []

export function parseApplyInput(body: Record<string, unknown>): ApplyInput {
  const quantities: Record<string, number> = {}
  if (body.quantities && typeof body.quantities === 'object') {
    for (const [k, v] of Object.entries(body.quantities as Record<string, unknown>)) {
      const n = Number(v)
      if (!/^\d+$/.test(k)) continue
      if (!Number.isInteger(n) || n < 0 || n > MAX_LINE_QUANTITY) throw new Error(`Quantities must be 0–${MAX_LINE_QUANTITY}`)
      quantities[k] = n
    }
  }
  const role_people: Record<string, string[]> = {}
  if (body.role_people && typeof body.role_people === 'object') {
    for (const [role, list] of Object.entries(body.role_people as Record<string, unknown>)) {
      const people = ids(list)
      if (people.length) role_people[role.slice(0, 60)] = people
    }
  }
  if (body.month != null && body.month !== '' && !isMonth(body.month)) throw new Error('Choose a month')
  if (body.start != null && body.start !== '' && !isIsoDay(body.start)) throw new Error('Choose a start date')
  if (body.end != null && body.end !== '' && !isIsoDay(body.end)) throw new Error('Choose an end date')
  const visibility = body.visibility === 'managers' ? 'managers' : 'team'
  return {
    client_id: typeof body.client_id === 'string' && body.client_id ? body.client_id : null,
    project_id: typeof body.project_id === 'string' && body.project_id ? body.project_id : null,
    month: (body.month as string) || null,
    start: (body.start as string) || null,
    end: (body.end as string) || null,
    quantities,
    people: ids(body.people),
    role_people,
    visibility,
  }
}

export type PlannedTask = {
  title: string
  description: string | null
  deliverable_type: DeliverableType | null
  priority: Priority
  due_date: string
  assigned_to: string | null
  line: number
  n: number
}

export type Plan = {
  start: string
  end: string
  label: string
  tasks: PlannedTask[]
  /** Everyone the plan assigns work to (to validate). */
  assignees: string[]
}

/** The working window the plan spreads tasks over. Throws a friendly Error. */
export function planWindow(def: Pick<TemplateDef, 'period' | 'lines'>, input: Pick<ApplyInput, 'month' | 'start' | 'end'>, today = dubaiToday()) {
  if (def.period === 'month') {
    const month = input.month ?? today.slice(0, 7)
    if (month < today.slice(0, 7)) throw new Error('Choose this month or a later one')
    const range = monthRange(month)
    // This month: nothing can be due in the past, so spread from today.
    return { start: range.start < today ? today : range.start, end: range.end, label: monthLabel(month), month }
  }
  const start = input.start ?? today
  if (start < today) throw new Error('The start date can’t be in the past')
  const longest = Math.max(0, ...def.lines.map((l) => l.due_offset ?? 0))
  const end = input.end ?? addDays(start, Math.max(13, longest))
  if (end < start) throw new Error('The end date must be after the start date')
  if (end > addDays(start, 366)) throw new Error('Keep the window under a year')
  return { start, end, label: '', month: start.slice(0, 7) }
}

const fill = (template: string, vars: { client: string; month: string; n: number; qty: number }) => {
  let title = (vars.qty === 1 ? template.replace(/\s*\{n\}\s*\/\s*\{qty\}/g, '') : template)
    .replace(/\{client\}/g, vars.client)
    .replace(/\{month\}/g, vars.month)
    .replace(/\{n\}/g, String(vars.n))
    .replace(/\{qty\}/g, String(vars.qty))
  // "{client} · Reel" with no client → "Reel".
  title = title.replace(/^\s*[·\-–—|:]\s*/, '').replace(/\s*[·\-–—|:]\s*$/, '').replace(/\s{2,}/g, ' ').trim()
  if (vars.qty > 1 && !/\{n\}/.test(template)) title = `${title} ${vars.n}/${vars.qty}`
  return title.slice(0, 250) || 'Task'
}

/**
 * Lays out every task the template makes: titles, deliverable types,
 * due dates (offset, or spread evenly over the window's working days) and
 * assignees (fixed person → role pool → shared pool, round-robin).
 */
export function planTasks(def: TemplateDef, input: ApplyInput, ctx: { clientName: string | null; today?: string }): Plan {
  const window = planWindow(def, input, ctx.today)
  const workdays = workingDaysBetween(window.start, window.end)
  if (!workdays.length) workdays.push(nextWorkingDay(window.start))
  const vars = { client: ctx.clientName ?? '', month: window.label || monthLabel(window.month) }

  const counters = new Map<string, number>()
  const pick = (pool: string[], key: string) => {
    const i = counters.get(key) ?? 0
    counters.set(key, i + 1)
    return pool[i % pool.length]
  }

  const tasks: PlannedTask[] = []
  def.lines.forEach((line, lineIndex) => {
    const qty = input.quantities[String(lineIndex)] ?? line.quantity
    for (let i = 0; i < qty; i++) {
      let due: string
      if (line.due_offset == null) {
        const idx = Math.min(workdays.length - 1, Math.max(0, Math.round(((i + 1) * workdays.length) / qty) - 1))
        due = workdays[idx]
      } else {
        due = nextWorkingDay(addDays(window.start, line.due_offset))
      }
      let assignee: string | null = null
      if (line.assignee_id) assignee = line.assignee_id
      else if (line.role && input.role_people[line.role]?.length) assignee = pick(input.role_people[line.role], `role:${line.role}`)
      else if (input.people.length) assignee = pick(input.people, 'people')
      tasks.push({
        title: fill(line.title, { ...vars, n: i + 1, qty }),
        description: line.description ?? null,
        deliverable_type: line.deliverable_type ?? null,
        priority: line.priority,
        due_date: due,
        assigned_to: assignee,
        line: lineIndex,
        n: i + 1,
      })
      if (tasks.length > MAX_TASKS_PER_APPLY) throw new Error(`That’s more than ${MAX_TASKS_PER_APPLY} tasks — lower the quantities`)
    }
  })
  tasks.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.line - b.line || a.n - b.n)
  return {
    start: window.start,
    end: window.end,
    label: window.label,
    tasks,
    assignees: Array.from(new Set(tasks.map((t) => t.assigned_to).filter((id): id is string => !!id))),
  }
}

/** Distinct roles the template asks for (to show "who does what" pickers). */
export const templateRoles = (def: Pick<TemplateDef, 'lines'>) =>
  Array.from(new Set(def.lines.map((l) => (l.assignee_id ? null : l.role)).filter((r): r is string => !!r)))

/** A database row → TemplateDef (bad lines are dropped rather than breaking the list). */
export function templateFromRow(row: { id: string; name: string; description: string | null; period: string; lines: unknown }): TemplateDef {
  let lines: TemplateLine[] = []
  try {
    lines = parseTemplateLines(row.lines)
  } catch {
    lines = []
  }
  return { id: row.id, name: row.name, description: row.description, period: row.period === 'month' ? 'month' : 'none', lines }
}
