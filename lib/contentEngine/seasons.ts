import { addDays, daysBetween, dubaiToday, monthRange } from '@/lib/taskDates'

/**
 * UAE / Gulf marketing calendar (late 2026 → early 2028) with a campaign
 * template per occasion. Pure data + helpers — shared by the website, the
 * phone app (via /api/seasons) and Aether's monthly content plan.
 *
 * Islamic dates follow the moon and are ESTIMATES (marked `estimate: true`);
 * the UAE confirms them a day or two before. Festival dates (DSF / DSS) are
 * also estimates until the organisers publish them.
 */

export type SeasonCategory = 'islamic' | 'national' | 'retail' | 'global' | 'family' | 'cultural' | 'event'

export type SeasonTemplate = {
  /** One line: what the moment means for brands. */
  summary: string
  /** Campaign ideas (concepts a client could run). */
  ideas: string[]
  /** Content angles for individual posts / videos. */
  angles: string[]
  /** Formats that tend to fit. */
  formats: string[]
  /** Cultural care points. */
  cautions: string[]
}

export type Season = {
  key: string
  name: string
  /** YYYY-MM-DD (first day). */
  date: string
  /** Last day for multi-day seasons. */
  end?: string
  category: SeasonCategory
  /** Lunar / organiser-dependent date. */
  estimate: boolean
  /** Start preparing this many days before `date`. */
  lead_days: number
  /** Industries it suits best; empty = everyone. Matched against clients.industry. */
  industries: string[]
  template: SeasonTemplate
}

/* ─────────────────────────── templates ─────────────────────────── */

