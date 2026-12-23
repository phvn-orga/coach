// The coach's rules, pure so the tests pin each one: how a line of the `block`
// and `except` settings reads, which due tasks block at a given time, and why.
// Hours are 'HH:MM' strings all along, which compare as text.

import type { BlockingTask, Task } from '../types'

/** When a line holds: the days and hours it names, or all the rest of the week. */
type When = {
  isOutside: boolean
  /** Ranges of days, 0 = Sunday, both ends included; a range may wrap. None means every day. */
  days: [number, number][]
  from: string
  /** Exclusive, up to '24:00'. */
  to: string
}

/** A line of a setting; a field left null is not asked of the task. */
export type Rule = {
  /** The line as written, trimmed. */
  text: string
  labels: string[]
  project: string | null
  priority: Task['priority'] | null
  isRecurring: boolean | null
  isTimed: boolean | null
  when: When | null
}
export type Rules = { block: Rule[]; except: Rule[] }
export type RuleError = { error: string }

export type Verdict =
  /** `since` is null when it blocks from the start of the day. */
  | { kind: 'blocks'; since: string | null; rule: string }
  /** It will block later today, from `at`. */
  | { kind: 'later'; at: string; rule: string }
  /** Not again today: the `except` line that spares it, or null when no `block` line matches. */
  | { kind: 'never'; except: string | null }

type Clock = { day: string; time: string; dow: number }

const MIDNIGHT = '00:00'
const DAY_END = '24:00'
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

// ---- Reading the settings ----

/** An hour as written, `8:00` to `08:00`; null when it is not one. */
const hourOf = (word: string): string | null => {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(word)
  return m?.[1] && Number(m[1]) < 24 ? word.padStart(5, '0') : null
}

/**
 * A label or project name as it compares: without case, nor what surrounds its
 * letters and digits. A name with neither, an emoji alone, compares whole.
 */
const nameKey = (name: string): string => {
  const plain = name.normalize('NFC').toLowerCase().trim()
  // The marks after the last letter belong to it: some have no composed form.
  return /[\p{L}\p{N}](?:.*[\p{L}\p{N}])?\p{M}*/su.exec(plain)?.[0] ?? plain
}

const parseWhen = (words: readonly string[]): When | RuleError => {
  const [keyword = '', ...rest] = words.map(w => w.toLowerCase())
  const when: When = { isOutside: keyword === 'outside', days: [], from: MIDNIGHT, to: DAY_END }
  if (rest.length === 0) return { error: `"${keyword}" needs ${keyword === 'from' ? 'an hour, like from 08:00' : `days or hours, like ${keyword} mon-fri 08:00-18:00`}.` }
  let hasHours = false
  for (const word of rest) {
    if (hasHours) return { error: `"${word}" comes too late: a line ends with its hours, and a comma starts another line.` }
    if (keyword === 'from') {
      const from = hourOf(word)
      if (!from) return { error: `"${word}" is not an hour: write from 08:00, or on 08:00-18:00 when it also ends.` }
      when.from = from
      hasHours = true
      continue
    }
    const [first = '', last = first, ...more] = word.split('-')
    if (/^\d/.test(word)) {
      const from = hourOf(first)
      const to = last === DAY_END ? last : hourOf(last)
      if (!from || !to || !word.includes('-') || more.length > 0) return { error: `"${word}" is not a range of hours: write it like 08:00-18:00.` }
      if (from >= to) return { error: `"${word}" has to end after it starts: for a night, write it like outside 06:00-22:00.` }
      Object.assign(when, { from, to })
      hasHours = true
      continue
    }
    const range: [number, number] = [DAYS.indexOf(first), DAYS.indexOf(last)]
    if (range.includes(-1) || more.length > 0) return { error: `"${word}" is not a day: mon, tue, wed, thu, fri, sat, sun, or a range like mon-fri, then hours like 08:00-18:00.` }
    when.days.push(range)
  }
  return when
}

