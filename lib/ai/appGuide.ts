/**
 * "Where is X / how do I Y" knowledge for Aether, so it can answer how-to
 * questions with real deep links instead of guessing. Keep in step with the
 * sidebar (components/sidebar.tsx) and the phone app's routes.
 *
 * `perm` hides an entry from people who can't open that page anyway.
 */

export interface GuideEntry {
  id: string
  title: string
  path: string            // website path (m3m.ae)
  app?: string            // where it lives in the phone app, in plain words
  perm?: string | string[] // any-of; owner/admin always pass
  managersOnly?: boolean
  keywords: string
  how: string
}

export const GUIDE: GuideEntry[] = [
  { id: 'dashboard', title: 'Dashboard', path: '/dashboard', app: 'Home tab', keywords: 'home overview kpi summary revenue chart', how: 'KPI cards, recent clients and invoices, revenue vs expenses. People with finance access also get **Record Expense** here (it can read a receipt photo with AI).' },
  { id: 'clients', title: 'Clients', path: '/clients', app: 'More → Clients', keywords: 'client list customers accounts add client new client company', how: 'All clients. **Add Client** (managers+) opens /clients/new — set Monthly Retainer and the auto-invoice tick there. **Generate Impact Reports** builds monthly reports.' },
  { id: 'client-detail', title: 'A client’s page', path: '/clients', app: 'More → Clients → tap a client', keywords: 'client page contacts notes onboarding statement portal invite drive folder', how: 'Open a client from /clients. Sections: Client Info, Contacts, Open Tasks, Account Statement, Contracts, Files, Media Coverage, Impact Reports, Notes, Onboarding, and the **Client Portal** card. Buttons: **Edit**, **Drive Folder**, **Ask Aether**.' },
  { id: 'portal-invite', title: 'Invite a client to the portal', path: '/clients', managersOnly: true, keywords: 'portal invite client login access resend view as', how: 'Open the client → **Client Portal** card → **Invite to portal** (the client needs an email on file first). Each portal user has **Resend** and **View as**.' },
  { id: 'retainer', title: 'Recurring retainer invoices', path: '/finance/invoices', perm: 'finance.read', keywords: 'retainer recurring monthly invoice automatic auto invoice', how: 'On the client form set **Monthly Retainer (AED)** and tick “Auto-generate and send this invoice every month”. A job runs on the 1st of each month at 06:00 and emails a sent invoice. To run it now: /finance/invoices → **Run Retainer Invoices**.' },
  { id: 'crm', title: 'CRM / leads pipeline', path: '/crm', app: 'More → CRM & leads', perm: ['leads.read', 'leads.write'], keywords: 'crm leads prospects pipeline stage won lost convert follow up facebook instagram google lead ads', how: 'Board and list views. **New Lead**; **Log** a call/meeting/note; **Won → Convert to Client**; **Mark Lost**; **Reopen**. **Lead sources** panel connects Facebook & Instagram Lead Ads and Google Ads lead forms.' },
  { id: 'projects', title: 'Projects', path: '/projects', app: 'More → Projects', keywords: 'project board milestones new project', how: '**New Project**. A project page has **Edit**, **Open board**, and Tasks / Files / Invoices / Activity sections.' },
  { id: 'tasks', title: 'Tasks', path: '/tasks', app: 'Tasks tab', keywords: 'task todo assign due board list feedback comment new task', how: '**New Task** (needs task-management permission — managers by default). Board and list views, “Show all statuses”, feedback comments on each task. Search with /tasks?q=word. Members can update the status of tasks assigned to them.' },
  { id: 'content', title: 'Content approvals', path: '/content', app: 'More → Content (Review)', keywords: 'content approval submit review forward client approve decline reel post video design deliverable', how: 'Staff: **Submit Content** (pick client, a manager, title, link). Manager: **Review** → **Forward to client** or **Send back**. The client approves or requests changes in their portal. Status flow: pending_manager → pending_client → client_approved / client_declined.' },
  { id: 'chat', title: 'Mesh Chat', path: '/chat', app: 'Chat tab', keywords: 'chat message dm group channel voice note', how: 'Staff messaging — new Direct / Group chat / Channel; attach files, voice notes, replies, reactions.' },
  { id: 'meetings', title: 'Meetings', path: '/meetings', app: 'More → Meetings', keywords: 'meeting schedule calendar google meet invite accept decline', how: '**Schedule Meeting** (needs meetings permission — managers by default) creates a Google Meet link and emails attendees. Everyone can **Join** and **Accept / Decline** their invites.' },
  { id: 'time', title: 'Time tracking', path: '/time', app: 'Time tab (team) / More → Time', keywords: 'time tracking timer hours log timesheet', how: '“What are you working on?” → pick project/task → **Start timer** / **Stop**, or **Add manually**. Weekly list + By project breakdown.' },
  { id: 'activity', title: 'Activity (Mesh Tracker)', path: '/activity', app: 'More → Activity', keywords: 'tracker screenshots activity desktop app monitor hours day view', how: 'Day view of the desktop Mesh Tracker (screenshots by hour). Managers see everyone; others see their own day. Download links for the Mac/Windows tracker are on the page.' },
  { id: 'approvals', title: 'Leave & expense requests', path: '/approvals', app: 'More → My requests & pay', keywords: 'leave time off vacation holiday sick reimbursement claim request approve reject', how: '**New Request** → Time off / leave, Expense reimbursement or Other (title, amount AED, dates, details). Managers **Approve** / **Reject** and the requester is notified. In the app, claim an expense by scanning the receipt (More → Scan).' },
  { id: 'requests', title: 'Client requests', path: '/requests', app: 'More → Client requests', keywords: 'client request ticket support portal request', how: 'Requests clients submit from their portal. Move them open → in progress → resolved → closed.' },
  { id: 'my-pay', title: 'My pay / payslips', path: '/my-pay', app: 'More → My requests & pay', keywords: 'my salary payslip pay slip my pay', how: 'Your own salary and payment history; **View** opens a payslip.' },
  { id: 'files', title: 'Files', path: '/files', app: 'More → Files', keywords: 'files upload drive version document storage', how: '**Upload File** (under 3 MB) or **Link a Drive file**. Each file has new versions, history, download, open in Drive.' },
  { id: 'contracts', title: 'Contracts', path: '/contracts', app: 'More → Contracts', keywords: 'contract agreement new contract', how: '**New Contract** or **Upload for signature**.' },
  { id: 'documents', title: 'Documents & e-signature', path: '/documents', app: 'More → Documents & e-sign', keywords: 'e-sign esign signature sign document studio pdf recipient', how: '**Upload Document** / **Upload for signature**, **Add recipient**, place signature fields, resend links, download the signed PDF + certificate. Document Studio (/documents/studio) writes documents from templates: **New Document**.' },
  { id: 'finance', title: 'Finance overview', path: '/finance', app: 'Money tab', perm: 'finance.read', keywords: 'finance money cash flow forecast overview', how: 'Invoices, Quotations, Expenses and Salaries cards plus a cash-flow forecast.' },
  { id: 'invoices', title: 'Invoices', path: '/finance/invoices', app: 'Money tab → Invoices', perm: 'finance.read', keywords: 'invoice bill new invoice send payment record payment partial paid overdue vat print pdf', how: '**New Invoice**, Send via Email, View/Print PDF, **Record Payment** (partial payments supported), **Run Retainer Invoices**.' },
  { id: 'quotations', title: 'Quotations', path: '/finance/quotations', app: 'More → Quotations', perm: 'finance.read', keywords: 'quote quotation proposal estimate convert to invoice accept', how: '**New Quote** → Send via Email → the client clicks **Sign & Accept** in their portal (or staff mark it accepted) → a manager clicks **Convert to invoice**, which makes a draft invoice.' },
  { id: 'expenses', title: 'Expenses', path: '/finance/expenses', app: 'More → Expenses (or Scan a receipt)', perm: 'finance.read', keywords: 'expense spend cost receipt recurring category log expense', how: '**Add Expense** (with a monthly recurring option). Or ask me — “log 500 AED for Facebook ads today” — and I’ll prepare it for you to confirm.' },
  { id: 'salaries', title: 'Salaries / payroll', path: '/finance/salaries', perm: ['payroll.read', 'payroll.write'], keywords: 'salary payroll run payroll pay staff', how: '**Set Salary**, **Run This Month’s Payroll**, record payments.' },
  { id: 'contractors', title: 'Contractors', path: '/contractors', perm: ['contractors.read', 'contractors.write'], keywords: 'contractor freelancer payment', how: '**Add Contractor**, open one to record payments and see history.' },
  { id: 'campaign', title: 'Campaign reports', path: '/campaign-reporting', app: 'More → Campaign reports', keywords: 'campaign report ads meta google performance analytics pdf schedule', how: 'Tabs: Performance, Campaigns, Creatives, Insights, Publish, Report history, Connections (managers). Generate a PDF, **Send report**, schedule reports, **Generate strategic analysis**.' },
  { id: 'creative-lab', title: 'Creative Lab', path: '/creative-lab', perm: ['creative.read', 'creative.write'], keywords: 'creative lab experiment ab test creative library intelligence', how: 'Experiments / Creative library / Intelligence. **New experiment**, **Plan refresh**.' },
  { id: 'media', title: 'Media coverage (PR)', path: '/media', perm: ['media.read', 'media.write'], keywords: 'pr media coverage placement press emv article', how: '**Log Placement**. Filter by client with /media?client=<id>.' },
  { id: 'knowledge', title: 'Knowledge base / SOPs', path: '/knowledge', app: 'More → Knowledge base', perm: ['kb.read', 'kb.write'], keywords: 'knowledge base sop process how we do article guide', how: 'Published SOPs and articles; **New Article** to write one. I can search these for you too.' },
  { id: 'team', title: 'Team & invites', path: '/team', app: 'More → Team', perm: 'team.manage', keywords: 'team invite member staff role archive remove view as access', how: '**Invite Member** (pick a role), **Manage Access**, **View as**, **Edit** → **Remove access and archive**.' },
  { id: 'permissions', title: 'Permissions matrix', path: '/settings/permissions', perm: 'settings.manage', keywords: 'permissions roles access matrix grant revoke', how: 'Click a cell to grant or revoke a permission for a role. Per-person overrides are on /team → Manage Access.' },
  { id: 'settings', title: 'Agency settings', path: '/settings', perm: 'settings.manage', keywords: 'settings company bank details invoice defaults trn', how: 'Company information, bank account details, invoice/quotation defaults → **Save Settings**. Links to Permissions, Automations, Integrations, Onboarding Templates, Activity Log.' },
  { id: 'automations', title: 'Workflow automations', path: '/settings/automations', perm: 'settings.manage', keywords: 'automation workflow rule trigger zap', how: '**New workflow** → add actions/conditions → **Test**. Run history tab shows what fired.' },
  { id: 'integrations', title: 'Integrations (Google Calendar)', path: '/settings/integrations', perm: 'settings.manage', keywords: 'google calendar integration connect meet', how: '**Connect Google Calendar** so meetings get Google Meet links automatically.' },
  { id: 'onboarding', title: 'Onboarding templates', path: '/settings/onboarding-templates', perm: 'settings.manage', keywords: 'onboarding checklist template new client steps', how: '**New Template**; apply it from a client’s Onboarding section.' },
  { id: 'audit', title: 'Activity log (audit)', path: '/settings/activity', perm: 'settings.manage', keywords: 'audit log who changed history', how: 'Who changed what, and when.' },
  { id: 'profile', title: 'My profile & notifications', path: '/profile', app: 'More → tap your name', keywords: 'profile photo name notification email preferences', how: 'Edit your name and photo. Email notification toggles are at /notification-preferences.' },
  { id: 'aether', title: 'Aether (me)', path: '/dashboard', app: 'More → Ask Aether', keywords: 'aether ai assistant voice mic', how: 'Open me from the cyan avatar bottom-right on any page (or More → Ask Aether in the app). Tap the mic to talk. I can look up clients, tasks, content, money (if you have finance access), leads and meetings, do exact maths, and prepare tasks/expenses/leads for you to confirm.' },
]

