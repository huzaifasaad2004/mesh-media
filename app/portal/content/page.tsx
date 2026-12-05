'use client'

import ContentCalendar from '@/components/content/ContentCalendar'

export default function PortalContentPage() {
  return <ContentCalendar mode="client" hrefFor={(id) => `/portal/content/${id}`} />
}
