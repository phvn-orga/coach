import { expect, test } from 'claude-code/testing'

import { complete, dueTasks, isAvailable, postpone } from '../hooks/todoist'

const TOKEN = 'secret-token'

type Reply = { status?: number; body?: unknown }
type Sent = { url: string; init: any }

/**
 * Stands for the engine as the source sees it: its environment, the token
 * file and Todoist, which answers each request with what `reply` says.
 */
const engine = (reply: (url: string, init: any) => Reply, opts: { env?: Record<string, string>; files?: Record<string, string> } = {}) => {
  const env = opts.env ?? { HOME: '/h' }
  const files = opts.files ?? { '/h/.config/todoist/api-token': `${TOKEN}\n` }
  const sent: Sent[] = []
  const $: any = {
    env: { get: async (name: string) => env[name] },
    fs: {
      read: async (path: string) => {
        const text = files[path]
        if (text === undefined) throw new Error('ENOENT')
        return text
      },
    },
    http: {
      fetch: async (url: string, init: any) => {
        sent.push({ url, init })
        const { status = 200, body } = reply(url, init)
        return { status, ok: status < 300, headers: {}, text: typeof body === 'string' ? body : JSON.stringify(body ?? null) }
      },
    },
  }
  return { $, sent }
}

const page = (results: unknown[], next_cursor: string | null = null): Reply => ({ body: { results, next_cursor } })
const raw = (id: string, due: unknown, more: object = {}) => ({ id, content: `task ${id}`, due, ...more })

const two = (n: number) => String(n).padStart(2, '0')
const localDay = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
const localTime = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`

test('the token is read from the named file or the home, and without one there is no source and no request', async () => {
  const none = () => page([])
  expect(await isAvailable(engine(none).$)).toBe(true)
  expect(await isAvailable(engine(none, { env: { USERPROFILE: '/h' } }).$)).toBe(true)
  expect(await isAvailable(engine(none, { env: { TODOIST_TOKEN_FILE: '/t' }, files: { '/t': TOKEN } }).$)).toBe(true)
  expect(await isAvailable(engine(none, { files: { '/h/.config/todoist/api-token': ' \n' } }).$)).toBe(false)
  const { $, sent } = engine(none, { files: {} })
  expect(await isAvailable($)).toBe(false)
  expect(await dueTasks($)).toBe(null)
  expect(await complete($, '1')).toBe(false)
  expect(await postpone($, '1', '2026-03-02')).toBe(false)
  expect(sent.length).toBe(0)
})

test('due tasks are read over every page and mapped: priority, hours, recurrence, project', async () => {
  const fixed = new Date('2026-03-01T23:30:00Z')
  const { $, sent } = engine(url => {
    if (url.includes('/projects')) return page([{ id: 'p1', name: 'Home' }])
    if (url.includes('cursor=a%3Db')) {
      return page([raw('3', { date: '2026-03-01T23:30:00.000000Z' }, { priority: 1 })])
    }
    return page(
      [
        raw('1', { date: '2026-03-01' }, { priority: 4, project_id: 'p1', labels: ['info'] }),
        raw('2', { date: '2026-03-01T08:05:00', is_recurring: true }, { project_id: 'gone' }),
        raw('no-due', null),
        raw('done', { date: '2026-03-01' }, { checked: true }),
        { id: 'no-content', due: { date: '2026-03-01' } },
      ],
      'a=b',
    )
  })
  const day = { day: '2026-03-01', time: null }
  expect(await dueTasks($)).toEqual([
    { id: '1', title: 'task 1', due: day, isRecurring: false, labels: ['info'], project: 'Home', priority: 1 },
    { id: '2', title: 'task 2', due: { day: '2026-03-01', time: '08:05' }, isRecurring: true, labels: [], project: null, priority: 4 },
    { id: '3', title: 'task 3', due: { day: localDay(fixed), time: localTime(fixed) }, isRecurring: false, labels: [], project: null, priority: 4 },
  ])
  const first = sent.find(s => s.url.includes('/tasks/filter'))!
  expect(first.url).toBe('https://api.todoist.com/api/v1/tasks/filter?query=(today%20%7C%20overdue)%20%26%20!assigned%20to%3A%20others&limit=200')
  expect(first.init.headers.Authorization).toBe(`Bearer ${TOKEN}`)
  expect(first.init.timeoutMs).toBe(5000)
})

test('any read that fails gives null', async () => {
  const bad: Reply[] = [{ status: 500, body: {} }, { body: 'not json' }, { body: {} }]
  for (const reply of bad) {
    expect(await dueTasks(engine(url => (url.includes('/projects') ? reply : page([]))).$)).toBe(null)
    expect(await dueTasks(engine(url => (url.includes('/projects') ? page([]) : reply)).$)).toBe(null)
  }
  const down = engine(() => {
    throw new Error('offline')
  })
  expect(await dueTasks(down.$)).toBe(null)
})

test('completing closes the task, and says when Todoist refused', async () => {
  const { $, sent } = engine(() => ({ status: 204, body: '' }))
  expect(await complete($, '42')).toBe(true)
  expect(sent[0]!.url).toBe('https://api.todoist.com/api/v1/tasks/42/close')
  expect(sent[0]!.init.method).toBe('POST')
  expect(await complete(engine(() => ({ status: 403 })).$, '42')).toBe(false)
})

/** Todoist holding one task with `due`, taking or refusing the sync command. */
const holding = (due: object, status: unknown = 'ok') =>
  engine((url, init) => {
    if (!url.endsWith('/sync')) return { body: { id: '7', due } }
    const [command] = JSON.parse(init.body).commands
    return { body: { sync_status: { [command.uuid]: status } } }
  })
const moved = (sent: Sent[]) => JSON.parse(sent.at(-1)!.init.body).commands[0]

test('postponing changes the day alone: the hour and the recurrence stay', async () => {
  const due = { date: '2026-03-01T08:05:00', string: 'every day at 08:05', is_recurring: true, lang: 'en', timezone: null }
  const { $, sent } = holding(due)
  expect(await postpone($, '7', '2026-03-05')).toBe(true)
  expect(moved(sent).type).toBe('item_update')
  expect(moved(sent).args).toEqual({ id: '7', due: { ...due, date: '2026-03-05T08:05:00' } })
  const dayOnly = holding({ date: '2026-03-01' })
  expect(await postpone(dayOnly.$, '7', '2026-03-05')).toBe(true)
  expect(moved(dayOnly.sent).args.due.date).toBe('2026-03-05')
})

test('a date fixed to a timezone keeps its local hour and stays fixed', async () => {
  // Across a change of daylight saving, where the machine has one.
  const { $, sent } = holding({ date: '2026-03-01T12:00:00Z', timezone: 'Europe/Paris' })
  expect(await postpone($, '7', '2026-07-01')).toBe(true)
  const date: string = moved(sent).args.due.date
  expect(date.endsWith('Z')).toBe(true)
  expect(localDay(new Date(date))).toBe('2026-07-01')
  expect(localTime(new Date(date))).toBe(localTime(new Date('2026-03-01T12:00:00Z')))
  expect(moved(sent).args.due.timezone).toBe('Europe/Paris')
})

test('a refused sync command or a task without a date is not postponed', async () => {
  const refused = holding({ date: '2026-03-01' }, { error: 'Invalid argument value' })
  expect(await postpone(refused.$, '7', '2026-03-05')).toBe(false)
  const undated = engine(() => ({ body: { id: '7', due: null } }))
  expect(await postpone(undated.$, '7', '2026-03-05')).toBe(false)
  expect(undated.sent.length).toBe(1)
})
