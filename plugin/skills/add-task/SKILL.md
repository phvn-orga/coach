---
name: add-task
description: Adds a task to the person's task list (Todoist) knowing whether coach will block on it. Use when they ask to add, create or note down a task, a reminder or a routine.
---

# Adding a task

The coach mod stops the person's prompts while a blocking task is due. Which
tasks block is decided by their rules, so the same words added with another date,
hour or label can end up blocking every prompt, or never.

## Read first

1. The rules: `claude plugin configure coach@coach --json`, then `inputs.block`
   and `inputs.except`, or the `default` of each key in `schema` when unset. A
   task blocks when it is due, a line of `block` matches it and no line of
   `except` does. A line is `@label`, `#project`, `p1` to `p4`, `recurring`,
   `once`, `timed`, `untimed`, then optionally `from HH:MM`, `on <days> <hours>`
   or `outside <days> <hours>`. A comma starts another line.
2. The current date and time, with `date`, before turning "tomorrow" or "friday"
   into a date.
3. The projects, sections and labels that exist, through the tool that reaches
   the task list (for Todoist, its connector). File the task with those: create
   no project or label unless asked.

## Add

- Take what the person said. Ask only for what is missing and changes the
  result: typically the date, or the hour when a rule depends on it.
- Never invent an hour or a priority. An hour can turn a reminder into a block.
- Word the title as an action.
- A task that repeats is a recurring date, not several tasks. Keep the hour in
  the recurrence.
- Show the task as it will be created (title, project, labels, date, priority),
  with whether and when it will block, and by which line. Create it once they
  agree. When their request already said all of it, create it directly and say
  the same.

## After

The coach reads the tasks at most every 5 minutes. When the new task blocks and
must count at once, tell them to run `/coach`.
