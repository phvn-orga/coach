// What the person answers to the question a stopped prompt opens, and what
// `/coach` prints. Pure, so the tests cover it.

import type { BlockingTask, CoachGate, Task } from '../types'
import { describeRule, localClock, verdictOf } from './rules'
import type { Rules } from './rules'

export const CHOICES = ['Done', 'Tomorrow', 'Pause 1 hour', 'Free this conversation'] as const

export type Answer = { kind: 'done' } | { kind: 'postpone'; day: string } | { kind: 'pause'; ms: number } | { kind: 'free' }

export const HOUR_MS = 3600_000

/** A length of time: `30m`, `2h`, `1h30`; null when it is none, or lasts more than a day. */
export function durationMs(text: string): number | null {
  const m = /^(?:(\d{1,2})\s*h(?:ours?)?)?\s*(?:(\d{1,4})\s*(?:m(?:in(?:utes?)?)?)?)?$/i.exec(text.trim())
  // A bare number says no unit: only after hours (`1h30`) does it mean minutes.
  if (!m || (m[1] === undefined && !/m/i.test(text))) return null
  const ms = Number(m[1] ?? 0) * HOUR_MS + Number(m[2] ?? 0) * 60_000
  return ms > 0 && ms <= 24 * HOUR_MS ? ms : null
}

/** A day after today: `2026-12-28`, `28/12` (day, month) or `+3`; null when it is none, or no later day. */
export function laterDay(text: string, now: number): string | null {
  const t = text.trim()
  const today = new Date(now)
  const [y, m, d] = [today.getFullYear(), today.getMonth(), today.getDate()]
  // Null for a day the calendar does not have, which Date would roll over.
  const dayOf = (year: number, month: number, date: number) => {
    const at = new Date(year, month - 1, date)
    return at.getMonth() === month - 1 && at.getDate() === date ? localClock(at.getTime()).day : null
  }
  const isLater = (day: string | null): day is string => day !== null && day > localClock(now).day
  const plus = /^\+(\d{1,3})$/.exec(t)
  if (plus) {
    const day = localClock(new Date(y, m, d + Number(plus[1])).getTime()).day
    return isLater(day) ? day : null
  }
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t)
  if (iso) {
    const day = dayOf(Number(iso[1]), Number(iso[2]), Number(iso[3]))
    return isLater(day) ? day : null
  }
  const short = /^(\d{1,2})\/(\d{1,2})$/.exec(t)
  if (!short) return null
  // A day already past this year is next year's.
  const [date, month] = [Number(short[1]), Number(short[2])]
  return [dayOf(y, month, date), dayOf(y + 1, month, date)].find(isLater) ?? null
}

/** The person's answer, a choice or what they typed under Other; null when it reads as neither. */
export function readAnswer(text: string, now: number): Answer | null {
  const t = text.trim().toLowerCase()
  if (t === 'done') return { kind: 'done' }
  if (t === 'pause 1 hour') return { kind: 'pause', ms: HOUR_MS }
  if (t === 'free this conversation') return { kind: 'free' }
  const day = laterDay(t === 'tomorrow' ? '+1' : t, now)
  if (day !== null) return { kind: 'postpone', day }
  const ms = durationMs(t.replace(/^pause\s+/, ''))
  return ms === null ? null : { kind: 'pause', ms }
}

const since = (b: BlockingTask) => (b.since === null ? '' : ` since ${b.since}`)

/** The question a stopped prompt opens, about the first task that blocks; `note` says why it is asked again. */
export function questionText(blocking: readonly BlockingTask[], note: string | null): string {
  const first = blocking[0]!
  const more = blocking.length - 1
  return [
    ...(note === null ? [] : [note]),
    `"${first.task.title}" is due and blocks your prompts${since(first)}${more > 0 ? `, and ${more} more after it` : ''}.`,
    'Under Other: another day (+3, 28/12) or another pause (30m, 2h).',
    'What about it?',
  ].join(' ')
}

/** What `/coach` prints: where each task due stands, the rules in words, the bypass. */
export function statusText(s: { tasks: readonly Task[] | null; rules: Rules; gate: CoachGate; now: number }): string {
  const { tasks, rules, gate, now } = s
  const lines: string[] = []
  if (gate.isFree) lines.push('This conversation is free: none of its prompts is stopped. /coach resume ends that.', '')
  if (gate.pausedUntil !== null) lines.push(`Paused until ${localClock(gate.pausedUntil).time}, in every session. /coach resume ends that.`, '')
  if (tasks === null) lines.push('The tasks could not be read: nothing is stopped meanwhile.')
  else if (tasks.length === 0) lines.push('Nothing is due.')
  else {
    const rows = tasks.map(task => ({ task, v: verdictOf(task, rules, now) }))
    const section = (title: string, kind: 'blocks' | 'later' | 'never') => {
      const of = rows.filter(r => r.v.kind === kind)
      if (of.length === 0) return
      lines.push(title)
      for (const { task, v } of of) {
        const why =
          v.kind === 'blocks'
            ? `${v.since === null ? '' : `since ${v.since}, `}by "${v.rule}"`
            : v.kind === 'later'
              ? `from ${v.at}, by "${v.rule}"`
              : v.except === null
                ? 'no line of `block` matches it'
                : `spared by "${v.except}"`
        lines.push(`- ${task.title}: ${why}`)
      }
      lines.push('')
    }
    section('Blocks now', 'blocks')
    section('Blocks later today', 'later')
    section('Due, never blocks today', 'never')
  }
  if (lines.at(-1) !== '') lines.push('')
  const list = (title: string, of: Rules['block']) =>
    lines.push(title, ...(of.length === 0 ? ['- none'] : of.map(r => `- ${r.text}: ${describeRule(r)}`)))
  // The reply is drawn as markdown: a blank line ends a list.
  list('What blocks', rules.block)
  lines.push('')
  list('What never blocks', rules.except)
  lines.push('', 'The two lists are the rows "Tasks that block" and "Tasks that never block" of /config.', USAGE)
  return lines.join('\n')
}

export const USAGE = 'Usage: /coach [pause [30m | 2h] | free | resume]'