const T = {
  ramadan: {
    summary: 'The biggest content month of the year in the Gulf — evenings, family, generosity and reflection. Screen time peaks after iftar and late at night.',
    ideas: ['Iftar / suhoor offers and set menus', 'Giving-back campaign (meals, donations, staff volunteering)', 'Ramadan night-time series posted after iftar', 'Behind-the-scenes of the team preparing for Ramadan', 'Limited Ramadan edition product or packaging'],
    angles: ['“What iftar looks like at …”', 'Family moments and gatherings', 'Countdown to Eid', 'Slow, calm, cinematic visuals with lanterns and warm light', 'Gifting guides for Ramadan visits'],
    formats: ['Short vertical videos posted 8pm–1am', 'Carousels for gift guides and menus', 'Stories with countdown stickers'],
    cautions: ['No eating / drinking on camera in daytime scenes', 'Modest wardrobe and respectful tone; avoid loud party energy', 'Shift posting to after iftar (≈ 7pm) and late night', 'Avoid music-heavy edits for religious themes'],
  },
  eid: {
    summary: 'Celebration, new clothes, family visits and gifting — short, joyful, high-energy window right after a long campaign month.',
    ideas: ['Eid greeting film from the brand', 'Eid gifting / Eidiya offers', 'Eid outfits, looks and hosting guides', 'Weekend-of-Eid events and opening hours'],
    angles: ['“Eid Mubarak from our family to yours”', 'Get-ready-with-me for Eid', 'Kids and Eidiya moments', 'Before / after Eid preparations'],
    formats: ['Greeting video (6–15s)', 'Carousel gift guide', 'Stories with opening hours and offers'],
    cautions: ['Publish the greeting the morning of Eid (date is confirmed by moon sighting — have two versions ready)', 'Keep visuals festive but modest'],
  },
  eidAdha: {
    summary: 'Second Eid of the year around Hajj — generosity, family and travel; long public holiday.',
    ideas: ['Eid greeting film', 'Holiday staycation / travel offers', 'Charity / sharing campaign', 'Holiday opening hours and delivery cut-offs'],
    angles: ['Togetherness and sharing', 'Holiday plans in the UAE', 'Traditional food and hosting'],
    formats: ['Greeting video', 'Stories with hours', 'Carousel “things to do this Eid”'],
    cautions: ['Avoid graphic imagery; keep sacrifice references respectful and indirect', 'Date depends on the moon — prepare two versions'],
  },
  religiousObservance: {
    summary: 'A respectful religious occasion — a calm, tasteful greeting works; avoid hard selling.',
    ideas: ['Tasteful greeting card / short film', 'Reflective quote in brand style'],
    angles: ['Calm calligraphy-led visual', 'Thank-you message to the community'],
    formats: ['Single static post', 'Story'],
    cautions: ['No sales offers attached to the greeting', 'Check Arabic copy and calligraphy with a native speaker'],
  },
  nationalDay: {
    summary: 'Eid Al Etihad — pride in the UAE; every brand joins in with the flag colours and local stories.',
    ideas: ['National Day film celebrating the UAE and the brand’s journey here', '“Made in the UAE” / local team spotlight', 'Limited flag-colour edition or 52-themed offer (year of the union)', 'Community event or activation'],
    angles: ['Team members share what the UAE means to them', 'Then-and-now of the city / store', 'Heritage details (falconry, dhow, Sadu patterns)'],
    formats: ['Hero video', 'Carousel of team stories', 'Stories with flag stickers'],
    cautions: ['Use the flag correctly — never upside down, on the floor or altered', 'Respectful use of leaders’ images (official photos only, ideally avoid)', 'Brand messages should be celebratory, not purely discounts'],
  },
  commemoration: {
    summary: 'Commemoration Day (Martyrs’ Day) — a solemn day of remembrance; keep it quiet and respectful.',
    ideas: ['Simple tribute post in muted tones'],
    angles: ['Gratitude and remembrance'],
    formats: ['Single static post'],
    cautions: ['No promotions, no humour, no upbeat music', 'Muted colours; consider pausing scheduled sales posts that day'],
  },
  shoppingFestival: {
    summary: 'City-wide shopping festival — tourists and residents out in force; raffles, fireworks, events and big discounts.',
    ideas: ['Festival-exclusive offers and bundles', 'Event / pop-up coverage', 'Gift-with-purchase campaign', 'Tourist-friendly “where to find us” content'],
    angles: ['Day-in-the-life at the festival', 'Top picks for the festival', 'Countdown to the final weekend'],
    formats: ['Short vertical videos', 'Carousels with offer details', 'Stories with location stickers'],
    cautions: ['Check the official festival dates and partner rules before using the festival name/logo'],
  },
  whiteFriday: {
    summary: 'White Friday (the region’s Black Friday) — the year’s biggest online sale week; inboxes and feeds are crowded.',
    ideas: ['Early-access list / teaser campaign', 'Doorbuster or limited-quantity hero offer', 'Bundle deals and gift-ready sets', 'Extend into Cyber Monday'],
    angles: ['“Our biggest sale of the year”', 'Countdown and urgency', 'Staff picks / bestsellers'],
    formats: ['Short punchy videos with price on screen', 'Carousels of deals', 'Stories with countdown + link stickers'],
    cautions: ['Make discounts real and clear (UAE consumer-protection rules)', 'Plan stock and delivery cut-offs'],
  },
  singlesDay: {
    summary: '11.11 — big marketplace sales (noon, Amazon.ae); good for e-commerce brands.',
    ideas: ['11.11 flash deals', 'Treat-yourself bundles'],
    angles: ['“Treat yourself” self-gifting', 'Countdown to midnight'],
    formats: ['Short videos', 'Stories with countdown'],
    cautions: ['Avoid clashing with White Friday messaging two weeks later'],
  },
  newYear: {
    summary: 'Year-end recaps, fireworks and fresh starts — strong for hospitality, events and lifestyle.',
    ideas: ['Year-in-review reel', 'NYE event / dinner packages', 'New-year resolution offers (fitness, wellness, learning)', 'Thank-you to customers'],
    angles: ['Best moments of the year', 'Predictions / trends for next year', 'Countdown to midnight'],
    formats: ['Recap reel', 'Carousel “top 10 moments”', 'Stories countdown'],
    cautions: ['Alcohol-free framing for broad audiences'],
  },
  mothersDay: {
    summary: 'Mother’s Day in the Arab world is 21 March — emotional storytelling and gifting.',
    ideas: ['Mother’s Day gift guide', 'Tribute video with the team’s mothers', 'Pamper / spa / dining offers'],
    angles: ['“What my mum taught me”', 'Surprise moments', 'Gifts under AED 200'],
    formats: ['Emotional short film', 'Carousel gift guide'],
    cautions: ['Some audiences find it painful — keep tone warm, not pushy'],
  },
  valentines: {
    summary: 'Gifting and dining occasion, popular with UAE expat audiences.',
    ideas: ['Gift guide', 'Couples dining / experience packages', '“Galentine’s” friends angle'],
    angles: ['Gifts for him / her', 'Self-love angle'],
    formats: ['Carousels', 'Short videos'],
    cautions: ['Keep it tasteful and family-friendly for Gulf audiences'],
  },
  backToSchool: {
    summary: 'Families get organised — uniforms, stationery, tech, routines, food on the go.',
    ideas: ['Back-to-school bundles', 'Parent hacks / routine content', 'Student discounts'],
    angles: ['Checklist content', 'First-day moments', 'Lunchbox / morning routine ideas'],
    formats: ['Carousels checklists', 'Short how-to videos'],
    cautions: ['Use model-released kids only'],
  },
  womensDay: {
    summary: 'Emirati Women’s Day (28 Aug) — celebrate Emirati women’s achievements.',
    ideas: ['Spotlight on women in the team / community', 'Partnership with an Emirati female creator'],
    angles: ['Inspiring stories', 'Behind-the-scenes with women leaders'],
    formats: ['Interview video', 'Carousel portraits'],
    cautions: ['Authentic stories over discounts'],
  },
  summer: {
    summary: 'Summer in the UAE — indoor experiences, travel, staycations and the Dubai Summer Surprises festival.',
    ideas: ['Summer staycation / indoor activity offers', 'Kids summer camp content', 'Beat-the-heat product angles'],
    angles: ['Cool indoor spots', 'Travel prep and “while you’re away”'],
    formats: ['Short videos', 'Guides in carousels'],
    cautions: ['Many residents travel in July–August — keep budgets lean, target those staying'],
  },
  christmas: {
    summary: 'Festive season for expat audiences — decorations, brunches and gifting.',
    ideas: ['Festive gift guide', 'Seasonal menu / décor reveal'],
    angles: ['Behind-the-scenes setting up the festive look', 'Last-minute gifts'],
    formats: ['Carousels', 'Short videos'],
    cautions: ['Keep it inclusive (“season’s greetings”) for mixed audiences'],
  },
  diwali: {
    summary: 'Festival of lights — big for the UAE’s South Asian community (gold, fashion, food, sweets).',
    ideas: ['Diwali gifting / gold offers', 'Festive collection launch'],
    angles: ['Lights and colour visuals', 'Family celebrations'],
    formats: ['Short videos', 'Carousels'],
    cautions: ['Respect traditions; check greetings and spellings'],
  },
  halloween: {
    summary: 'Playful costume moment popular with families and expats.',
    ideas: ['Costume contest / UGC', 'Themed product or menu'],
    angles: ['Spooky behind-the-scenes', 'Team costumes'],
    formats: ['Short videos', 'Stories polls'],
    cautions: ['Keep it fun, not scary or gory'],
  },
  saudiDay: {
    summary: 'Saudi National Day (23 Sep) — relevant for brands with Saudi audiences or KSA expansion.',
    ideas: ['Greeting film in green', 'KSA-targeted offers'],
    angles: ['UAE–KSA friendship', 'Saudi customer stories'],
    formats: ['Greeting video', 'Stories'],
    cautions: ['Use the Saudi flag correctly (it carries the Shahada — never on products, never upside down)'],
  },
  gargeean: {
    summary: 'Gargee’an / Haq Al Laila — mid-Ramadan (and mid-Sha’ban) children’s tradition of collecting sweets.',
    ideas: ['Gargee’an gift bags', 'Kids activity / event'],
    angles: ['Children in traditional dress', 'Sweet-bag DIY'],
    formats: ['Short videos', 'Carousel'],
    cautions: ['Model-released kids only; traditional dress done respectfully'],
  },
  bigEvent: {
    summary: 'A major event bringing visitors to the city — tie in only if the brand has a genuine link.',
    ideas: ['Event-weekend offers for visitors', 'Watch-party / screening', 'Themed content tying the brand to the event'],
    angles: ['Countdown', 'Visitor guide'],
    formats: ['Short videos', 'Stories'],
    cautions: ['Don’t use official event logos without permission'],
  },
} satisfies Record<string, SeasonTemplate>

