// The gate: while a task blocks, a prompt the person types waits on a
// question about it, asked through `$.ui.ask`, which a phone following the
// session answers too. The prompt goes once nothing blocks, or once the person
// takes a bypass: a pause for every session, or this conversation freed.
//
// It never holds a prompt on a doubt: rules that do not read, a source that
// does not answer or a failure of the mod all let it through.
//
// The tasks, the pause and the freed conversations are in $.store, which the
// sessions of this machine share: a task done in one no longer blocks the others.

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { BlockingTask, CoachGate, Task } from '../types'
import { CHOICES, HOUR_MS, USAGE, durationMs, questionText, readAnswer, statusText } from './answers'
import { blockingTasks, localClock, parseRules } from './rules'
import type { Rules } from './rules'
import { complete, dueTasks, isAvailable, postpone } from './source'

type $ = EngineInterface

const NONE: CoachGate = { blocking: [], readAt: null, pausedUntil: null, isFree: false }
// Change the tag when CoachGate's fields change: a value an earlier version stored outlives a reload.
const gate = atom({ plugin: 'coach', key: 'gate' } as const, NONE, { shape: 'gate-1' })

/** How old the tasks read may be when they stop nothing (ms). */
export const TASKS_TTL_MS = 5 * 60_000
/** How old they may be when they would stop a prompt: a task just done elsewhere must not. */
export const STOP_TTL_MS = 5_000
/** How long a source that did not answer is left alone, so that no prompt waits on it again. */
export const RETRY_MS = 60_000
/** Freed conversations untouched this long are forgotten. */
export const FREE_KEEP_MS = 30 * 24 * HOUR_MS

let rules: Rules = { block: [], except: [] }
let rulesError: string | null = null
let failedAt: number | null = null
// A question is open: a second one would ask about the same task.
let isAsking = false

/** The two settings, read at each load: the engine loads the mod again when one changes. */
export function readOptions(options: Readonly<Record<string, unknown>>) {
  const parsed = parseRules(String(options.block ?? ''), String(options.except ?? ''))
  rulesError = 'error' in parsed ? parsed.error : null
  rules = 'error' in parsed ? { block: [], except: [] } : parsed
}

// ---- The store ----

type Stored = { at: number; tasks: Task[] }

async function storedTasks($: $): Promise<Stored | null> {
  const s = (await $.store.get('tasks')) as Partial<Stored> | undefined
  return s && typeof s.at === 'number' && Array.isArray(s.tasks) ? (s as Stored) : null
}

/** The tasks due, at most `maxAge` old; null when the source does not answer. */
async function tasksDue($: $, maxAge: number): Promise<Stored | null> {
  const now = await $.clock.now()
  const held = await storedTasks($)
  if (held !== null && now - held.at <= maxAge && held.at <= now) return held
  if (failedAt !== null && now - failedAt < RETRY_MS) return null
  const tasks = await dueTasks($)
  if (tasks === null) {
    failedAt = now
    return null
  }
  failedAt = null
  const stored = { at: now, tasks }
  await $.store.set('tasks', stored)
  return stored
}

/** Takes a task done or moved out of the tasks held, for every session: the source may take a moment to say so. */
async function forgetTask($: $, id: string) {
  const held = await storedTasks($)
  if (held !== null) await $.store.set('tasks', { ...held, tasks: held.tasks.filter(t => t.id !== id) })
}

async function pausedUntil($: $): Promise<number | null> {
  const until = await $.store.get('pausedUntil')
  return typeof until === 'number' && until > (await $.clock.now()) ? until : null
}

async function freeKey($: $) {
  return `free:${await $.session.id()}`
}

async function isFree($: $) {
  return (await $.store.get(await freeKey($))) !== undefined
}

async function pause($: $, ms: number): Promise<number> {
  const until = (await $.clock.now()) + ms
  await $.store.set('pausedUntil', until)
  return until
}

async function free($: $) {
  await $.store.set(await freeKey($), await $.clock.now())
}

/** Forgets the conversations freed long ago. */
export async function purgeFree($: $) {
  const now = await $.clock.now()
  for (const key of await $.store.keys()) {
    if (!key.startsWith('free:')) continue
    const at = await $.store.get(key)
    if (typeof at !== 'number' || now - at > FREE_KEEP_MS) await $.store.delete(key)
  }
}

// ---- What blocks ----

async function publish($: $, change: Partial<CoachGate>) {
  await update($, gate, g => ({ ...g, ...change }))
}

/** The tasks that block now, from tasks read just now when there are some; none when the source does not answer. */
async function blockingNow($: $): Promise<BlockingTask[]> {
  let due = await tasksDue($, TASKS_TTL_MS)
  let blocking = due === null ? [] : blockingTasks(due.tasks, rules, await $.clock.now())
  if (blocking.length > 0) {
    due = await tasksDue($, STOP_TTL_MS)
    blocking = due === null ? [] : blockingTasks(due.tasks, rules, await $.clock.now())
  }
  await publish($, { blocking, readAt: due?.at ?? null })
  return blocking
}

/**
 * `$.coach.refresh()`: the tasks read again whatever their age, for whoever
 * just changed one; every session then goes by them. Whether the source answered.
 */
