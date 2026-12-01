/**
 * The tooltip seat-present path, pinned in the browser plane the dock actually runs:
 * when the host's primitives module resolves with a Tooltip, withTooltip WRAPS with the
 * goal-bar recipe (portal, bottom, 500ms) and nativeTitle goes SILENT — no double tooltip.
 * The seat-absent halves are pinned in tooltip-props.test.ts (and are what every rig run
 * takes today); this file covers the other side, which the #210 hover-overlap fix depends
 * on. Node runs each test file as its own process, so the module's memoized `resolved`
 * starts fresh here and the globalThis.require injection cannot leak into another row —
 * the memoization itself is part of the contract asserted below.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

// Install a seat BEFORE the module first probes (resolveTooltip memoizes on first call).
const Stub = class { }
;(globalThis as Record<string, unknown>).require = (id: string): unknown =>
  id === '@deepseek-ai/dsh-client-ui-primitives' ? { Tooltip: Stub } : (() => { throw new Error('unstubbed ' + id) })()

const { resolveTooltip, withTooltip, nativeTitle, tooltipPropsFor } = await import('../../src/client/tooltip.ts')

test('#210 seat present: resolve finds the host Tooltip and memoizes it', () => {
  assert.equal(resolveTooltip(), Stub, 'the seat resolves through the module-level require')
  ;(globalThis as Record<string, unknown>).require = () => { throw new Error('second probe must not happen') }
  assert.equal(resolveTooltip(), Stub, 'the probe memoizes — one resolution, #59 rule (no per-component retry storm)')
})

test('#210 seat present: withTooltip wraps with the goal-bar recipe; nativeTitle goes silent', () => {
  const child = { type: 'span', props: { children: 'x' }, key: null } as never
  const wrapped = withTooltip('Hover text', child) as { type: unknown; props: Record<string, unknown> }
  assert.equal(wrapped.type, Stub, 'the child is wrapped in the host Tooltip, not returned bare')
  assert.equal(wrapped.props.portal, true, 'portal: the popup escapes the dock stacking context (the #210 report)')
  assert.equal(wrapped.props.side, 'bottom')
  assert.equal(wrapped.props.delayMs, 500)
  assert.equal(wrapped.props.children, child)
  assert.deepEqual(nativeTitle('Hover text'), {}, 'seat present ⇒ NO native title — one tooltip, not two')
  assert.deepEqual(tooltipPropsFor('L'), { label: 'L', side: 'bottom', portal: true, delayMs: 500 }, 'the recipe is the single point')
})
