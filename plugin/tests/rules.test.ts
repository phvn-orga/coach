import { expect, test } from 'claude-code/testing'

import { blockingTasks, describeRule, parseLines, parseRules, verdictOf } from '../hooks/rules'
import type { Rules } from '../hooks/rules'
import type { Task } from '../types'

// The week the tests live in: Monday 5 to Sunday 11 January 2026.
const MON = 5
const WED = 7
const SAT = 10
const SUN = 11
const at = (day: number, hour: string) => new Date(2026, 0, day, Number(hour.slice(0, 2)), Number(hour.slice(3))).getTime()
const due = (day: number, time: string | null = null) => ({ day: `2026-01-${String(day).padStart(2, '0')}`, time })

const task = (over: Partial<Task> = {}): Task => ({ id: 't', title: 'a task', due: due(WED), isRecurring: false, labels: [], project: null, priority: 4, ...over })
const routine = (over: Partial<Task> = {}) => task({ isRecurring: true, ...over })

const rulesOf = (block: string, except = ''): Rules => {
  const r = parseRules(block, except)
  if ('error' in r) throw new Error(r.error)
  return r
}
const errorOf = (text: string) => {
  const r = parseLines(text)
  return 'error' in r ? r.error : 'no error'
}
const blocks = (t: Task, rules: Rules, now: number) => blockingTasks([t], rules, now).length === 1

// ---- A real set-up ----

const REAL = rulesOf('timed, recurring from 08:00', '@info, @flexible outside sun, @work outside mon-fri 08:00-18:00')

test('a routine with an hour waits for it, even late from an earlier day or before the hour of the others', () => {
  for (const day of [WED, WED - 2]) {
    const evening = routine({ due: due(day, '18:00') })
    expect(blocks(evening, REAL, at(WED, '17:59'))).toBe(false)
    expect(blocks(evening, REAL, at(WED, '18:00'))).toBe(true)
  }
  const early = routine({ due: due(WED, '06:30') })
  expect(blocks(early, REAL, at(WED, '06:29'))).toBe(false)
  expect(blocks(early, REAL, at(WED, '06:30'))).toBe(true)
})

test('a routine without an hour blocks from the hour its line gives', () => {
  expect(blocks(routine(), REAL, at(WED, '07:59'))).toBe(false)
  expect(blocks(routine(), REAL, at(WED, '08:00'))).toBe(true)
})

test('a one-off blocks once its hour is past, then all day the next days, and never without an hour', () => {
  const cutoff = task({ due: due(WED, '16:00') })
  expect(blocks(cutoff, REAL, at(WED, '15:59'))).toBe(false)
  expect(blocks(cutoff, REAL, at(WED, '16:00'))).toBe(true)
  expect(verdictOf(cutoff, REAL, at(WED + 1, '00:10'))).toEqual({ kind: 'blocks', since: null, rule: 'timed' })
  expect(blocks(task(), REAL, at(WED + 1, '23:00'))).toBe(false)
})

test('an except line wins, on its days and hours only', () => {
  expect(blocks(routine({ labels: ['info'] }), REAL, at(SUN, '12:00'))).toBe(false)

  const flexible = routine({ labels: ['flexible'], due: due(MON) })
  expect(blocks(flexible, REAL, at(SAT, '12:00'))).toBe(false)
  expect(blocks(flexible, REAL, at(SUN, '07:59'))).toBe(false)
  expect(blocks(flexible, REAL, at(SUN, '08:00'))).toBe(true)

  const work = routine({ labels: ['work'], due: due(MON) })
  expect(blocks(work, REAL, at(MON, '17:59'))).toBe(true)
  expect(blocks(work, REAL, at(MON, '18:00'))).toBe(false)
  expect(blocks(work, REAL, at(SAT, '12:00'))).toBe(false)
})

test('a task due after today never blocks', () => {
  expect(verdictOf(routine({ due: due(WED + 1, '06:00') }), REAL, at(WED, '12:00'))).toEqual({ kind: 'never', except: null })
})

// ---- What the person is told ----

test('the tasks that block come by priority, then the oldest due, each with its hour and its line', () => {
  const tasks = [
    task({ id: 'late', due: due(WED, '10:00') }),
    task({ id: 'older', due: due(MON, '10:00') }),
    routine({ id: 'first', priority: 1 }),
    task({ id: 'not yet', priority: 1, due: due(WED, '20:00') }),
  ]
  expect(blockingTasks(tasks, REAL, at(WED, '12:00')).map(b => [b.task.id, b.since, b.rule])).toEqual([
    ['first', '08:00', 'recurring from 08:00'],
    ['older', null, 'timed'],
    ['late', '10:00', 'timed'],
  ])
})

test('since is the start of the stretch under way, by the line that has blocked the longest', () => {
  const rules = rulesOf('p1 from 09:00, recurring from 08:00, @work outside 08:00-18:00', '@quiet on 12:00-14:00')
  expect(verdictOf(routine({ priority: 1 }), rules, at(WED, '10:00'))).toEqual({ kind: 'blocks', since: '08:00', rule: 'recurring from 08:00' })
  expect(verdictOf(task({ labels: ['work'] }), rules, at(WED, '19:00'))).toMatchObject({ since: '18:00' })
  expect(verdictOf(task({ labels: ['work'] }), rules, at(WED, '07:00'))).toMatchObject({ since: null })
  // An except line that has just ended starts a new stretch.
  expect(verdictOf(routine({ labels: ['quiet'] }), rules, at(WED, '15:00'))).toMatchObject({ since: '14:00' })
})

