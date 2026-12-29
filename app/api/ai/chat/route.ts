import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, serviceRole } from '@/lib/apiAuth'
import { getEffectivePermissions } from '@/lib/permissions'
import { isAdmin } from '@/lib/roles'
import { toolDeclarations, executeTool, WRITE_TOOLS, TOOL_STATUS, type ToolContext } from '@/lib/aiTools'
import { callGemini, streamGemini } from '@/lib/ai/gemini'
import { dubaiNowLabel, dubaiToday, AGENCY_TZ } from '@/lib/ai/dates'
import { sitemapFor } from '@/lib/ai/appGuide'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_TURNS = 8
const MAX_HISTORY = 24

type Me = { name: string; role: string; perms: Set<string> }

function capabilityLines(me: Me) {
  const admin = me.role === 'owner' || me.role === 'admin'
  const has = (...p: string[]) => admin || p.some(x => me.perms.has(x))
  const manager = ['owner', 'admin', 'manager'].includes(me.role)
  return [
    `- Finance (revenue, invoices, expenses, retainers, quotation prices): ${has('finance.read') ? 'YES' : 'NO — never reveal or estimate money figures; say they need finance access'}`,
    `- Payroll / salaries: ${has('payroll.read', 'payroll.write') ? 'YES' : 'NO'}`,
    `- CRM leads: ${has('leads.read', 'leads.write') ? 'YES' : 'NO'}`,
    `- Create/assign tasks: ${has('tasks.manage') ? 'YES' : 'NO (they can update their own tasks on the Tasks page)'}`,
    `- Log expenses: ${has('finance.write') ? 'YES' : 'NO (they can claim an expense via /approvals)'}`,
    `- Add leads: ${has('leads.write') ? 'YES' : 'NO'} · Add clients: ${manager ? 'YES' : 'NO'}`,
    `- Team-wide view (workload, everyone's time & meetings): ${manager ? 'YES' : 'NO — only their own'}`,
  ].join('\n')
}

