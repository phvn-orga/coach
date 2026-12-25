# coach

A Claude Code mod that stops your prompts while a task you must do is due. You write the rules that say which tasks block, and the mod reads your tasks from a task source. Todoist is the first one.

```
"Water the plants" is due and blocks your prompts since 18:00. What about it?
❯ 1. Done
  2. Tomorrow
  3. Pause 1 hour
  4. Free this conversation
```

## Install

```sh
claude plugin marketplace add phvn-orga/coach
claude plugin install coach@coach
```

Then put your Todoist API token (Todoist: Settings, Integrations, Developer) in `~/.config/todoist/api-token`, readable by you alone. `TODOIST_TOKEN_FILE` names another file. Without a token the mod stops nothing.

Works on Linux and Windows.

## The rules

Two settings, edited in `/config`:

| Setting | Default |
| --- | --- |
| Tasks that block (`block`) | `timed, recurring from 08:00` |
| Tasks that never block (`except`) | none |

A due task blocks when a line of `block` matches it and no line of `except` does. The order of the lines does not count.

> [!NOTE]
> A task with an hour never blocks before that hour. A recurring task late from an earlier day waits for its hour again. A one-off task past its hour blocks until it is done or moved.

A line says which tasks, then optionally when. Words side by side add up, and a comma starts another line.

| Which tasks | |
| --- | --- |
| `@label`, `#project` | Quote a name with spaces: `#"Around the house"`. Case and surrounding emojis do not count. |
| `p1` to `p4` | The priority, 1 the highest |
| `recurring`, `once` | Whether the task repeats |
| `timed`, `untimed` | Whether it has an hour |

| When | |
| --- | --- |
| `from 08:00` | From that hour to the end of the day |
| `on mon-fri 08:00-18:00` | Only on those days, those hours, or both |
| `outside sun` | All the rest of the time |

For example:

```
block:   timed, recurring from 08:00, #Admin p1 from 09:00
except:  @info, @flexible outside sun, @work outside mon-fri 08:00-18:00
```

Routines block from 08:00, or from their own hour. So do the top priorities of the Admin project, from 09:00. A task labelled `info` never blocks, a `flexible` one only on Sunday, and a `work` one only during working hours.

A rule that does not read is refused, with the word at fault. If one is written to the settings file by another way, nothing is stopped until it is fixed, and the mod says so.

## When a prompt is stopped

Every prompt you type is stopped, in every session, including the first one given on the command line. The question also shows on a phone that follows the session through Remote Control.

- **Done** checks the task off.
- **Tomorrow** moves it, its hour and recurrence kept. Under "Type something else", write another day: `+3`, `28/12` (day, month) or `2026-12-28`.
- **Pause 1 hour** lets the prompts of every session through. Write another length the same way: `30m`, `2h`.
- **Free this conversation** never stops this conversation again.
- Esc sends nothing: the prompt stays in the box. On a phone, its text comes back in the answer.

With several blocking tasks, you are asked about each in turn. Prompts that you did not type (a notification, a schedule, another session, `claude -p`) are never stopped.

## Command

| | |
| --- | --- |
| `/coach` | Reads the tasks again and prints where each one stands, by which line, and the rules in words |
| `/coach pause [30m \| 2h]` | Pauses every session, for an hour by default and a day at most |
| `/coach free` | Frees this conversation |
| `/coach resume` | Ends the pause and this conversation's freedom |

## Adding a task

The `coach:add-task` skill adds a task through Claude: ask in your own words. It files the task in your existing projects and labels, and says before creating it whether it will block, and by which line. It needs the Todoist connector in Claude Code.

## Adding a task source

A source hands over facts and carries out two acts. It knows nothing of the rules. It is one file exporting the four functions of `TaskSource`, in [`plugin/hooks/source.ts`](plugin/hooks/source.ts): `isAvailable`, `dueTasks`, `complete` and `postpone`. The last line of that file says which source the mod reads.

## For other mods

`$.coach.refresh()` reads the tasks again at once and says whether the source answered. Call it after changing a task outside the coach. The tasks read are shared, so one call serves every session of the machine.

### State it publishes

In `$.state`, under the `coach` plugin. Types are in [`plugin/types/index.d.ts`](plugin/types/index.d.ts).

| Key | Content |
| --- | --- |
| `gate` | `blocking` (each task, since when, by which line), `readAt`, `pausedUntil`, `isFree` |

Every open session keeps it up to date, idle ones included: a pause, a task done or a new reading in one session shows in the others within 3 seconds. `isFree` is about the session's own conversation. `blocking` is as of `readAt`, since following the other sessions never reads the task source.

## Known limits

- The tasks are read at most every 5 minutes, and again right before a prompt is stopped. So a task done elsewhere never stops a prompt, but a new one may take 5 minutes to do so. `/coach` and `$.coach.refresh()` read them at once.
- When Todoist does not answer or the mod fails, the prompt goes through.
- The reply of `/coach` does not show on a phone. The question does.

## Develop

```sh
claude plugin validate plugin
claude plugin test plugin
claude --plugin-dir plugin
```
