'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import ProfileEditor from '@/components/ProfileEditor'

export default function ProfilePage() {
  const [me, setMe] = useState<{ full_name: string | null; email: string | null; avatar_url: string | null; phone?: string | null } | null>(null)

  useEffect(() => {
    fetch('/api/profiles/me').then(r => r.json()).then(setMe)
  }, [])

  return (
    <div>
      <div className="page-header">
        <div className="flex items-center gap-3">
          <Link href="/dashboard" className="text-taupe-500 hover:text-umber-700"><ArrowLeft className="w-4 h-4" /></Link>
          <div>
            <h1>My Profile</h1>
            <p className="text-taupe-600 text-sm mt-0.5">Your name, photo and number, as seen by the rest of the team.</p>
          </div>
        </div>
      </div>

      {me ? (
        <ProfileEditor
          fullName={me.full_name}
          email={me.email}
          avatarUrl={me.avatar_url}
          phone={me.phone ?? null}
          onSaved={(patch) => setMe(m => m ? { ...m, ...patch } : m)}
        />
      ) : (
        <div className="card h-40 animate-pulse bg-paper-100" />
      )}
    </div>
  )
}
