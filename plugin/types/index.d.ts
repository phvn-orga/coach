// The mod's contract: what a task source hands the coach, and what the mod
// publishes in its state. Only the mod writes its state, anyone reads it.

/**
 * A task due today or before, as its source gives it: facts only. What blocks
 * is decided by the coach's rules, never by a source.
 */
export type Task = {
  /** The source's own id, which completes or moves the task. */
  id: string
  title: string
  due: {
    /** Local day, `YYYY-MM-DD`. */
    day: string
    /** Local hour, `HH:MM`; null for a task due on a day only. */
    time: string | null
  }
  isRecurring: boolean
  labels: string[]
  /** The project's name; null when the task is in none or the source has no projects. */
  project: string | null
  /** 1 is the highest, 4 the lowest and the one of a task given none. */
  priority: 1 | 2 | 3 | 4
}

/** A task that blocks now. */
export type BlockingTask = {
  task: Task
  /** The hour it has blocked since, `HH:MM`; null when it blocks all day. */
  since: string | null
  /** The line of the `block` setting that makes it block, as written. */
  rule: string
}

/** Where the gate stands. Every session follows what the others change (the tasks read, a pause) within seconds. */
export type CoachGate = {
  /** The tasks that block, a pause or a freed conversation left out of account. */
  blocking: BlockingTask[]
  /** When the tasks were last read from the source, by any session (ms); null before the first reading, or when this session's last one failed. */
  readAt: number | null
  /** No session is stopped before then (ms); null when not paused. */
  pausedUntil: number | null
  /** Whether this conversation is never stopped. */
  isFree: boolean
}

/** `$.coach`, for whoever changes tasks outside the coach. */
export type Coach = {
  /**
   * Reads the tasks from the source again and counts what blocks, to call after
   * a task changed elsewhere. The tasks read are shared: one call serves every
   * session of the machine. False when the source did not answer.
   */
  refresh: () => Promise<boolean>
}

declare module 'claude-code' {
  interface EngineInterface {
    coach: Coach
  }
  interface PluginState {
    coach: {
      gate: Shaped<CoachGate>
    }
  }
}