test('a task that does not block says when it will today, or the line that spares it', () => {
  expect(verdictOf(routine({ due: due(MON, '18:00') }), REAL, at(WED, '09:00'))).toEqual({ kind: 'later', at: '18:00', rule: 'timed' })
  expect(verdictOf(routine({ labels: ['work'], due: due(WED, '06:30') }), REAL, at(WED, '07:00'))).toEqual({ kind: 'later', at: '08:00', rule: 'timed' })
  // Its hour comes when the except line holds again: spared, not later.
  expect(verdictOf(routine({ labels: ['work'], due: due(WED, '19:00') }), REAL, at(WED, '09:00'))).toEqual({ kind: 'never', except: '@work outside mon-fri 08:00-18:00' })
  expect(verdictOf(task({ labels: ['info'] }), REAL, at(WED, '09:00'))).toEqual({ kind: 'never', except: null })
})

test('a line reads in plain English', () => {
  const lines = parseLines('recurring from 8:00, @flexible outside sun, once untimed p1 @a @b #"Around the house" on mon-fri sun 08:00-18:00, timed on 08:00-18:00')
  if ('error' in lines) throw new Error(lines.error)
  expect(lines.map(describeRule)).toEqual([
    'recurring tasks, from 08:00',
    'tasks labelled flexible, outside Sunday',
    'one-off tasks without an hour of priority 1 labelled a and b in Around the house, on Monday to Friday and Sunday 08:00-18:00',
    'tasks with an hour, from 08:00 to 18:00',
  ])
})

// ---- How a line reads ----

test('the selectors of a line all have to match', () => {
  const rules = rulesOf('@a @b p1 untimed')
  const full = { labels: ['b', 'c', 'a'], priority: 1 } as const
  expect(blocks(task({ ...full, labels: [...full.labels] }), rules, at(WED, '12:00'))).toBe(true)
  expect(blocks(task({ priority: 1, labels: ['a'] }), rules, at(WED, '12:00'))).toBe(false)
  expect(blocks(task({ labels: ['a', 'b'] }), rules, at(WED, '12:00'))).toBe(false)
  expect(blocks(task({ priority: 1, labels: ['a', 'b'], due: due(WED, '08:00') }), rules, at(WED, '12:00'))).toBe(false)
})

test('a name compares without case nor what surrounds it, accents counting', () => {
  const isIn = (line: string, project: string | null) => blocks(task({ project }), rulesOf(line), at(WED, '12:00'))
  expect(isIn('#perso', '🏠 Perso')).toBe(true)
  expect(isIn('#"Home, sweet home"', 'home, sweet HOME ❤️')).toBe(true)
  // The same accent, composed on one side and not on the other.
  expect(isIn('#e\u0301te\u0301', '\u00c9t\u00e9')).toBe(true)
  expect(isIn('#ete', '\u00c9t\u00e9')).toBe(false)
  expect(isIn('#perso', 'Personal')).toBe(false)
  expect(isIn('#perso', null)).toBe(false)
  // Without a letter there is nothing to strip down to: one emoji is not another.
  expect(isIn('#🏠', '🏠')).toBe(true)
  expect(isIn('#🏠', '💼')).toBe(false)
})

test('days may wrap over the week, and a day may end at 24:00', () => {
  const rules = rulesOf('untimed ON Sat-Mon 20:00-24:00')
  const days = [MON, MON + 1, SAT - 1, SAT, SUN].map(d => blocks(task({ due: due(MON) }), rules, at(d, '23:59')))
  expect(days).toEqual([true, false, false, true, true])
  expect(blocks(task({ due: due(MON) }), rules, at(SAT, '19:59'))).toBe(false)
})

test('lines are separated by commas or newlines, and empty ones are no line', () => {
  const lines = parseLines(' timed ,\r\n@"a, b"\n\n, once,')
  expect('error' in lines ? lines : lines.map(l => l.text)).toEqual(['timed', '@"a, b"', 'once'])
  expect(parseLines(' ')).toEqual([])
})

test('a line that does not read says which word and what is accepted', () => {
  expect(errorOf('timed, flexibles')).toBe('"flexibles" is not a word a line knows: @label, #project, p1 to p4, recurring, once, timed, untimed, then from, on or outside.')
  for (const [line, part] of [
    ['from 08:00', '"from 08:00" names no task'],
    ['#a #b', '"#b" contradicts the same line, a task is in one project: write two lines'],
    ['p1 p2', '"p2" contradicts'],
    ['recurring once', '"once" contradicts'],
    ['timed untimed', '"untimed" contradicts'],
    ['#"Around the house, timed', '"#"Around the house, timed" is not a full name'],
    ['timed @', '"@" is not a full name'],
    ['timed from', '"from" needs an hour'],
    ['timed from 24:00', '"24:00" is not an hour'],
    ['timed from 08:00-18:00', 'or on 08:00-18:00'],
    ['timed outside', '"outside" needs days or hours'],
    ['timed on lundi', '"lundi" is not a day'],
    ['timed on 08:00', '"08:00" is not a range of hours'],
    ['timed on 22:00-06:00', '"22:00-06:00" has to end after it starts'],
    ['timed on 08:00-08:00', 'has to end after it starts'],
    ['timed from 08:00 recurring', '"recurring" comes too late'],
  ] as const) {
    expect(errorOf(line)).toContain(part)
  }
  expect(parseRules('timed', 'p5')).toMatchObject({ error: expect.stringContaining('except: "p5"') })
})