function allowed(e: GuideEntry, role: string, perms: Set<string>) {
  if (role === 'owner' || role === 'admin') return true
  if (e.managersOnly && role !== 'manager') return false
  if (!e.perm) return true
  const list = Array.isArray(e.perm) ? e.perm : [e.perm]
  return list.some(p => perms.has(p))
}

/** Best-matching guide entries for a free-text question, limited to what this user can open. */
export function searchGuide(query: string, role: string, perms: Set<string>, limit = 4) {
  const words = (query ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2)
  const scored = GUIDE.filter(e => allowed(e, role, perms)).map(e => {
    const hay = `${e.title} ${e.keywords} ${e.how}`.toLowerCase()
    let score = 0
    for (const w of words) {
      if (e.keywords.includes(w)) score += 3
      else if (e.title.toLowerCase().includes(w)) score += 3
      else if (hay.includes(w)) score += 1
      else if (w.endsWith('s') && hay.includes(w.slice(0, -1))) score += 1
    }
    return { e, score }
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit)
  return scored.map(({ e }) => ({ title: e.title, link: e.path, in_phone_app: e.app ?? 'opens the website page', how: e.how }))
}

/** One-line sitemap of pages this user can open — embedded in the system prompt. */
export function sitemapFor(role: string, perms: Set<string>) {
  const seen = new Set<string>()
  return GUIDE.filter(e => allowed(e, role, perms) && !seen.has(e.path) && seen.add(e.path))
    .map(e => `${e.title} ${e.path}`).join(' · ')
}
