import { expect, mock, test } from 'claude-code/testing'

import { CHOICES, HOUR_MS, durationMs, laterDay, readAnswer } from '../hooks/answers'
import type { CoachGate } from '../types'
import { ACTED_KEEP_MS, FREE_KEEP_MS, SYNC_MS } from '../hooks/gate'

// A Wednesday, 18:30 local.
const NOW = new Date(2026, 11, 23, 18, 30).getTime()
const [DONE, TOMORROW, PAUSE, FREE] = CHOICES

const routine = (id: string, more: object = {}) => ({ id, content: `routine ${id}`, due: { date: '2026-12-23T18:00:00', is_recurring: true }, labels: [], priority: 1, ...more })

/**
 * Stands for the engine and for Todoist beneath the mod: a store the sessions
 * share, the tasks `tasks` holds, and the person, who gives each question the
 * next of `answers` (null dismisses it).
 */
const world = (on: any, opts: { tasks?: any[]; answers?: (string | null)[]; store?: Record<string, unknown> } = {}) => {
  const w: any = {
    now: NOW,
    session: 's1',
    tasks: opts.tasks ?? [routine('a')],
    answers: [...(opts.answers ?? [])],
    store: { ...opts.store } as Record<string, unknown>,
    questions: [] as string[],
    entered: [] as string[],
    filled: [] as string[],
    requests: [] as string[],
    toasts: [] as string[],
    /** Todoist refuses the acts, or does not answer at all. */
    isRefusing: false,
    isDown: false,
    /** It takes an act but lists the task as before. */
    isLagging: false,
    box: '',
    isBoxTaken: false,
    /** The person takes a second to answer. */
    onAsk: () => void (w.now += 1000),
    /** What happens while Todoist checks a task off. */
    onClose: () => {},
    /** Every state the mod wrote. */
    written: [] as CoachGate[],
    /** Another session wrote in the store: this one gets its next look at it. */
    look: () => timers.advance(SYNC_MS),
  }
  // The kit's clock holds the periods alone: the time is `now`, which a test moves by hours at once.
  const timers = mock.clock(((event: any, hook: any) => event !== 'clock.now' && on(event, hook)) as any)
  on('store.get', (_: any, e: any) => ({ value: w.store[e.key] }) as any)
  on('store.set', (_: any, e: any) => ((w.store[e.key] = e.value), { value: undefined }) as any)
  on('store.keys', () => ({ value: Object.keys(w.store) }) as any)
  on('store.delete', (_: any, e: any) => (delete w.store[e.key], { value: undefined }) as any)
  on('clock.now', () => ({ value: w.now }))
  on('state.set', (_: any, e: any, next: any) => (w.written.push(e.value.value), next(e)))
  on('session.id', () => ({ value: w.session }) as any)
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }) as any)
  on('env.get', (_: any, e: any) => ({ value: e.name === 'HOME' ? '/h' : undefined }) as any)
  on('fs.read', () => ({ value: 'token' }) as any)
  on('ui.toast', (_: any, e: any) => (w.toasts.push(e.text), { value: undefined }) as any)
  on('prompt.fill', (_: any, e: any) => (w.isBoxTaken ? { isFilled: false } : (w.filled.push(`${e.mode}:${e.text}`), { isFilled: true })) as any)
  on('prompt.read', () => ({ value: { text: w.box, cursor: 0 } }) as any)
  on('prompt.submit', (_: any, e: any) => (w.entered.push(e.text), { text: e.text }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_: any, e: any) => {
    const q = e.questions[0]
    w.questions.push(q.question)
    w.onAsk()
    const answer = w.answers.shift() ?? null
    return answer === null ? { deny: 'dismissed' } : ({ result: { questions: e.questions, answers: { [q.question]: answer } } } as any)
  })
  on('http.fetch', (_: any, e: any) => {
    const path = String(e.url).replace(/^.*\/api\/v1/, '')
    const method = e.init?.method ?? 'GET'
    w.requests.push(`${method} ${path.split('?')[0]}`)
    const answer = (status: number, body: unknown) => ({ value: { status, ok: status < 300, headers: {}, text: JSON.stringify(body) } }) as any
    if (w.isDown) return answer(503, {})
    if (path.startsWith('/tasks/filter')) return answer(200, { results: w.tasks, next_cursor: null })
    if (path.startsWith('/projects')) return answer(200, { results: [], next_cursor: null })
    if (w.isRefusing && method === 'POST') return answer(500, {})
    const closed = /^\/tasks\/(\w+)\/close$/.exec(path)
    if (closed) {
      w.onClose()
      if (!w.isLagging) w.tasks = w.tasks.filter((t: any) => t.id !== closed[1])
      return answer(200, null)
    }
    if (path === '/sync') {
      const c = JSON.parse(e.init.body).commands[0]
      w.tasks = w.tasks.map((t: any) => (t.id === c.args.id ? { ...t, due: c.args.due } : t))
      return answer(200, { sync_status: { [c.uuid]: 'ok' } })
    }
    return answer(200, w.tasks.find((t: any) => t.id === path.split('/')[2]))
  })
  return w
}