/* ─────────────────────────── calendar ─────────────────────────── */

export const SEASONS: Season[] = [
  // Late 2026 (so "coming up" works right away)
  { key: 'dsf-2026', name: 'Dubai Shopping Festival', date: '2026-12-04', end: '2027-01-10', category: 'retail', estimate: true, lead_days: 30, industries: ['retail', 'fashion', 'beauty', 'jewellery', 'electronics', 'mall', 'hospitality', 'food'], template: T.shoppingFestival },
  { key: 'christmas-2026', name: 'Christmas', date: '2026-12-25', category: 'global', estimate: false, lead_days: 21, industries: ['hospitality', 'food', 'retail', 'events'], template: T.christmas },
  { key: 'nye-2026', name: 'New Year’s Eve', date: '2026-12-31', end: '2027-01-01', category: 'global', estimate: false, lead_days: 21, industries: [], template: T.newYear },

  // 2027
  { key: 'back-to-school-jan-2027', name: 'Back to school (term 2)', date: '2027-01-04', category: 'family', estimate: true, lead_days: 14, industries: ['education', 'retail', 'food', 'kids'], template: T.backToSchool },
  { key: 'isra-miraj-2027', name: 'Isra & Mi’raj', date: '2027-01-05', category: 'islamic', estimate: true, lead_days: 7, industries: [], template: T.religiousObservance },
  { key: 'valentines-2027', name: 'Valentine’s Day', date: '2027-02-14', category: 'global', estimate: false, lead_days: 21, industries: ['hospitality', 'food', 'retail', 'beauty', 'jewellery', 'flowers'], template: T.valentines },
  { key: 'ramadan-2027', name: 'Ramadan', date: '2027-02-08', end: '2027-03-09', category: 'islamic', estimate: true, lead_days: 56, industries: [], template: T.ramadan },
  { key: 'gargeean-2027', name: 'Gargee’an', date: '2027-02-22', category: 'cultural', estimate: true, lead_days: 21, industries: ['retail', 'food', 'kids', 'education', 'hospitality'], template: T.gargeean },
  { key: 'eid-al-fitr-2027', name: 'Eid al-Fitr', date: '2027-03-10', end: '2027-03-12', category: 'islamic', estimate: true, lead_days: 35, industries: [], template: T.eid },
  { key: 'mothers-day-2027', name: 'Mother’s Day (Arab world)', date: '2027-03-21', category: 'family', estimate: false, lead_days: 21, industries: ['retail', 'beauty', 'jewellery', 'hospitality', 'food', 'flowers'], template: T.mothersDay },
  { key: 'arafat-eid-al-adha-2027', name: 'Eid al-Adha', date: '2027-05-16', end: '2027-05-19', category: 'islamic', estimate: true, lead_days: 28, industries: [], template: T.eidAdha },
  { key: 'islamic-new-year-2027', name: 'Islamic New Year', date: '2027-06-06', category: 'islamic', estimate: true, lead_days: 7, industries: [], template: T.religiousObservance },
  { key: 'dss-2027', name: 'Dubai Summer Surprises', date: '2027-06-25', end: '2027-09-01', category: 'retail', estimate: true, lead_days: 28, industries: ['retail', 'fashion', 'mall', 'hospitality', 'food', 'kids'], template: T.summer },
  { key: 'mawlid-2027', name: 'Prophet’s Birthday', date: '2027-08-15', category: 'islamic', estimate: true, lead_days: 7, industries: [], template: T.religiousObservance },
  { key: 'emirati-womens-day-2027', name: 'Emirati Women’s Day', date: '2027-08-28', category: 'national', estimate: false, lead_days: 21, industries: [], template: T.womensDay },
  { key: 'back-to-school-2027', name: 'Back to school', date: '2027-08-30', category: 'family', estimate: true, lead_days: 28, industries: ['education', 'retail', 'electronics', 'food', 'kids', 'fashion'], template: T.backToSchool },
  { key: 'saudi-national-day-2027', name: 'Saudi National Day', date: '2027-09-23', category: 'national', estimate: false, lead_days: 21, industries: [], template: T.saudiDay },
  { key: 'gitex-2027', name: 'GITEX Global', date: '2027-10-11', end: '2027-10-15', category: 'event', estimate: true, lead_days: 30, industries: ['technology', 'tech', 'software', 'electronics', 'b2b', 'telecom'], template: T.bigEvent },
  { key: 'diwali-2027', name: 'Diwali', date: '2027-10-29', category: 'cultural', estimate: true, lead_days: 21, industries: ['jewellery', 'gold', 'fashion', 'food', 'retail', 'hospitality'], template: T.diwali },
  { key: 'halloween-2027', name: 'Halloween', date: '2027-10-31', category: 'global', estimate: false, lead_days: 14, industries: ['hospitality', 'food', 'retail', 'kids', 'events'], template: T.halloween },
  { key: 'singles-day-2027', name: '11.11 Sale', date: '2027-11-11', category: 'retail', estimate: false, lead_days: 21, industries: ['retail', 'e-commerce', 'ecommerce', 'fashion', 'beauty', 'electronics'], template: T.singlesDay },
  { key: 'white-friday-2027', name: 'White Friday', date: '2027-11-26', end: '2027-11-29', category: 'retail', estimate: false, lead_days: 35, industries: ['retail', 'e-commerce', 'ecommerce', 'fashion', 'beauty', 'electronics', 'furniture', 'auto'], template: T.whiteFriday },
  { key: 'commemoration-day-2027', name: 'Commemoration Day', date: '2027-11-30', category: 'national', estimate: false, lead_days: 7, industries: [], template: T.commemoration },
  { key: 'uae-national-day-2027', name: 'UAE National Day (Eid Al Etihad)', date: '2027-12-02', end: '2027-12-03', category: 'national', estimate: false, lead_days: 42, industries: [], template: T.nationalDay },
  { key: 'abu-dhabi-gp-2027', name: 'Abu Dhabi Grand Prix', date: '2027-12-03', end: '2027-12-05', category: 'event', estimate: true, lead_days: 30, industries: ['auto', 'automotive', 'hospitality', 'events', 'luxury', 'food'], template: T.bigEvent },
  { key: 'dsf-2027', name: 'Dubai Shopping Festival', date: '2027-12-03', end: '2028-01-09', category: 'retail', estimate: true, lead_days: 30, industries: ['retail', 'fashion', 'beauty', 'jewellery', 'electronics', 'mall', 'hospitality', 'food'], template: T.shoppingFestival },
  { key: 'christmas-2027', name: 'Christmas', date: '2027-12-25', category: 'global', estimate: false, lead_days: 21, industries: ['hospitality', 'food', 'retail', 'events'], template: T.christmas },
  { key: 'nye-2027', name: 'New Year’s Eve', date: '2027-12-31', end: '2028-01-01', category: 'global', estimate: false, lead_days: 21, industries: [], template: T.newYear },

  // Early 2028 (lead times reach back into late 2027)
  { key: 'ramadan-2028', name: 'Ramadan', date: '2028-01-28', end: '2028-02-25', category: 'islamic', estimate: true, lead_days: 56, industries: [], template: T.ramadan },
  { key: 'eid-al-fitr-2028', name: 'Eid al-Fitr', date: '2028-02-26', end: '2028-02-28', category: 'islamic', estimate: true, lead_days: 35, industries: [], template: T.eid },
]

