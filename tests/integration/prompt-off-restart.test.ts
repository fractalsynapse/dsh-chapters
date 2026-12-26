/**
 * #852 — a restarted plugin boot keeps a session's durable promptOff fact.
 *
 * The maintainer asked for the restart boundary explicitly (J5): the session is
 * switched off, the server comes back over the same durable rows, and the
 * suggestion plane must still be off — not just after the hydration read but
 * when a goal round turns over. `apply()` cannot be called without a full
 * Cordis host, so this exercises the same real modules the boot runs: the
 * exported boot hydration helper over a fresh `makeDomainStore` built from the
 * serialized durable rows, the real prompt loop's effective-arm predicate, and
 * the real prompt runner's goal-round `turn/start` gate. The fake domain is the
 * integration fixture boundary used by #304's boot-reclaim test.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeDomainStore } from '../../src/store.ts'
import { hydratePromptOffSessions, noSuggestion } from '../../src/prompt-state.ts'
import { makePromptLoop } from '../../src/prompt-loop.ts'
import { makePromptRoundRunner } from '../../src/prompt-runner.ts'

/** Minimal durable table fixture: real JSON values, shared by successive acquisitions. */
function fakeDomain(initial: Record<string, unknown>) {
  const rows = structuredClone(initial)
  return {
    table() {
      return {
        get: (k: string) => (rows[k] === undefined ? undefined : structuredClone(rows[k])),
        put: async (k: string, v: unknown) => { rows[k] = structuredClone(v) },
        delete: async (k: string) => { delete rows[k] },
        entries: () => Object.entries(structuredClone(rows)) as IterableIterator<[string, unknown]>,
      }
    },
    dump: () => rows,
  }
}

const until = async (pred: () => boolean, ms = 2000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!pred() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(pred(), 'the async prompt door settled too late (or never)')
}

test('#852: a restarted boot hydrates promptOff and keeps a goal round from generating suggestions', async () => {
  const OFF = 'S-off'
  const ON = 'S-on'

  // ---- boot 1: write the durable session-off fact and leave a control session on.
  const firstRows: Record<string, unknown> = {}
  const domain1 = fakeDomain(firstRows)
  const store1 = makeDomainStore(domain1 as never)
  await store1.mutate(OFF, (row) => ({ ...row, promptOff: true, promptSuggestion: noSuggestion }))
  await store1.mutate(ON, (row) => ({ ...row, promptSuggestion: noSuggestion }))
  const persisted = JSON.parse(JSON.stringify(domain1.dump())) as Record<string, unknown>
  // drop boot 1: nothing process-local survives except the serialized rows above.
  assert.equal((persisted[OFF] as { promptOff?: boolean }).promptOff, true, 'the row on disk carries the fact')

  // ---- boot 2: a fresh domain/store/hydration and fresh prompt loop/runner over the same bytes.
  const domain2 = fakeDomain(persisted)
  const store2 = makeDomainStore(domain2 as never)
  const hydrated = hydratePromptOffSessions(store2)
  assert.equal(hydrated.has(OFF), true, 'the boot hydration reads the durable Off fact')
  assert.equal(hydrated.has(ON), false, 'a session without the fact stays enabled in the hydrated set')
  const parsed = await store2.get(OFF)
  assert.equal(parsed?.promptOff, true, 'the durable schema keeps promptOff through the restart parse')
  assert.equal(parsed?.promptSuggestion.status, 'off', 'the visible resting state is off')

  const modelSpec = 'provider/model'
  const goal = { phase: 'active' as const, activation: 'armed' as const, revision: 3 }
  let modelCalls = 0
  const loop = makePromptLoop({
    followup: () => undefined,
    maxRounds: () => 3,
    goalSignal: () => goal,
    promptEnabled: (id) => modelSpec !== '' && !hydrated.has(id),
    log: () => undefined,
    warn: () => undefined,
  })
  assert.equal(loop.statusOf(OFF).autorun, 'disarmed', 'the restarted Off session is not auto-armed beside an active goal')
  assert.equal(loop.statusOf(ON).autorun, 'armed', 'control: the same active goal auto-arms an enabled session after hydration')

  const logs: string[] = []
  const runner = makePromptRoundRunner({
    enabled: () => true,
    sessionEnabled: async (id) => (await store2.get(id))?.promptOff !== true,
    eligible: () => true,
    store: store2,
    goalDriving: () => true,
    now: () => '2026-12-26T00:00:00.000Z',
    log: (message) => { logs.push(message) },
    warn: () => undefined,
    generate: async () => { modelCalls += 1; return { ok: true, text: 'must not appear' } },
  })

  // A goal round turns over on the restarted server: the runner must skip the start-generation
  // claim, spend no model call, leave no directive for the pre-step override, and leave the row off.
  runner({ id: OFF }, { type: 'turn/start', seq: 20, data: { turn: 2 } } as never)
  await until(() => logs.some((line) => line.includes('goal-round directive generation skipped')))
  assert.equal(await runner.goalRoundDirective(OFF, 2), undefined, 'no directive for the override on an Off session')
  assert.equal(modelCalls, 0, 'the restarted Off session pays no suggestion call at the goal-round start')
  const after = await store2.get(OFF)
  assert.equal(after?.promptOff, true, 'the fact survives the goal-round decision')
  assert.equal(after?.promptSuggestion.status, 'off', 'no analyzing/ready write landed on the Off row')
})