const start = ($: any) => $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true } as any)
const prompt = ($: any, text: string, origin: object = { kind: 'composer' }) => $.prompt.submit({ text, origin, wait: false } as any)
const coach = async ($: any, args = '') => String(((await $.command.run({ command: 'coach', args } as any)) as any).text)

test('a typed prompt waits on the blocking task, which Done checks off before the prompt goes', async ($, on) => {
  const w = world(on, { answers: [DONE] })
  await start($)
  await prompt($, 'new topic')
  expect(w.questions[0]).toContain('"routine a" is due and blocks your prompts since 18:00.')
  expect(w.requests).toContain('POST /tasks/a/close')
  expect(w.entered).toEqual(['new topic'])
  await prompt($, 'and then')
  expect(w.questions).toHaveLength(1)
})

test('several tasks are asked about one after the other, and Tomorrow moves one with its hour and recurrence', async ($, on) => {
  const w = world(on, { tasks: [routine('a', { priority: 4 }), routine('b')], answers: [TOMORROW, DONE] })
  await start($)
  await prompt($, 'go')
  expect(w.questions[0]).toContain('and 1 more after it')
  expect(w.questions).toHaveLength(2)
  expect(w.tasks).toMatchObject([{ id: 'a', due: { date: '2026-12-24T18:00:00', is_recurring: true } }])
  expect(w.entered).toEqual(['go'])
})

test('a dismissed question sends nothing: the prompt stays in the box, and a phone gets its text back', async ($, on) => {
  const w = world(on)
  await start($)
  const typed: any = await prompt($, 'typed')
  expect(typed.drop).toContain('"routine a" is due')
  const phone: any = await prompt($, 'from the phone', { kind: 'bridge' })
  expect(phone.drop).toContain('Not sent: from the phone')
  await prompt($, 'a reply', { kind: 'plugin', name: 'topics', asUser: true })
  expect(w.filled).toEqual(['replace:a reply'])
  w.box = 'a draft'
  await prompt($, 'a reply', { kind: 'plugin', name: 'topics', asUser: true })
  expect(w.filled[1]).toBe('append:\na reply')
  w.isBoxTaken = true
  const refused: any = await prompt($, 'a reply', { kind: 'plugin', name: 'topics', asUser: true })
  expect(refused.drop).toContain('Not sent: a reply')
  expect(w.entered).toEqual([])
})

test('only the words of the person are stopped', async ($, on) => {
  const w = world(on)
  await start($)
  for (const origin of [{ kind: 'sdk' }, { kind: 'task-notification' }, { kind: 'scheduled-trigger' }, { kind: 'plugin', name: 'ci-watch' }]) await prompt($, origin.kind, origin)
  expect(w.questions).toEqual([])
  expect(w.entered).toHaveLength(4)
})

