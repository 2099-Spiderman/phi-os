/**
 * Day 5 acceptance: "The TODO rule creates a linked task from a note line
 * (use case 1, core only, no UI)", plus the Day 2 delivery rule
 * "at-least-once for automations": a crash or reload resumes, never skips.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Rule, RuleRunner } from '../src/events/rules.ts'
import { onePersonNamedIn, todoLines, todoRule } from '../src/events/todo-rule.ts'
import { Graph } from '../src/graph/graph.ts'
import type { StoragePort } from '../src/storage/port.ts'
import { failingOn, openMemoryGraph, openMemoryStorage } from './support/storage.ts'

const runners: RuleRunner[] = []
const graphs: Graph[] = []
afterEach(() => {
  for (const runner of runners.splice(0)) runner.stop()
  for (const graph of graphs.splice(0)) graph.close()
})

async function setup() {
  const graph = await openMemoryGraph()
  graphs.push(graph)
  const runner = new RuleRunner(graph, [todoRule])
  runners.push(runner)
  runner.start()
  return { graph, runner }
}

function tasksOf(graph: Graph) {
  return graph.listItems({ type: 'task' })
}

function person(graph: Graph, title: string, name = title, emails: string[] = []) {
  return graph.createItem({ type: 'person', title, props: { name, emails } })
}

describe('todoLines', () => {
  it('finds TODO lines in the usual ways people write them', () => {
    const text = [
      'Acme call, 15 Dec',
      'TODO: send pricing to Rahul',
      '- TODO - book the demo',
      '* [ ] TODO update the deck',
      'todo: ask Meera about budget',
      'Todo list for the week (not a task: no colon)',
      'Mastodon is not a todo',
      'TODO:',
      'TODO: send pricing to Rahul',
    ].join('\n')
    expect(todoLines(text)).toEqual([
      'send pricing to Rahul',
      'book the demo',
      'update the deck',
      'ask Meera about budget',
    ])
  })
})

describe('Day 5 check: the TODO rule creates a linked task from a note line', () => {
  it('runs use case 1 end to end: note line becomes a task, created from the note, assigned to Rahul', async () => {
    const { graph, runner } = await setup()
    const rahul = person(graph, 'Rahul Mehta', 'Rahul Mehta', ['rahul@acme.test'])
    person(graph, 'Meera Iyer')
    const event = graph.createItem({
      type: 'event',
      title: 'Acme pricing call',
      props: { start: '2026-12-15T10:00:00+05:30', end: '2026-12-15T10:30:00+05:30' },
    })
    const note = graph.createItem({ type: 'note', title: 'Acme call notes' })
    graph.addLink(note.id, 'notes_for', event.id)
    graph.updateItem(note.id, { props: { text: 'Went well.\nTODO: send pricing to Rahul' } })
    runner.runNow()

    const [task, ...more] = tasksOf(graph)
    expect(more).toEqual([])
    expect(task?.title).toBe('Send pricing to Rahul')
    expect(task?.origin).toBe('rule:todo')
    const links = graph.linksOf(task?.id ?? '').map((l) => [l.label, l.other.title])
    expect(links).toEqual([
      ['created from', 'Acme call notes'],
      ['assigned to', 'Rahul Mehta'],
    ])
    // Seen from Rahul and from the note, the same links read the other way.
    expect(graph.linksOf(rahul.id).map((l) => l.label)).toEqual(['assigned'])
    expect(graph.linksOf(note.id).map((l) => l.label)).toContain('created')
    // The rule's writes are one batch, logged with the rule as actor, so they can be undone.
    const ops = graph.operations().filter((op) => op.actor === 'rule:todo')
    expect(ops.map((op) => op.kind)).toEqual(['item.create', 'link.add', 'link.add'])
    expect(new Set(ops.map((op) => op.batchId)).size).toBe(1)
    graph.undo(ops[0]?.batchId ?? '')
    expect(tasksOf(graph)).toEqual([])
  })

  it('runs on its own after a commit, without anyone calling it', async () => {
    const { graph } = await setup()
    person(graph, 'Rahul')
    graph.createItem({ type: 'note', title: 'N', props: { text: 'TODO: call Rahul' } })
    await vi.waitFor(() => expect(tasksOf(graph)).toHaveLength(1))
  })

  it('makes each line into a task once, however often the note is edited', async () => {
    const { graph, runner } = await setup()
    const note = graph.createItem({ type: 'note', title: 'N', props: { text: 'TODO: first' } })
    runner.runNow()
    graph.updateItem(note.id, { props: { text: 'TODO: first\nTODO: second' } })
    runner.runNow()
    graph.updateItem(note.id, { props: { text: 'TODO: first\nTODO:  second\nmore words' } })
    runner.runNow()
    expect(
      tasksOf(graph)
        .map((t) => t.title)
        .sort(),
    ).toEqual(['First', 'Second'])
  })

  it('does not bring back a task the person deleted', async () => {
    const { graph, runner } = await setup()
    const note = graph.createItem({ type: 'note', title: 'N', props: { text: 'TODO: first' } })
    runner.runNow()
    graph.deleteItem(tasksOf(graph)[0]?.id ?? '')
    graph.updateItem(note.id, { props: { text: 'TODO: first\nok' } })
    runner.runNow()
    expect(tasksOf(graph)).toEqual([])
  })

  it('ignores note changes that do not touch the text, and other item types', async () => {
    const { graph, runner } = await setup()
    const note = graph.createItem({ type: 'note', title: 'TODO: not in the text' })
    graph.updateItem(note.id, { title: 'TODO: still the title' })
    graph.createItem({ type: 'task', title: 'TODO: a task title' })
    runner.runNow()
    expect(tasksOf(graph).map((t) => t.title)).toEqual(['TODO: a task title'])
  })

  it('never guesses a person: no match or two matches means no assignee', async () => {
    const { graph, runner } = await setup()
    person(graph, 'Rahul Mehta')
    person(graph, 'Rahul Shah')
    person(graph, 'Tobias')
    graph.createItem({
      type: 'note',
      title: 'N',
      props: { text: 'TODO: send pricing to Rahul\nTODO: go to the bank' },
    })
    runner.runNow()
    for (const task of tasksOf(graph)) {
      expect(graph.linksOf(task.id, 'assigned_to')).toEqual([])
    }
    expect(tasksOf(graph)).toHaveLength(2)
  })

  it('matches people by a whole word of their name or the name part of their email', async () => {
    const graph = await openMemoryGraph()
    graphs.push(graph)
    const meera = person(graph, 'M. Iyer', 'M. Iyer', ['meera.iyer@acme.test'])
    person(graph, 'Rahul')
    expect(onePersonNamedIn(graph, 'ask meera about budget')?.id).toBe(meera.id)
    expect(onePersonNamedIn(graph, 'ask Rah about budget')).toBeUndefined()
    expect(onePersonNamedIn(graph, 'ask Iyer and Rahul')).toBeUndefined()
  })

  it('does not rewrite history: a rule added to an existing graph starts at the end', async () => {
    const graph = await openMemoryGraph()
    graphs.push(graph)
    graph.createItem({ type: 'note', title: 'Old', props: { text: 'TODO: old line' } })
    const runner = new RuleRunner(graph, [todoRule])
    runners.push(runner)
    runner.start()
    graph.createItem({ type: 'note', title: 'New', props: { text: 'TODO: new line' } })
    runner.runNow()
    expect(tasksOf(graph).map((t) => t.title)).toEqual(['New line'])
  })
})

describe('Day 2 rule: at-least-once for automations (resume, never skip, never repeat)', () => {
  it('catches up after a crash between the commit and the rule running', async () => {
    const storage = await openMemoryStorage()
    const keep: StoragePort = { ...storage, close: () => {} } // the "disk" outlives each session

    // Session 1: the note is saved, then the tab dies before the rule runs.
    const first = Graph.open(keep)
    const runner1 = new RuleRunner(first, [todoRule])
    runner1.start()
    first.createItem({ type: 'note', title: 'N', props: { text: 'TODO: survive the crash' } })
    runner1.stop() // the crash: the scheduled run never happens
    expect(tasksOf(first)).toEqual([])

    // Session 2: the rule resumes from its saved place and does the work.
    const second = Graph.open(keep)
    const runner2 = new RuleRunner(second, [todoRule])
    runner2.start()
    expect(tasksOf(second).map((t) => t.title)).toEqual(['Survive the crash'])
    runner2.stop()

    // Session 3: nothing left to do, and nothing is done twice.
    const third = Graph.open(keep)
    const runner3 = new RuleRunner(third, [todoRule])
    runner3.start()
    expect(tasksOf(third)).toHaveLength(1)
    expect(runner3.cursorOf(todoRule)).toBe(third.lastSeq())
    runner3.stop()
    storage.close()
  })

  it('writes the rule result and its cursor in one transaction: a crash in between leaves neither', async () => {
    const storage = await openMemoryStorage()
    const keep: StoragePort = { ...storage, close: () => {} }
    const setupGraph = Graph.open(keep)
    const setupRunner = new RuleRunner(setupGraph, [todoRule])
    setupRunner.start() // records the rule's starting cursor
    setupRunner.stop()
    setupGraph.createItem({ type: 'note', title: 'N', props: { text: 'TODO: exactly once' } })
    const cursorBefore = setupRunner.cursorOf(todoRule)

    // Crash on the cursor write, after the task and links were written.
    let armed = true
    const crashing = failingOn(keep, (sql) => armed && sql.includes('ON CONFLICT (key)'))
    const crashed = Graph.open({ ...crashing, close: () => {} })
    const errors: unknown[] = []
    const runner = new RuleRunner(crashed, [todoRule], { onError: (e) => errors.push(e) })
    expect(() => runner.start()).toThrow('Simulated crash')
    expect(tasksOf(crashed)).toEqual([])
    expect(runner.cursorOf(todoRule)).toBe(cursorBefore)
    expect(errors).toEqual([]) // a crash is not a rule error: nothing was skipped
    runner.stop()
    armed = false

    // After restart, the rule does the work exactly once.
    const after = Graph.open(keep)
    const again = new RuleRunner(after, [todoRule])
    again.start()
    again.stop()
    expect(tasksOf(after).map((t) => t.title)).toEqual(['Exactly once'])
    storage.close()
  })

  it('skips an event a rule cannot handle, rolls back its partial writes, and reports it', async () => {
    const graph = await openMemoryGraph()
    graphs.push(graph)
    const broken: Rule = {
      id: 'broken',
      name: 'Broken',
      grants: { read: ['note', 'task'], write: ['task'] },
      filter: { itemTypes: ['note'] },
      handle(event, g) {
        g.createItem({ type: 'task', title: 'Half done' })
        if (g.getItem(event.id)?.title === 'Bad') throw new Error('rule bug')
      },
    }
    const errors: unknown[] = []
    const runner = new RuleRunner(graph, [broken], { onError: (e) => errors.push(e) })
    runners.push(runner)
    runner.start()
    graph.createItem({ type: 'note', title: 'Bad' })
    graph.createItem({ type: 'note', title: 'Good' })
    runner.runNow()
    expect(errors).toHaveLength(1)
    expect(tasksOf(graph)).toHaveLength(1) // only Good's task; Bad's half-write rolled back
    expect(runner.cursorOf(broken)).toBe(graph.lastSeq())
  })

  it('never reacts to its own writes, and waits for an open batch to commit', async () => {
    const graph = await openMemoryGraph()
    graphs.push(graph)
    const handled: string[] = []
    const echo: Rule = {
      id: 'echo',
      name: 'Echo',
      grants: { read: ['note', 'task'], write: ['note'] },
      filter: {},
      handle(event, g) {
        handled.push(event.topic)
        g.createItem({ type: 'note', title: 'Echo' })
      },
    }
    const runner = new RuleRunner(graph, [echo])
    runners.push(runner)
    runner.start()
    graph.batch('user', () => {
      graph.createItem({ type: 'task', title: 'T' })
      runner.runNow() // inside an open batch: must not run yet
      expect(handled).toEqual([])
    })
    runner.runNow()
    runner.runNow()
    expect(handled).toEqual(['item.created'])
    expect(graph.listItems({ type: 'note' })).toHaveLength(1)
  })

  it('handles more pending events than one page', async () => {
    const graph = await openMemoryGraph()
    graphs.push(graph)
    let count = 0
    const counter: Rule = {
      id: 'counter',
      name: 'Counter',
      grants: { read: ['task'] },
      filter: { itemTypes: ['task'] },
      handle: () => {
        count++
      },
    }
    const runner = new RuleRunner(graph, [counter])
    runners.push(runner)
    runner.start()
    runner.stop()
    for (let i = 0; i < 700; i++) graph.createItem({ type: 'note', title: `n${i}` })
    for (let i = 0; i < 600; i++) graph.createItem({ type: 'task', title: `t${i}` })
    runner.runNow()
    expect(count).toBe(600)
    expect(runner.cursorOf(counter)).toBe(graph.lastSeq())
  })
})
