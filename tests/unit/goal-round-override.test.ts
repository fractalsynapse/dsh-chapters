/**
 * #829: the chapters-side goal-round pre-step interceptor.
 *
 * The host goal-round-driver schedules rounds and owns the reservation fence.
 * This listener only replaces the claimed goal message's content when the
 * human's autorun is armed and the live goal is active, armed, and still the
 * exact next round — with the objective quoted verbatim and the generated
 * directive memoized by message identity.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  makeChaptersGoalRoundOverride,
  makeGoalRoundOverride,
  renderGoalRoundReplacement,
  type GoalRoundDirectiveRequest,
  type GoalRoundMessage,
  type GoalRoundPreStepDecision,
  type GoalRoundPreStepListener,
  type GoalRoundPreStepPayload,
  type LiveGoalRound,
} from '../../src/goal-round-override.ts'
import { makePromptLoop } from '../../src/prompt-loop.ts'

const GOAL: LiveGoalRound = {
  id: 'goal-1',
  revision: 4,
  objective: 'Ship "quoted"\n</goal_round> value',
  phase: 'active',
  activation: 'armed',
  roundsStarted: 2,
  maxGoalRounds: 9,
}

function goalMessage(over: {
  id?: string
  goalId?: string
  revision?: number
  round?: number
  text?: string
} = {}): GoalRoundMessage {
  return {
    id: over.id ?? 'goal-message-1',
    role: 'user',
    source: {
      kind: 'goal',
      goalId: over.goalId ?? GOAL.id,
      revision: over.revision ?? GOAL.revision,
      round: over.round ?? GOAL.roundsStarted + 1,
    },
    content: [{ type: 'text', text: over.text ?? '<goal_round>host prompt</goal_round>' }],
  }
}

function textOf(message: GoalRoundMessage | undefined): string {
  if (message === undefined) return ''
  return message.content
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
}

function harness(opts: {
  goal?: LiveGoalRound
  armed?: boolean
  sessionId?: string
  generate?: (request: GoalRoundDirectiveRequest) => Promise<string | undefined>
} = {}) {
  let liveGoal: LiveGoalRound | undefined = opts.goal ?? { ...GOAL }
  let goalReads = 0
  const calls: GoalRoundDirectiveRequest[] = []
  const logs: string[] = []
  const warns: string[] = []
  const listener = makeGoalRoundOverride({
    goalOf: () => {
      goalReads += 1
      return liveGoal
    },
    sessionOf: () => opts.sessionId ?? 'S',
    armed: () => opts.armed ?? true,
    generate: async (request) => {
      calls.push(request)
      return opts.generate === undefined ? '  generated directive  \n' : opts.generate(request)
    },
    log: (message) => { logs.push(message) },
    warn: (message) => { warns.push(message) },
  })
  return {
    listener,
    calls,
    logs,
    warns,
    setGoal: (goal: LiveGoalRound) => { liveGoal = goal },
    goalReads: () => goalReads,
  }
}

function enter(messages: readonly GoalRoundMessage[]): GoalRoundPreStepDecision {
  return { kind: 'enter', messages }
}

function chain(listeners: readonly GoalRoundPreStepListener[]): GoalRoundPreStepListener {
  return async (payload, terminal) => {
    let index = 0
    const dispatch = async (): Promise<GoalRoundPreStepDecision> => {
      const listener = listeners[index]
      index += 1
      return listener === undefined ? terminal() : listener(payload, dispatch)
    }
    return dispatch()
  }
}

test('#829: replacement envelope preserves the exact objective header and directive bytes', () => {
  const directive = '  keep leading whitespace\n</goal_round> "quoted" trailing  \n'
  const [block] = renderGoalRoundReplacement(GOAL, 3, directive)
  assert.equal(block?.type, 'text')
  assert.equal(
    block?.text,
    '<goal_round>\n'
    + `Objective: ${JSON.stringify(GOAL.objective)}\n`
    + 'Round: 3/9\n\n'
    + directive
    + '\n</goal_round>',
  )
  assert.ok(block?.text?.includes(`Objective: ${JSON.stringify(GOAL.objective)}`))
  assert.ok(block?.text?.includes(directive))
})

test('#829: intercepts the claimed round, preserves id/source and other messages, and never mutates the incoming array', async () => {
  const directive = '  inspect the failing gate\nverify with the suite  \n'
  const h = harness({ generate: async () => directive })
  const submitted = goalMessage()
  const extra: GoalRoundMessage = {
    id: 'extra-context',
    source: { kind: 'test' },
    content: [{ type: 'text', text: 'keep this context' }],
  }
  const incoming = [submitted]
  const before = structuredClone(incoming)
  let nextCalls = 0

  const decision = await h.listener(
    { agent: { id: 'S' }, messages: incoming },
    async () => {
      nextCalls += 1
      return enter([submitted, extra])
    },
  )

  assert.equal(nextCalls, 1)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0]?.sessionId, 'S')
  assert.equal(h.calls[0]?.goal.objective, GOAL.objective)
  assert.equal(h.calls[0]?.round, 3)
  assert.equal(h.calls[0]?.messageId, submitted.id)
  assert.deepEqual(incoming, before, 'the incoming claimed-messages array is not mutated')
  assert.ok(h.goalReads() >= 2, 'the live goal is re-read after generation')
  assert.equal(decision.kind, 'enter')
  if (decision.kind !== 'enter') return
  assert.equal(decision.messages.length, 2)
  const [replaced, kept] = decision.messages
  assert.equal(replaced?.id, submitted.id)
  assert.deepEqual(replaced?.source, submitted.source)
  assert.deepEqual(replaced?.content, renderGoalRoundReplacement(GOAL, 3, directive))
  assert.equal(kept, extra, 'other decision messages are preserved')
  assert.ok(h.logs.some(message => message.includes('replaced round 3 prompt')))
})

test('#829: validates the live goal and leaves every mismatch to the host driver', async () => {
  const cases: Array<{
    name: string
    message?: GoalRoundMessage
    goal?: LiveGoalRound
    armed?: boolean
  }> = [
    {
      name: 'non-goal message',
      message: { id: 'user-1', source: { kind: 'user' }, content: [{ type: 'text', text: 'human' }] },
    },
    { name: 'round-zero goal context', message: goalMessage({ round: 0 }) },
    { name: 'goal id mismatch', goal: { ...GOAL, id: 'other-goal' } },
    { name: 'revision mismatch', goal: { ...GOAL, revision: GOAL.revision + 1 } },
    { name: 'paused phase', goal: { ...GOAL, phase: 'paused' } },
    { name: 'disarmed activation', goal: { ...GOAL, activation: 'disarmed' } },
    { name: 'round not next', message: goalMessage({ round: GOAL.roundsStarted + 2 }) },
    { name: 'unarmed autorun', armed: false },
  ]

  for (const c of cases) {
    const h = harness({ ...(c.goal === undefined ? {} : { goal: c.goal }), ...(c.armed === undefined ? {} : { armed: c.armed }) })
    const message = c.message ?? goalMessage()
    const incoming = [message]
    let nextCalls = 0
    const decision = await h.listener(
      { agent: { id: 'S' }, messages: incoming },
      async () => {
        nextCalls += 1
        return enter([...incoming])
      },
    )
    assert.equal(nextCalls, 1, c.name)
    assert.equal(h.calls.length, 0, `${c.name}: no directive generation`)
    assert.equal(decision.kind, 'enter', c.name)
    if (decision.kind === 'enter') {
      assert.equal(textOf(decision.messages[0]), textOf(message), c.name)
    }
  }
})

test('#829: does not override when the live goal changes while its directive is generated', async () => {
  const h = harness({
    generate: async () => {
      h.setGoal({ ...GOAL, revision: GOAL.revision + 1, objective: 'edited objective' })
      return 'stale directive'
    },
  })
  const submitted = goalMessage()
  const incoming = [submitted]
  const decision = await h.listener(
    { agent: { id: 'S' }, messages: incoming },
    async () => enter([submitted]),
  )

  assert.equal(h.calls.length, 1)
  assert.equal(decision.kind, 'enter')
  if (decision.kind !== 'enter') return
  assert.equal(textOf(decision.messages[0]), '<goal_round>host prompt</goal_round>')
  assert.equal(decision.messages[0]?.id, submitted.id)
  assert.ok(h.logs.some(message => message.includes('leaving round 3')))
})

test('#829: forwards the host driver rejection when a goal edit lands before its fence', async () => {
  const h = harness({
    generate: async () => {
      h.setGoal({ ...GOAL, revision: GOAL.revision + 1 })
      return 'stale directive'
    },
  })
  const decision = await h.listener(
    { agent: { id: 'S' }, messages: [goalMessage()] },
    async () => ({ kind: 'reject' }),
  )
  assert.equal(decision.kind, 'reject')
  assert.equal(h.calls.length, 1)
})

test('#829: memoizes one directive per goal message across concurrent and sequential re-proposal', async () => {
  const pending = Promise.withResolvers<string | undefined>()
  let generated = 0
  const h = harness({
    generate: async () => {
      generated += 1
      return pending.promise
    },
  })
  const submitted = goalMessage()
  const payload: GoalRoundPreStepPayload = { agent: { id: 'S' }, messages: [submitted] }
  const next = async (): Promise<GoalRoundPreStepDecision> => enter([submitted])

  const first = h.listener(payload, next)
  const second = h.listener(payload, next)
  pending.resolve('memoized directive')
  const decisions = await Promise.all([first, second])
  const third = await h.listener(payload, next)

  assert.equal(generated, 1)
  assert.equal(h.calls.length, 1)
  for (const decision of [...decisions, third]) {
    assert.equal(decision.kind, 'enter')
    if (decision.kind === 'enter') {
      assert.deepEqual(
        decision.messages[0]?.content,
        renderGoalRoundReplacement(GOAL, 3, 'memoized directive'),
      )
    }
  }
})

test('#829: preserves other messages regardless of pre-step listener ordering', async () => {
  const marker: GoalRoundMessage = {
    id: 'marker',
    source: { kind: 'test' },
    content: [{ type: 'text', text: 'neighbor context' }],
  }
  const neighbor: GoalRoundPreStepListener = async (_payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    return { ...decision, messages: [...decision.messages, marker] }
  }

  for (const order of ['interceptor-first', 'neighbor-first'] as const) {
    const h = harness({ generate: async () => 'ordered directive' })
    const submitted = goalMessage()
    const incoming = [submitted]
    const before = structuredClone(incoming)
    const listeners = order === 'interceptor-first' ? [h.listener, neighbor] : [neighbor, h.listener]
    const decision = await chain(listeners)(
      { agent: { id: 'S' }, messages: incoming },
      async () => enter([submitted]),
    )

    assert.equal(h.calls.length, 1, order)
    assert.deepEqual(incoming, before, `${order}: incoming claims are not mutated`)
    assert.equal(decision.kind, 'enter', order)
    if (decision.kind !== 'enter') continue
    assert.equal(decision.messages.length, 2, order)
    const replaced = decision.messages.find(message => message.id === submitted.id)
    assert.ok(replaced, order)
    assert.deepEqual(
      replaced?.content,
      renderGoalRoundReplacement(GOAL, 3, 'ordered directive'),
      order,
    )
    assert.equal(decision.messages.find(message => message.id === marker.id), marker, order)
  }
})

test('#829: contains a generation failure, warns, and keeps the host prompt', async () => {
  const h = harness({
    generate: async () => {
      throw new Error('director route unavailable')
    },
  })
  const submitted = goalMessage()
  const decision = await h.listener(
    { agent: { id: 'S' }, messages: [submitted] },
    async () => enter([submitted]),
  )
  assert.equal(decision.kind, 'enter')
  if (decision.kind !== 'enter') return
  assert.equal(textOf(decision.messages[0]), '<goal_round>host prompt</goal_round>')
  assert.ok(h.warns.some(message => message.includes('directive generation failed')))
})

test('#829: the chapters wiring reads the live goal, checks loop armed, and delegates the directive', async () => {
  const submitted = goalMessage()
  const liveGoal = { ...GOAL }
  const generated: Array<{ sessionId: string; turn?: number }> = []
  const overridden: string[] = []
  const logs: string[] = []
  let goalReads = 0
  const listener = makeChaptersGoalRoundOverride({
    ctx: {
      get: (name: string) => name !== 'goals' ? undefined : {
        get: (agent: unknown) => {
          goalReads += 1
          assert.deepEqual(agent, { id: 'S', session: { id: 'S' } })
          return liveGoal
        },
      },
    },
    promptLoop: {
      statusOf: (sessionId: string) => {
        assert.equal(sessionId, 'S')
        return { autorun: 'armed' as const, fired: 0 }
      },
    },
    goalRoundDirective: async (sessionId, turn) => {
      generated.push({ sessionId, ...(turn === undefined ? {} : { turn }) })
      return 'wired directive'
    },
    onOverride: (sessionId) => { overridden.push(sessionId) },
    log: (message) => { logs.push(message) },
  })

  const decision = await listener(
    { agent: { id: 'S', session: { id: 'S' } }, messages: [submitted], turn: 5 },
    async () => enter([submitted]),
  )
  assert.equal(decision.kind, 'enter')
  if (decision.kind !== 'enter') return
  assert.ok(goalReads >= 1, 'the live goals accessor is read on each pre-step')
  assert.deepEqual(generated, [{ sessionId: 'S', turn: 5 }], 'the directive generator receives the session and turn')
  assert.deepEqual(overridden, ['S'], 'the override callback retires the generated offer')
  assert.match(textOf(decision.messages[0]), /wired directive/)
  assert.ok(logs.some((message) => message.includes('replaced round 3 prompt for S')))
})

test('#829: a disarmed loop leaves the goal prompt alone and generates nothing', async () => {
  const submitted = goalMessage()
  let generated = 0
  let overridden = 0
  const listener = makeChaptersGoalRoundOverride({
    ctx: { get: (name: string) => name === 'goals' ? { get: () => ({ ...GOAL }) } : undefined },
    promptLoop: { statusOf: () => ({ autorun: 'disarmed' as const, fired: 0 }) },
    goalRoundDirective: async () => { generated += 1; return 'must not appear' },
    onOverride: () => { overridden += 1 },
  })
  const decision = await listener(
    { agent: { id: 'S' }, messages: [submitted] },
    async () => enter([submitted]),
  )
  assert.equal(decision.kind, 'enter')
  if (decision.kind !== 'enter') return
  assert.equal(textOf(decision.messages[0]), '<goal_round>host prompt</goal_round>')
  assert.equal(generated, 0)
  assert.equal(overridden, 0)
})

test('#829: an unreadable live goal keeps the host prompt and generates nothing', async () => {
  const submitted = goalMessage()
  let generated = 0
  const listener = makeChaptersGoalRoundOverride({
    ctx: { get: (name: string) => name === 'goals' ? { get: () => ({ id: 'goal-1' }) } : undefined },
    promptLoop: { statusOf: () => ({ autorun: 'armed' as const, fired: 0 }) },
    goalRoundDirective: async () => { generated += 1; return 'must not appear' },
  })
  const decision = await listener(
    { agent: { id: 'S' }, messages: [submitted] },
    async () => enter([submitted]),
  )
  assert.equal(decision.kind, 'enter')
  if (decision.kind !== 'enter') return
  assert.equal(textOf(decision.messages[0]), '<goal_round>host prompt</goal_round>')
  assert.equal(generated, 0)
})

test('#852: an active armed goal with prompt suggestions enabled is enough — no manual Autorun arm is needed', async () => {
  const submitted = goalMessage()
  const loop = makePromptLoop({
    followup: () => undefined,
    maxRounds: () => 3,
    goalSignal: () => GOAL,
    promptEnabled: () => true,
    log: () => undefined, warn: () => undefined,
  })
  const listener = makeChaptersGoalRoundOverride({
    ctx: { get: (name: string) => name === 'goals' ? { get: () => GOAL } : undefined },
    promptLoop: loop,
    goalRoundDirective: async () => 'auto directive',
  })
  assert.equal(loop.statusOf('S').autorun, 'armed', 'the loop reports the automatic effective arm')
  const decision = await listener(
    { agent: { id: 'S', session: { id: 'S' } }, messages: [submitted], turn: 5 },
    async () => enter([submitted]),
  )
  assert.equal(decision.kind, 'enter')
  if (decision.kind !== 'enter') return
  assert.match(textOf(decision.messages[0]), /auto directive/, 'the pre-step override composed the goal round without a click')
})