export async function refresh($: $): Promise<boolean> {
  // Asked for: the source is read even if it just failed.
  failedAt = null
  const due = await tasksDue($, -1)
  await publish($, { blocking: due === null ? [] : blockingTasks(due.tasks, rules, await $.clock.now()), readAt: due?.at ?? null })
  return due !== null
}

// ---- The stop ----

/** A prompt in the person's own words: typed in the terminal or on a phone, or sent for them by a mod. */
export function isTyped(origin: { kind: string; asUser?: boolean } | undefined) {
  return origin?.kind === 'composer' || origin?.kind === 'bridge' || (origin?.kind === 'plugin' && origin.asUser === true)
}

/**
 * Asks about each blocking task until none is left. Whether the prompt goes:
 * not when the person dismisses the question.
 */
async function settle($: $, first: BlockingTask[]): Promise<boolean> {
  let blocking = first
  let note: string | null = null
  while (blocking[0] !== undefined) {
    const { task } = blocking[0]
    let text: string
    try {
      text = await $.ui.ask(questionText(blocking, note), { header: 'Coach', options: CHOICES })
    } catch {
      return false
    }
    note = null
    const answer = readAnswer(text, await $.clock.now())
    if (answer === null) {
      note = `"${text}" is no later day nor a pause of a day at most.`
      continue
    }
    if (answer.kind === 'pause') {
      await publish($, { pausedUntil: await pause($, answer.ms) })
      return true
    }
    if (answer.kind === 'free') {
      await free($)
      await publish($, { isFree: true })
      return true
    }
    const isTaken = answer.kind === 'done' ? await complete($, task.id) : await postpone($, task.id, answer.day)
    if (isTaken) await forgetTask($, task.id)
    // Refused: perhaps done elsewhere while the question was open. Read again, it is asked about only if it still blocks.
    else note = `"${task.title}" could not be ${answer.kind === 'done' ? 'checked off' : 'moved'}.`
    blocking = await blockingNow($)
  }
  return true
}

// A prompt that does not go. The engine leaves a typed one in the box; one a
// mod sent is put there; a phone's box is out of reach, so the reason gives its text back.
async function sendBack($: $, e: { text: string; origin?: { kind: string } }, why: string) {
  if (e.origin?.kind === 'bridge') return { drop: `coach: ${why} Not sent: ${e.text}` }
  if (e.origin?.kind === 'plugin') await $.prompt.fill({ text: e.text }).catch(() => undefined)
  return { drop: `coach: ${why}` }
}

/** `prompt.submit`. */
export async function promptSubmit($: $, e: any, next: any) {
  if (rulesError !== null || rules.block.length === 0 || !isTyped(e.origin)) return next(e)
  const [until, isFreed] = [await pausedUntil($), await isFree($)]
  await publish($, { pausedUntil: until, isFree: isFreed })
  if (until !== null || isFreed) return next(e)
  const blocking = await blockingNow($)
  if (blocking[0] === undefined) return next(e)
  if (isAsking) return sendBack($, e, 'answer the open question first.')
  isAsking = true
  let isGoing: boolean
  try {
    isGoing = await settle($, blocking)
  } finally {
    isAsking = false
  }
  return isGoing ? next(e) : sendBack($, e, `"${blocking[0].task.title}" is due. /coach pause lets prompts through for an hour.`)
}

// ---- The session's start and `/coach` ----

/** Says once per load that the settings do not read, since nothing is stopped then. */
export function sayRulesError($: $) {
  if (rulesError !== null) $.ui.toast(`coach stops nothing until its settings read: ${rulesError}`, { timeoutMs: 10_000 })
}

/** `/coach`: with no argument, where the tasks and the rules stand; else the bypass. */
export async function runCommand($: $, args: string): Promise<string> {
  const [verb = '', ...rest] = args.trim().toLowerCase().split(/\s+/)
  if (verb === 'pause') {
    const ms = rest.length === 0 ? HOUR_MS : durationMs(rest.join(' '))
    if (ms === null) return `"${rest.join(' ')}" is not a pause of a day at most, such as 30m or 2h.`
    const until = await pause($, ms)
    await publish($, { pausedUntil: until })
    return `Paused until ${localClock(until).time}, in every session.`
  }
  if (verb === 'free') {
    await free($)
    await publish($, { isFree: true })
    return 'This conversation is free: none of its prompts is stopped.'
  }
  if (verb === 'resume') {
    await $.store.delete('pausedUntil')
    await $.store.delete(await freeKey($))
    await publish($, { pausedUntil: null, isFree: false })
    return 'Prompts are stopped again while a task blocks.'
  }
  if (verb !== '') return USAGE
  if (rulesError !== null) return `Nothing is stopped until the settings read: ${rulesError}`
  if (!(await isAvailable($))) return 'No task source is set up: nothing is stopped. The README says where the Todoist token goes.'
  await publish($, { pausedUntil: await pausedUntil($), isFree: await isFree($) })
  const tasks = (await refresh($)) ? ((await storedTasks($))?.tasks ?? null) : null
  return statusText({ tasks, rules, gate: await read($, gate), now: await $.clock.now() })
}