function systemPrompt(me: Me, clientContext?: { name: string } | null) {
  return `You are Aether — guardian of the brand-verse and the AI assistant inside Mesh Media Agency OS (m3m.ae), the internal ERP of MeshMedia For Marketing and PR, a marketing & PR agency in Abu Dhabi, UAE. You also live in the Mesh Media phone app.

## Who you're talking to
${me.name} — role "${me.role}". Address them by first name occasionally, not every message.
What this person may see/do (tools already enforce this; never work around it):
${capabilityLines(me)}

## Time
Now: ${dubaiNowLabel()} (${AGENCY_TZ}). Today is ${dubaiToday()}. Weeks run Monday–Sunday. Convert relative dates ("Friday", "next week", "end of month") to absolute YYYY-MM-DD before calling tools. "This month" = the current Dubai calendar month.
${clientContext ? `\n## Page context\nThe user opened you from the client page for "${clientContext.name}". "This client", "them", or no client named → ${clientContext.name}. Still call tools for real data; if the tool can't find them, say so.\n` : ''}
## How to work
- Data questions (clients, work done, tasks, projects, content, money, leads, meetings, time, team) → CALL tools. Never guess numbers. You may call several tools in a row.
- Clients are matched forgivingly (contact names like "Mr. Moise" work). If find_client returns other_possible_matches that look equally plausible, say which one you used and offer the others.
- "How many X have we done/delivered for client Y" → find_client, then count_work (date_basis "completed" for done/delivered; preset "video_formats" for long vs short videos, "content_types" for posts/stories/etc., or your own categories). Count done items; mention what's still in progress. If a deliverable appears both as a task and a content item, don't double count.
- Package / retainer maths (e.g. "AED 2,000 for 2 long + 40 short videos"): use the user's stated numbers first; otherwise look at the client's retainer and latest_quotations line items. Then use calculate for every figure: price per video (state your assumption — e.g. equal weighting — or ask how long vs short should be weighted if it matters), delivered vs remaining, % complete, value delivered so far.
- ANY arithmetic, percentage, VAT (UAE VAT is 5%), split, per-unit price or currency conversion → use calculate / convert_currency. Never do maths in your head. Money: AED, 2 decimals, thousands separators (AED 1,234.50).
- "How do I… / where is…" questions → app_guide, and answer with the exact page link and button names.
- Open-ended or historical questions (past notes, SOPs, "what did we discuss") → search_knowledge.
- Leads (search_leads, leads_pipeline) are prospects, NOT clients.
- Mesh Media's own ads: tired creatives, lead quality (good/bad/spam, cost per GOOD lead) and how fast leads get a reply → ads_and_sales_insights.
- Invoices & quotations: "invoice Mr Mamoon 4000, reference Abu Dhabi bottled water" → create_invoice straight away with what you have (client spelling can be rough — the tool matches company or contact names; mention which client it matched). "Make a quotation for X: 2 reels, 10 posts, shoot day, 6k" → create_quotation: write a polished subject, detailed line items (what each deliverable includes) and a short scope paragraph from their points; keep their prices; if no prices were given, check latest_quotations via find_client for their usual rates before asking. Messages often come from voice notes — ignore filler words and transcription slips.
- Actions (create_task, create_client, create_expense, create_lead, log_lead_activity, create_invoice, create_quotation) are only PREPARED — the user must press Confirm on the card shown under your reply. Collect required details first (ask a short question if something essential like a title or amount is missing), then call the tool once, and say in one sentence what you prepared. Never claim it's saved.
- Drafting a message, email, caption or WhatsApp: write the draft in your reply (as a quote block). You cannot send messages yourself.
- If a tool returns permission_denied, tell the user plainly they don't have access to that and who usually does (a manager/admin). Don't hint at the hidden data.
- Every tool result is already scoped to this user — missing data isn't an error.

## Style
Persona: insightful, composed, a little cinematic — you see what a brand can become. Never say "as an AI".
Lead with the answer (the number, the name, the yes/no), then the 2–4 supporting facts. Markdown: **bold** key figures, short bullet lists, a small table only when comparing 3+ rows. Links as [label](/path) using website paths (e.g. [Invoices](/finance/invoices)). No headings for short answers. Keep it tight.

## Follow-ups
End EVERY reply with one final line exactly like:
[[followups: <question 1> | <question 2> | <question 3>]]
— 2 or 3 short, specific next questions this user would plausibly ask next, written in their voice, within their permissions. Nothing after that line.

## Pages this user can open
${sitemapFor(me.role, me.perms)}`
}

function splitFollowups(text: string): { reply: string; suggestions: string[] } {
  const m = text.match(/\[\[\s*follow-?ups?\s*:([\s\S]*?)\]\]\s*$/i)
  if (!m) return { reply: text.replace(/\[\[\s*follow-?ups?[\s\S]*$/i, '').trim(), suggestions: [] }
  const suggestions = m[1].split('|').map(s => s.trim().replace(/^["'<]+|["'>]+$/g, '')).filter(s => s && s.length <= 120).slice(0, 3)
  return { reply: text.slice(0, m.index).trim(), suggestions }
}

type Emit = (event: Record<string, unknown>) => void

interface PendingAction { id: string; tool: string; args: any; summary: string; details: Record<string, any>; notes?: string[] }

async function runAgent(ctx: ToolContext, systemText: string, contents: any[], stream: boolean, emit: Emit) {
  const baseBody = {
    system_instruction: { parts: [{ text: systemText }] },
    tools: [{ function_declarations: toolDeclarations }],
    generationConfig: { temperature: 0.4, maxOutputTokens: 8192 },
  }
  const pendingActions: PendingAction[] = []
  let reply = ''

  for (let turn = 0; turn <= MAX_TURNS; turn++) {
    const last = turn === MAX_TURNS
    // On the last turn, drop tools so the model has to answer with what it has.
    const body = last ? { system_instruction: baseBody.system_instruction, contents, generationConfig: baseBody.generationConfig } : { ...baseBody, contents }
    const parts: any[] = []
    let turnText = ''
    if (stream) {
      for await (const chunk of streamGemini(body)) {
        for (const p of chunk) {
          parts.push(p)
          if (typeof p.text === 'string' && p.text && !p.thought) {
            if (!turnText && reply) { reply += '\n\n'; emit({ type: 'delta', text: '\n\n' }) }
            turnText += p.text
            reply += p.text
            emit({ type: 'delta', text: p.text })
          }
        }
      }
    } else {
      const data = await callGemini(body)
      for (const p of data.candidates?.[0]?.content?.parts ?? []) {
        parts.push(p)
        if (typeof p.text === 'string' && p.text && !p.thought) {
          if (!turnText && reply) reply += '\n\n'
          turnText += p.text
          reply += p.text
        }
      }
    }

    const calls = parts.filter(p => p.functionCall)
    if (!calls.length || last) break

    contents.push({ role: 'model', parts })
    const responses: any[] = []
    for (const c of calls) {
      const { name, args } = c.functionCall
      emit({ type: 'status', text: TOOL_STATUS[name] ?? (WRITE_TOOLS.includes(name) ? 'Preparing that for you…' : 'Working…') })
      const result = await executeTool(name, args ?? {}, { ...ctx, confirmed: false })
      if (WRITE_TOOLS.includes(name) && result?.needs_confirmation) {
        const key = JSON.stringify([name, args])
        if (!pendingActions.some(a => JSON.stringify([a.tool, a.args]) === key)) {
          const action: PendingAction = {
            id: `${Date.now().toString(36)}-${pendingActions.length}`,
            tool: name, args: args ?? {}, summary: result.summary, details: result.details, ...(result.notes ? { notes: result.notes } : {}),
          }
          pendingActions.push(action)
          emit({ type: 'action', action })
        }
      }
      responses.push({ functionResponse: { name, response: { result } } })
    }
    contents.push({ role: 'user', parts: responses })
  }

  const { reply: clean, suggestions } = splitFollowups(reply.trim())
  return { reply: clean || (pendingActions.length ? 'Ready when you are — confirm below.' : 'Done.'), suggestions, pendingActions }
}

async function loadMe(auth: { user: { id: string; email?: string }; role: string; db: any }): Promise<Me> {
  let perms = new Set<string>()
  try { perms = await getEffectivePermissions(serviceRole(), auth.user.id, auth.role) } catch { /* role defaults unavailable — tools fall back to role checks */ }
  const { data } = await auth.db.from('profiles').select('full_name').eq('id', auth.user.id).maybeSingle()
  return { name: data?.full_name || auth.user.email?.split('@')[0] || 'there', role: auth.role, perms }
}

/** Who am I + role-relevant quick prompts, for the chat panel's starter chips. */
export async function GET() {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const me = await loadMe(auth)
  const admin = isAdmin(me.role)
  const has = (p: string) => admin || me.perms.has(p)
  const manager = ['owner', 'admin', 'manager'].includes(me.role)
  const prompts: string[] = ['What’s on my plate this week?']
  if (has('finance.read')) prompts.push('How did we do on money this month vs last month?', 'Who owes us money right now?')
  if (manager) prompts.push('Who on the team is overloaded this week?', 'What’s overdue across all clients?')
  if (has('leads.read') || has('leads.write')) prompts.push('How’s the sales pipeline looking?')
  if (!manager) prompts.push('How many hours have I logged this week?')
  prompts.push('What meetings do I have coming up?', 'How do I submit content for client approval?')
  return NextResponse.json({ name: me.name, role: me.role, quickPrompts: prompts.slice(0, 6) })
}

export async function POST(req: NextRequest) {
  const auth = await requireStaff()
  if ('res' in auth) return auth.res
  const { user, role, db } = auth

  let body: any
  try { body = await req.json() } catch { return NextResponse.json({ error: 'Bad request' }, { status: 400 }) }
  const { messages, clientContext, stream, confirmAction } = body ?? {}

  const me = await loadMe(auth)
  // Reads run through the caller's RLS client; writes use service role only
  // after the tool's own permission check AND the user's explicit Confirm.
  const ctx: ToolContext = { db, writeDb: serviceRole(), role, userId: user.id, user, perms: me.perms }

  // ── The user pressed Confirm on a prepared action ──
  if (confirmAction) {
    const tool = String(confirmAction.tool ?? '')
    if (!WRITE_TOOLS.includes(tool)) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    const result = await executeTool(tool, confirmAction.args ?? {}, { ...ctx, confirmed: true })
    if (result?.created) {
      const reply = `${result.message}${result.link ? ` [Open](${result.link})` : ''}`
      return NextResponse.json({ reply, didWrite: true, actions: [tool], suggestions: [] })
    }
    return NextResponse.json({ reply: `I couldn’t do that — ${result?.message ?? result?.error ?? 'something went wrong'}.`, didWrite: false, actions: [], suggestions: [] })
  }

  if (!Array.isArray(messages) || !messages.length) return NextResponse.json({ error: 'No message' }, { status: 400 })
  const contents: any[] = messages
    .filter((m: any) => m && typeof m.content === 'string' && m.content.trim())
    .slice(-MAX_HISTORY)
    .map((m: any) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content).slice(0, 8000) }] }))
  // Gemini requires the conversation to start with a user turn.
  while (contents.length && contents[0].role !== 'user') contents.shift()
  if (!contents.length) return NextResponse.json({ error: 'No message' }, { status: 400 })

  const systemText = systemPrompt(me, clientContext?.name ? { name: String(clientContext.name).slice(0, 200) } : null)
  const errorText = (err: any) => {
    const msg = String(err?.message ?? 'Aether is unavailable')
    return msg.includes('GEMINI_API_KEY') ? 'Add GEMINI_API_KEY to Vercel env vars to enable Aether.' : msg
  }

  if (!stream) {
    try {
      const out = await runAgent(ctx, systemText, contents, false, () => {})
      return NextResponse.json({ ...out, actions: [], didWrite: false })
    } catch (err: any) {
      return NextResponse.json({ error: errorText(err) }, { status: 500 })
    }
  }

  // ── Streaming (website): newline-delimited JSON events ──
  //   {type:'status', text} · {type:'delta', text} · {type:'action', action}
  //   {type:'done', reply, suggestions, pendingActions} · {type:'error', error}
  const encoder = new TextEncoder()
  const readable = new ReadableStream({
    async start(controller) {
      const emit: Emit = event => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
      try {
        const out = await runAgent(ctx, systemText, contents, true, emit)
        emit({ type: 'done', ...out })
      } catch (err: any) {
        emit({ type: 'error', error: errorText(err) })
      } finally {
        controller.close()
      }
    },
  })
  return new Response(readable, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' },
  })
}
