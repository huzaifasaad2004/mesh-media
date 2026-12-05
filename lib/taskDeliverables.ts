/**
 * What a task produces — `tasks.deliverable_type` (shared contract with the
 * client package tracker; the database CHECK in
 * supabase/migrations/20261206110000_team_work.sql lists the same values).
 */
export const DELIVERABLE_TYPES = ['short_video', 'long_video', 'static_post', 'carousel', 'story', 'photo_shoot', 'other'] as const
export type DeliverableType = typeof DELIVERABLE_TYPES[number]

export const DELIVERABLE_LABELS: Record<DeliverableType, string> = {
  short_video: 'Short video',
  long_video: 'Long video',
  static_post: 'Static post',
  carousel: 'Carousel',
  story: 'Story',
  photo_shoot: 'Photo shoot',
  other: 'Other',
}

export const isDeliverableType = (value: unknown): value is DeliverableType =>
  typeof value === 'string' && (DELIVERABLE_TYPES as readonly string[]).includes(value)

/** '' / null / undefined → null; a known type → itself; anything else → throws. */
export function normalizeDeliverableType(value: unknown): DeliverableType | null {
  if (value === null || value === undefined || value === '') return null
  if (isDeliverableType(value)) return value
  throw new Error('Choose a deliverable type from the list')
}