test('a pause lets every session through until it ends', async ($, on) => {
  const w = world(on, { answers: [PAUSE, '30m', null] })
  await start($)
  await prompt($, 'one')
  w.session = 's2'
  await prompt($, 'two')
  expect(w.questions).toHaveLength(1)
  w.now += HOUR_MS
  await prompt($, 'three')
  expect(w.questions).toHaveLength(2)
  expect(w.store.pausedUntil).toBe(w.now + HOUR_MS / 2)
  expect(w.entered).toEqual(['one', 'two', 'three'])
})

test('a freed conversation is never stopped, the others are, and /coach resume ends it', async ($, on) => {
  const w = world(on, { answers: [FREE] })
  await start($)
  await prompt($, 'urgent')
  await prompt($, 'more')
  expect(w.entered).toEqual(['urgent', 'more'])
  w.session = 's2'
  await prompt($, 'other')
  expect(w.questions).toHaveLength(2)
  w.session = 's1'
  await coach($, 'resume')
  await prompt($, 'again')
  expect(w.questions).toHaveLength(3)
  expect(w.entered).toHaveLength(2)
})

test('a task done elsewhere since the last reading stops nothing', async ($, on) => {
  const w = world(on, { answers: [null] })
  await start($)
  await prompt($, 'stopped')
  w.tasks = []
  w.now += 1
  await prompt($, 'goes')
  expect(w.questions).toHaveLength(1)
  expect(w.entered).toEqual(['goes'])
})

// A mod that changes tasks elsewhere, as the cockpit's companion does.
const caller = {
  name: 'caller',
  register: (on: any) => {
    on('command.run', { command: 'refresh' }, async ($: any) => ({ text: String(await $.coach.refresh()) }))
  },
}

test('a refresh makes every session go by a task just changed elsewhere, even after a failed reading', { plugins: [caller] }, async ($, on) => {
  const w = world(on, { tasks: [], answers: [null] })
  const refreshed = async () => ((await $.command.run({ command: 'refresh', args: '' } as any)) as any).text
  await start($)
  await prompt($, 'one')
  w.tasks = [routine('new')]
  w.isDown = true
  expect(await refreshed()).toBe('false')
  w.isDown = false
  expect(await refreshed()).toBe('true')
  w.session = 's2'
  await prompt($, 'two')
  expect(w.questions[0]).toContain('routine new')
  expect(w.entered).toEqual(['one'])
})

test('an idle session follows what the others leave in the store, its own freedom and the source left alone', async ($, on) => {
  const w = world(on)
  await start($)
  await coach($, 'free')
  const seen = async () => (await w.look(), w.written.at(-1))
  const task = { id: 'a', title: 'routine a', due: { day: '2026-12-23', time: '18:00' }, isRecurring: true, labels: [], project: null, priority: 4 }

  w.store.tasks = { at: NOW - 1000, tasks: [task, { ...task, id: 'b', due: { ...task.due, time: '19:00' } }] }
  expect(await seen()).toMatchObject({ blocking: [{ task: { id: 'a' }, since: '18:00' }], readAt: NOW - 1000, pausedUntil: null, isFree: true })
  w.store.pausedUntil = NOW + HOUR_MS
  expect(await seen()).toMatchObject({ pausedUntil: NOW + HOUR_MS, isFree: true })
  delete w.store.pausedUntil
  expect(await seen()).toMatchObject({ pausedUntil: null })
  w.store.tasks = { at: NOW, tasks: [] }
  expect(await seen()).toMatchObject({ blocking: [], readAt: NOW, isFree: true })

  const count = w.written.length
  await seen()
  expect(w.written).toHaveLength(count)
  expect(w.requests).toEqual([])
})

test('the published pause ends and a task starts to block at their hour, with no prompt', async ($, on) => {
  const w = world(on, { tasks: [routine('late', { due: { date: '2026-12-23T19:00:00', is_recurring: true } })] })
  await start($)
  await prompt($, 'go')
  await coach($, 'pause 20m')
  await w.look()
  expect(w.written.at(-1)).toMatchObject({ blocking: [], pausedUntil: NOW + HOUR_MS / 3 })
  w.now += HOUR_MS / 2
  await w.look()
  expect(w.written.at(-1)).toMatchObject({ blocking: [{ task: { id: 'late' }, since: '19:00' }], pausedUntil: null })
})