export const CATEGORY_LABEL: Record<SeasonCategory, string> = {
  islamic: 'Islamic', national: 'National', retail: 'Retail', global: 'Global', family: 'Family', cultural: 'Cultural', event: 'Event',
}

export const seasonByKey = (key: string) => SEASONS.find((s) => s.key === key) ?? null
export const seasonEnd = (s: Season) => s.end ?? s.date

/** "8 Feb" / "8 Feb – 9 Mar 2027" */
export function seasonDates(s: Season) {
  const fmt = (d: string, year = false) =>
    new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' })
  return s.end && s.end !== s.date ? `${fmt(s.date)} – ${fmt(s.end, true)}` : fmt(s.date, true)
}

/** How well an occasion suits a client, from its industry text (0–2). */
export function seasonFit(s: Season, industry: string | null | undefined): number {
  if (!s.industries.length) return 1
  const text = (industry ?? '').toLowerCase()
  if (!text) return 1
  return s.industries.some((i) => text.includes(i)) ? 2 : 0
}

export type UpcomingSeason = Season & {
  /** Days from today until it starts (negative = already running). */
  days_until: number
  /** Today is inside its run. */
  running: boolean
  /** Prep should have started (today ≥ date − lead_days). */
  prep_now: boolean
  /** Prep start day. */
  prep_from: string
  dates_label: string
}

