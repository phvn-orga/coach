// Todoist, as a task source: REST v1 to read and close, the sync API to move.
// The token comes from a file, goes into the Authorization header and nowhere
// else: no error, log or result carries it.

import type { EngineInterface, HttpInit } from 'claude-code'

import type { Task } from '../types'

type $ = EngineInterface

const API = 'https://api.todoist.com/api/v1'
/** The most the API gives per page. */
const PAGE = 200
/** Pages read of one list at most: a cursor that never ends does not hold the prompt. */
const PAGES = 50
const TIMEOUT_MS = 5000

async function token($: $): Promise<string | null> {
  try {
    let file = await $.env.get('TODOIST_TOKEN_FILE')
    if (!file) {
      const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
      if (!home) return null
      file = `${home}/.config/todoist/api-token`
    }
    return (await $.fs.read(file)).trim() || null
  } catch {
    return null
  }
}

/** One request: the body of a 2xx answer, or null. */
async function send($: $, key: string, path: string, init: HttpInit = {}): Promise<string | null> {
  try {
    const r = await $.http.fetch(`${API}${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${key}` },
      timeoutMs: TIMEOUT_MS,
    })
    return r.ok ? r.text : null
  } catch {
    return null
  }
}

async function getJson($: $, key: string, path: string): Promise<any> {
  const text = await send($, key, path)
  try {
    return text === null ? null : JSON.parse(text)
  } catch {
    return null
  }
}

/** Every page of a list; null when one of them could not be read. */
async function list($: $, key: string, path: string): Promise<any[] | null> {
  const out: any[] = []
  let cursor = ''
  for (let page = 0; page < PAGES; page++) {
    const next = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
    const r = await getJson($, key, `${path}${next}`)
    if (!Array.isArray(r?.results)) return null
    out.push(...r.results)
    cursor = typeof r.next_cursor === 'string' ? r.next_cursor : ''
    if (!cursor) break
  }
  return out
}

const two = (n: number) => String(n).padStart(2, '0')

/**
 * A due date as the machine's local day and hour. One ending in `Z` is fixed
 * to a timezone and converted; any other is already local (floating).
 */
function localDue(date: string): Task['due'] | null {
  if (!date.endsWith('Z')) {
    return { day: date.slice(0, 10), time: date.length > 10 ? date.slice(11, 16) : null }
  }
  const at = new Date(date)
  if (Number.isNaN(at.getTime())) return null
  return {
    day: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
    time: `${two(at.getHours())}:${two(at.getMinutes())}`,
  }
}

/** A task of the API as the coach's; null for one done, deleted or missing what the coach needs. */
function toTask(raw: any, projects: Map<string, string>): Task | null {
  if (typeof raw?.id !== 'string' || typeof raw.content !== 'string' || raw.checked || raw.is_deleted) return null
  const due = typeof raw.due?.date === 'string' ? localDue(raw.due.date) : null
  if (!due) return null
  return {
    id: raw.id,
    title: raw.content,
    due,
    isRecurring: !!raw.due.is_recurring,
    labels: Array.isArray(raw.labels) ? raw.labels.map(String) : [],
    project: projects.get(raw.project_id) ?? null,
    // The API counts upwards (4 is the app's p1), the coach as the app does.
    priority: [1, 2, 3, 4].includes(raw.priority) ? ((5 - raw.priority) as Task['priority']) : 4,
  }
}

export async function isAvailable($: $): Promise<boolean> {
  return (await token($)) !== null
}

export async function dueTasks($: $): Promise<Task[] | null> {
  const key = await token($)
  if (!key) return null
  // In a shared project, a task given to someone else is theirs to do.
  const query = '(today | overdue) & !assigned to: others'
  const [tasks, projects] = await Promise.all([
    list($, key, `/tasks/filter?query=${encodeURIComponent(query)}&limit=${PAGE}`),
    list($, key, `/projects?limit=${PAGE}`),
  ])
  if (!tasks || !projects) return null
  const names = new Map<string, string>(projects.map(p => [p?.id, p?.name]))
  return tasks.map(t => toTask(t, names)).filter((t): t is Task => t !== null)
}

export async function complete($: $, id: string): Promise<boolean> {
  const key = await token($)
  if (!key) return false
  return (await send($, key, `/tasks/${encodeURIComponent(id)}/close`, { method: 'POST' })) !== null
}

/** The API's due date moved to `day`, its hour kept; a fixed one keeps its local hour. */
function movedDate(date: string, day: string): string {
  if (!date.endsWith('Z')) return day + date.slice(10)
  const time = localDue(date)!.time
  return new Date(`${day}T${time}:00`).toISOString().replace(/\.\d+Z$/, 'Z')
}

// A sync command needs a unique id of its own.
const commandId = () =>
  'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16))

/**
 * The sync API's item_update with the task's own due, only its day changed:
 * the REST update would replace the due string and lose the recurrence.
 */
export async function postpone($: $, id: string, day: string): Promise<boolean> {
  try {
    const key = await token($)
    if (!key) return false
    const due = (await getJson($, key, `/tasks/${encodeURIComponent(id)}`))?.due
    if (typeof due?.date !== 'string') return false
    const uuid = commandId()
    const command = { type: 'item_update', uuid, args: { id, due: { ...due, date: movedDate(due.date, day) } } }
    const text = await send($, key, '/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commands: [command] }),
    })
    return text !== null && JSON.parse(text)?.sync_status?.[uuid] === 'ok'
  } catch {
    return false
  }
}
