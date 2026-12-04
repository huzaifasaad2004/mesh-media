import { NextRequest, NextResponse } from 'next/server'
import { OPS_WRITE, requireTasksManage, requireUser, serviceRole } from '@/lib/apiAuth'
import { canSeeTask } from '@/lib/taskVisibility'
import { logActivity } from '@/lib/activityLog'

export async function DELETE(
  _req: NextRequest,
  { params }: { params: { id: string; attachmentId: string } },
) {
  const auth = await requireUser()
  if ('res' in auth) return auth.res

  const db = serviceRole()
  const { data: task } = await db.from('tasks').select('visibility, created_by, assigned_to').eq('id', params.id).maybeSingle()
  if (!task || !canSeeTask(task, auth.user.id, auth.role)) return NextResponse.json({ error: 'Task not found' }, { status: 404 })
  const ownTask = task.created_by === auth.user.id && (!task.assigned_to || task.assigned_to === auth.user.id)
  if (!(ownTask && OPS_WRITE.includes(auth.role)) && 'res' in await requireTasksManage()) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }
  const { data: attachment } = await db.from('task_attachments')
    .select('id, storage_path, file_name')
    .eq('id', params.attachmentId)
    .eq('task_id', params.id)
    .maybeSingle()
  if (!attachment) return NextResponse.json({ error: 'Image not found' }, { status: 404 })

  const { error } = await db.from('task_attachments').delete().eq('id', attachment.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  await db.storage.from('task-attachments').remove([attachment.storage_path])
  await logActivity(auth.user, 'delete', 'task_attachment', attachment.id, attachment.file_name)
  return NextResponse.json({ success: true })
}
