'use client'

import PackageTrackerView from '@/components/portal/PackageTrackerView'

export default function PortalPackagePage() {
  return (
    <PackageTrackerView
      endpoint="/api/portal/package"
      itemHref={(d) => (d.kind === 'content' ? `/portal/content/${d.id}` : null)}
    />
  )
}