const parseLine = (text: string): Rule | RuleError => {
  const words = text.match(/(?:"[^"]*"?|[^\s"])+/g) ?? []
  const at = words.findIndex(w => /^(from|on|outside)$/i.test(w))
  const selectors = at < 0 ? words : words.slice(0, at)
  if (selectors.length === 0) return { error: `"${text}" names no task: start with @label, #project, p1 to p4, recurring, once, timed or untimed.` }
  const rule: Rule = { text, labels: [], project: null, priority: null, isRecurring: null, isTimed: null, when: null }
  const twoLines = (word: string, why: string): RuleError => ({ error: `"${word}" contradicts the same line, ${why}: write two lines, separated by a comma.` })
  for (const word of selectors) {
    const key = word.toLowerCase()
    if (/^[@#]/.test(word)) {
      const m = /^.(?:"([^"]+)"|([^"]+))$/.exec(word)
      const name = (m?.[1] ?? m?.[2] ?? '').trim()
      if (!name) return { error: `"${word}" is not a full name: write it like ${word[0]}home, or ${word[0]}"Around the house" with both quotes when it has spaces.` }
      if (word.startsWith('@')) rule.labels.push(name)
      else if (rule.project !== null && nameKey(rule.project) !== nameKey(name)) return twoLines(word, 'a task is in one project')
      else rule.project = name
    } else if (/^p[1-4]$/.test(key)) {
      const priority = Number(key[1]) as Task['priority']
      if (rule.priority !== null && rule.priority !== priority) return twoLines(word, 'a task has one priority')
      rule.priority = priority
    } else if (key === 'recurring' || key === 'once') {
      const isRecurring = key === 'recurring'
      if (rule.isRecurring === !isRecurring) return twoLines(word, 'a task is either recurring or once')
      rule.isRecurring = isRecurring
    } else if (key === 'timed' || key === 'untimed') {
      const isTimed = key === 'timed'
      if (rule.isTimed === !isTimed) return twoLines(word, 'a task is either timed or untimed')
      rule.isTimed = isTimed
    } else return { error: `"${word}" is not a word a line knows: @label, #project, p1 to p4, recurring, once, timed, untimed, then from, on or outside.` }
  }
  if (at < 0) return rule
  const when = parseWhen(words.slice(at))
  return 'error' in when ? when : { ...rule, when }
}

/** One setting's text. An empty text is no line. */
export function parseLines(text: string): Rule[] | RuleError {
  const rules: Rule[] = []
  // A quote left open runs to the end of its row, so that its error shows all it swallowed.
  for (const line of text.match(/(?:"[^"\n]*"?|[^",\n])+/g) ?? []) {
    if (!line.trim()) continue
    const rule = parseLine(line.trim())
    if ('error' in rule) return rule
    rules.push(rule)
  }
  return rules
}

/** Both settings; the error names the setting. */
export function parseRules(block: string, except: string): Rules | RuleError {
  const blockRules = parseLines(block)
  if ('error' in blockRules) return { error: `block: ${blockRules.error}` }
  const exceptRules = parseLines(except)
  if ('error' in exceptRules) return { error: `except: ${exceptRules.error}` }
  return { block: blockRules, except: exceptRules }
}

// ---- Saying a line ----