test('a task just done leaves every gate at once and for good, even when Todoist still listed it at the next reading', async ($, on) => {
  const w = world(on, { answers: [DONE] })
  w.isLagging = true
  await start($)
  await prompt($, 'go')
  for (const wait of [0, 10 * 60_000]) {
    w.now += wait
    await w.look()
    expect(w.written.at(-1)).toMatchObject({ blocking: [], readAt: NOW + 1000 })
  }
  w.now = NOW + 2000
  await coach($)
  w.now += 10 * 60_000
  await w.look()
  expect(w.written.at(-1)).toMatchObject({ blocking: [], readAt: NOW + 2000 })
})

test('a task done leaves alone what another session read meanwhile', async ($, on) => {
  const w = world(on, { answers: [DONE] })
  await start($)
  w.onClose = () => {
    const [a] = (w.store.tasks as { tasks: any[] }).tasks
    w.now += 500
    w.store.tasks = { at: w.now, tasks: [a, { ...a, id: 'new', title: 'routine new' }] }
    w.tasks.push(routine('new'))
  }
  await prompt($, 'go')
  expect(w.questions[1]).toContain('"routine new"')
  expect(w.entered).toEqual([])
  await w.look()
  expect(w.written.at(-1)).toMatchObject({ blocking: [{ task: { id: 'new' } }] })
})

test('a task done by mistake and reopened stops prompts again once Todoist has had time to catch up', async ($, on) => {
  const w = world(on, { answers: [DONE] })
  await start($)
  await prompt($, 'go')
  w.now += 30_000
  w.tasks = [routine('a')]
  await coach($)
  await prompt($, 'too soon to tell')
  w.now += ACTED_KEEP_MS
  await prompt($, 'stopped')
  expect(w.questions).toHaveLength(2)
  expect(w.entered).toEqual(['go', 'too soon to tell'])
})

test('a freed conversation resumed in the middle of a session says so with no prompt', async ($, on) => {
  const w = world(on, { store: { 'free:s2': NOW - 1000 } })
  await start($)
  // A /resume: another conversation, and no session.start.
  w.session = 's2'
  await w.look()
  expect(w.written.at(-1)).toMatchObject({ isFree: true })
})

test('a session whose own reading failed goes by no older one', async ($, on) => {
  const w = world(on)
  await start($)
  await coach($)
  w.now += 1000
  w.isDown = true
  await coach($)
  await w.look()
  expect(w.written.at(-1)).toMatchObject({ blocking: [], readAt: null })
  w.now += 1000
  w.store.tasks = { ...(w.store.tasks as object), at: w.now }
  await w.look()
  expect(w.written.at(-1)).toMatchObject({ blocking: [{ task: { id: 'a' } }], readAt: w.now })
})

test('an act Todoist refuses is said and asked again, unless the task no longer blocks', async ($, on) => {
  const w = world(on, { answers: [DONE, 'whenever', DONE] })
  w.isRefusing = true
  w.onAsk = () => {
    // The third time, the person had just checked it off in the app.
    if (w.questions.length === 3) w.tasks = []
    w.now += 10_000
  }
  await start($)
  await prompt($, 'go')
  expect(w.questions[1]).toContain('"routine a" could not be checked off.')
  expect(w.questions[2]).toContain('"whenever" is no later day')
  expect(w.entered).toEqual(['go'])
})

test('Done acts on the occurrence asked about, never on the next one', async ($, on) => {
  const w = world(on, { answers: [DONE] })
  // Checked off elsewhere while the question was open: Todoist moved it to tomorrow.
  w.onAsk = () => {
    w.now += 1000
    w.tasks = [routine('a', { due: { date: '2026-12-24T18:00:00', is_recurring: true } })]
  }
  await start($)
  await prompt($, 'go')
  expect(w.requests).not.toContain('POST /tasks/a/close')
  expect(w.entered).toEqual(['go'])
})

