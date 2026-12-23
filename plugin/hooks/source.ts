// The contract every task source fills, and the one place that says which
// source the coach reads. A source hands over facts and carries out two acts;
// it knows nothing of the rules, so another tool plugs in as one more file.
//
// The engine hands $ only to functions declared at the top of a file, never
// to an object's method: a source is a file exporting these four functions.

import type { EngineInterface } from 'claude-code'

import type { Task } from '../types'

type $ = EngineInterface

export type TaskSource = {
  /** Whether the source is set up on this machine; the coach stays silent otherwise. */
  isAvailable($: $): Promise<boolean>
  /** Every task due today or before, not done; null when the source could not be read. */
  dueTasks($: $): Promise<Task[] | null>
  /** Marks the task done (a recurring one moves to its next date). Whether the source took it. */
  complete($: $, id: string): Promise<boolean>
  /** Moves the task to `day` (`YYYY-MM-DD`), its hour and recurrence kept. Whether the source took it. */
  postpone($: $, id: string, day: string): Promise<boolean>
}

export { complete, dueTasks, isAvailable, postpone } from './todoist'