const listed = (items: readonly string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

const describeWhen = ({ isOutside, days, from, to }: When): string => {
  const hours = from === MIDNIGHT && to === DAY_END ? '' : `${from}-${to}`
  if (days.length === 0 && !isOutside) return to === DAY_END ? `from ${from}` : `from ${from} to ${to}`
  const names = listed(days.map(([a, b]) => (a === b ? `${DAY_NAMES[a]}` : `${DAY_NAMES[a]} to ${DAY_NAMES[b]}`)))
  return [isOutside ? 'outside' : 'on', names, hours].filter(Boolean).join(' ')
}

/** One line in plain English: "recurring tasks, from 08:00", "tasks labelled flexible, outside Sunday". */
export function describeRule(rule: Rule): string {
  const tasks = [
    rule.isRecurring === null ? '' : rule.isRecurring ? 'recurring' : 'one-off',
    'tasks',
    rule.isTimed === null ? '' : rule.isTimed ? 'with an hour' : 'without an hour',
    rule.priority === null ? '' : `of priority ${rule.priority}`,
    rule.labels.length === 0 ? '' : `labelled ${listed(rule.labels)}`,
    rule.project === null ? '' : `in ${rule.project}`,
  ]
  return tasks.filter(Boolean).join(' ') + (rule.when ? `, ${describeWhen(rule.when)}` : '')
}

// ---- Applying the rules ----

/** Local date and hour. */
export function localClock(ms: number): Clock {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return { day: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, time: `${two(d.getHours())}:${two(d.getMinutes())}`, dow: d.getDay() }
}

const holds = ({ isOutside, days, from, to }: When, { dow, time }: Clock): boolean => {
  const isDay = days.length === 0 || days.some(([a, b]) => (a <= b ? a <= dow && dow <= b : a <= dow || dow <= b))
  return (isDay && from <= time && time < to) !== isOutside
}

const matches = (rule: Rule, task: Task, clock: Clock): boolean => {
  const { project } = task
  const labels = task.labels.map(nameKey)
  return (
    rule.labels.every(l => labels.includes(nameKey(l))) &&
    (rule.project === null || (project !== null && nameKey(project) === nameKey(rule.project))) &&
    (rule.priority === null || rule.priority === task.priority) &&
    (rule.isRecurring === null || rule.isRecurring === task.isRecurring) &&
    (rule.isTimed === null || rule.isTimed === (task.due.time !== null)) &&
    (rule.when === null || holds(rule.when, clock))
  )
}

/** The hour before which the task never blocks today: a routine late from an earlier day waits for its hour again, a one-off is past it. */
const ownHour = ({ due, isRecurring }: Task, day: string) => (due.time === null || (!isRecurring && due.day < day) ? MIDNIGHT : due.time)

/** The `block` lines that match at that time, and the `except` line that then spares the task. */
const linesAt = (task: Task, rules: Rules, clock: Clock): { block: Rule[]; except: Rule | undefined } => ({
  block: task.due.day > clock.day || clock.time < ownHour(task, clock.day) ? [] : rules.block.filter(r => matches(r, task, clock)),
  except: rules.except.find(r => matches(r, task, clock)),
})

/** Where one task due today or before stands for the rest of the day, for the person to understand the rules. */
export function verdictOf(task: Task, rules: Rules, now: number): Verdict {
  const clock = localClock(now)
  const at = (time: string) => linesAt(task, rules, { ...clock, time })
  // What holds changes only at these hours, so looking at each tells the whole day.
  const edges = [MIDNIGHT, ownHour(task, clock.day), ...[...rules.block, ...rules.except].flatMap(r => (r.when ? [r.when.from, r.when.to] : []))].sort()
  const past = edges.filter(t => t <= clock.time).reverse()
  const coming = edges.filter(t => t > clock.time && t < DAY_END)

  const current = at(clock.time)
  if (current.block.length > 0 && !current.except) {
    // Each line's hour is the start of the stretch it has blocked without a break.
    const startOf = (rule: Rule) => {
      const broken = past.findIndex(t => at(t).except || !at(t).block.includes(rule))
      return (broken < 0 ? past.at(-1) : past[broken - 1]) ?? clock.time
    }
    const longest = current.block.map(rule => ({ rule, start: startOf(rule) })).reduce((a, b) => (b.start < a.start ? b : a))
    return { kind: 'blocks', since: longest.start === MIDNIGHT ? null : longest.start, rule: longest.rule.text }
  }

  let sparedBy: Rule | undefined
  for (const time of [clock.time, ...coming]) {
    const { block: [rule], except } = at(time)
    if (rule && !except) return { kind: 'later', at: time, rule: rule.text }
    if (rule) sparedBy ??= except
  }
  return { kind: 'never', except: sparedBy?.text ?? null }
}

/** The tasks that block at `now` (ms, local time), highest priority first, then the oldest due. */
export function blockingTasks(tasks: readonly Task[], rules: Rules, now: number): BlockingTask[] {
  const dueKey = ({ due }: Task) => `${due.day} ${due.time ?? ''}`
  return tasks
    .flatMap(task => {
      const v = verdictOf(task, rules, now)
      return v.kind === 'blocks' ? [{ task, since: v.since, rule: v.rule }] : []
    })
    .sort((a, b) => a.task.priority - b.task.priority || (dueKey(a.task) < dueKey(b.task) ? -1 : dueKey(a.task) > dueKey(b.task) ? 1 : 0))
}
