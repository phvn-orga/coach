// The mod's root: wires the engine's events to the gate (gate.ts), adds
// `$.coach` for whoever changes tasks elsewhere, answers `/coach`, and refuses
// a setting whose rules do not read.

import type { Register } from 'claude-code'

import type { Coach } from '../types'
import { followStore, promptSubmit, purgeFree, readOptions, refresh, runCommand, sayRulesError } from './gate'
import { parseLines } from './rules'

/** The noun as `engine.create` adds it: this mod's hook answers its call, so a call gets this only when it fails. */
const STUB: Coach = { refresh: async () => false }

/** Why a value typed in `/config` is refused; null when it reads. */
const refusal = (value: unknown) => {
  const parsed = parseLines(String(value))
  return 'error' in parsed ? parsed.error : null
}

export const register: Register = (on, options) => {
  readOptions(options)

  on('engine.create', async (_, e, next) => ({ ...(await next(e)), coach: STUB }))
  on('coach.refresh', async $ => ({ value: await refresh($) }))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'coach',
      description: 'The tasks that block your prompts and why, a pause, or this conversation freed',
      argumentHint: '[pause [30m|2h]|free|resume]',
    }).catch(() => undefined)
    sayRulesError($)
    void purgeFree($).catch(() => undefined)
    followStore($)
    return next(e)
  })

  // A failure lets the prompt through: the engine skips a hook that throws.
  on('prompt.submit', ($, e, next) => promptSubmit($, e, next))

  on('config.set', { key: 'coach.block' }, async (_, e, next) => {
    const why = refusal(e.value)
    return why === null ? next(e) : { deny: why }
  })
  on('config.set', { key: 'coach.except' }, async (_, e, next) => {
    const why = refusal(e.value)
    return why === null ? next(e) : { deny: why }
  })

  on('command.run', { command: 'coach' }, async ($, e) => ({ text: await runCommand($, e.args), isTextDisplayOnly: true as const }))
}