/**
 * What's coming up: anything starting within `days`, anything running
 * today, and anything whose prep window has already opened (Ramadan with
 * an 8-week lead shows up early).
 */
export function upcomingSeasons(opts: { from?: string; days?: number } = {}): UpcomingSeason[] {
  const from = opts.from ?? dubaiToday()
  const until = addDays(from, opts.days ?? 42)
  return SEASONS
    .map((s) => {
      const prepFrom = addDays(s.date, -s.lead_days)
      return {
        ...s,
        days_until: daysBetween(from, s.date),
        running: s.date <= from && seasonEnd(s) >= from,
        prep_now: prepFrom <= from && s.date > from,
        prep_from: prepFrom,
        dates_label: seasonDates(s),
      }
    })
    .filter((s) => s.running || (s.date >= from && s.date <= until) || s.prep_now)
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** Occasions that touch a month (running in it, or prep for them happens in it). */
export function seasonsForMonth(month: string): Season[] {
  const { start: first, end: last } = monthRange(month)
  return SEASONS.filter((s) => {
    const inMonth = s.date <= last && seasonEnd(s) >= first
    // Next month's big moment whose prep starts this month.
    const prepInMonth = addDays(s.date, -s.lead_days) <= last && s.date > last && daysBetween(last, s.date) <= 45
    return inMonth || prepInMonth
  })
}

/** Compact text for Gemini prompts. */
export function seasonPromptBlock(seasons: Season[]) {
  return seasons.map((s) => [
    `• ${s.name} (${seasonDates(s)}${s.estimate ? ', date is an estimate' : ''}) [key: ${s.key}]`,
    `  ${s.template.summary}`,
    `  Angles: ${s.template.angles.join('; ')}`,
    `  Cautions: ${s.template.cautions.join('; ')}`,
  ].join('\n')).join('\n')
}