test('a task just done is not asked about again while Todoist still lists it, and Esc names the one left', async ($, on) => {
  const w = world(on, { tasks: [routine('a', { priority: 4 }), routine('b')], answers: [DONE, null] })
  w.isLagging = true
  w.onAsk = () => void (w.now += 10_000)
  await start($)
  const r: any = await prompt($, 'go')
  expect(w.questions[1]).toContain('"routine b"')
  expect(r.drop).toContain('"routine b" is due')
})

test('an act that fails with the source gone is said, and a question never shown lets the prompt through', async ($, on) => {
  const w = world(on, { answers: [DONE, null] })
  w.onAsk = () => {
    w.now += 10_000
    w.isDown = true
  }
  await start($)
  await prompt($, 'one')
  expect(w.toasts[0]).toContain('"routine a" could not be checked off.')
  w.isDown = false
  w.now += 10 * 60_000
  w.onAsk = () => {}
  await prompt($, 'two')
  expect(w.questions).toHaveLength(2)
  expect(w.entered).toEqual(['one', 'two'])
})

test('a source that does not answer lets prompts through and is not asked again at once', async ($, on) => {
  const w = world(on)
  w.isDown = true
  await start($)
  await prompt($, 'one')
  const asked = w.requests.length
  await prompt($, 'two')
  expect(w.entered).toEqual(['one', 'two'])
  expect(w.requests).toHaveLength(asked)
  expect(await coach($)).toContain('could not be read')
})

test('rules that do not read stop nothing, and say so', { options: { block: 'timed, recuring', except: '' } }, async ($, on) => {
  const w = world(on)
  await start($)
  await prompt($, 'go')
  expect(w.entered).toEqual(['go'])
  expect(w.toasts[0]).toContain('"recuring"')
  expect(await coach($)).toContain('Nothing is stopped until the settings read')
})

test('/coach says where each task stands and by which line', { options: { block: 'timed, recurring from 08:00', except: '@info' } }, async ($, on) => {
  world(on, {
    tasks: [
      routine('a'),
      routine('late', { due: { date: '2026-12-23T20:00:00', is_recurring: true } }),
      routine('seen', { labels: ['info'] }),
      routine('call', { due: { date: '2026-12-21', is_recurring: false } }),
    ],
  })
  await start($)
  const text = await coach($)
  expect(text).toContain('- routine a: since 18:00, by "timed"')
  expect(text).toContain('- routine late: from 20:00, by "timed"')
  expect(text).toContain('- routine seen: spared by "@info"')
  expect(text).toContain('- routine call: no line of `block` matches it')
  expect(await coach($, 'pause 2h')).toContain('Paused until 20:30')
  expect(await coach($)).toContain('Paused until 20:30, in every session.')
  expect(await coach($, 'pause forever')).toContain('is not a pause')
  expect(await coach($, 'help')).toContain('Usage')
})

test('conversations freed long ago are forgotten at the start', async ($, on) => {
  const w = world(on, { store: { 'free:old': NOW - FREE_KEEP_MS - 1, 'free:recent': NOW - 1000 } })
  await start($)
  await prompt($, 'go')
  expect(Object.keys(w.store).filter(k => k.startsWith('free:'))).toEqual(['free:recent'])
})

test('an answer typed under Other reads as a later day or a pause', () => {
  expect(laterDay('+3', NOW)).toBe('2026-12-26')
  expect(laterDay('2026-12-28', NOW)).toBe('2026-12-28')
  expect(laterDay('28/12', NOW)).toBe('2026-12-28')
  expect(laterDay('5/1', NOW)).toBe('2027-01-05')
  for (const no of ['+0', '2026-12-23', '2026-02-30', '31/2', 'soon']) expect(laterDay(no, NOW)).toBeNull()
  expect(durationMs('30m')).toBe(HOUR_MS / 2)
  expect(durationMs('1h30')).toBe(1.5 * HOUR_MS)
  for (const no of ['30', '', '0m', '25h', 'h']) expect(durationMs(no)).toBeNull()
  expect(readAnswer(' pause 2h ', NOW)).toEqual({ kind: 'pause', ms: 2 * HOUR_MS })
})
