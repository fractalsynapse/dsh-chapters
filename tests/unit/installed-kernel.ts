/**
 * #745: the INSTALLED kernel session class, resolved across BOTH published generations.
 *
 * 0.2.3-alpha.4 (published 2026-12-05T14:21Z — 27 minutes after the last green nightly) rebuilt
 * `@deepseek-ai/dsh-session` into a types + pure-functions package ("This package provides no
 * service: the Session Store plugin provides `ctx.sessions`"; 74→61 files, 652,833→392,132
 * unpacked bytes). The concrete class moved to `@deepseek-ai/dsh-session-store`
 * (`Session.fromData(data, { mode })` over `ArraySessionData` from `@deepseek-ai/dsh-session-data`,
 * the seed validated by `checkSessionLog` which stayed in dsh-session). Neither new package was
 * ever published at 0.2.2-rc.5 (registry-verified), so the repo pin and the hermetic rig lock are
 * monolithic; matrix cells at ≥ 0.2.3-alpha.4 install the split generation transitively because
 * `swap()` always adds the `@deepseek-ai/dsh` meta pinned at the cell version (matrix-run.mts:230).
 *
 * The four guarded invariants were RE-DERIVED against installed 0.2.3-alpha.4 bytes on 2026-12-12
 * (issue #745, isolated probe tree): the plan/mode seed is admitted at seq 0 with the kernel's own
 * marker appended (log length 2, `surface.nodes` empty, `KNOWN_SESSION_EVENT_TYPES` /
 * `isSurfaceEligibleType` still exported from dsh-session); a non-contiguous seed is refused with
 * the SAME message ("seed event at index 0 has seq 1 (expected 0); seed must be contiguous from
 * 0"); `surface.nodes` are plain numbers; `deriveEventMessage(eventAt(seq))` maps. Vocabulary and
 * location moved; NO product fact inverted — the #661/F14 class. Per F14 the rows re-pin the new
 * names with this measurement rather than weakening any invariant.
 *
 * Resolution honesty: neither generation resolving yields null and the rows SKIP-IN-NAME (an
 * unmeasured gate must never look like a passed one — the host-seed-contract pattern). A
 * cross-tree version MIX (a split store resolved from a different root than dsh-session's
 * helpers — e.g. this dev machine's drifted `~/node_modules` fallback) fails the rows LOUDLY
 * rather than silently; that is discrimination, not a hazard to paper over.
 */

/** The structural view the guarded rows use — deliberately narrow (the #58 no-widening rule). */
export interface KernelSessionView {
  snapshotEvents(): ReadonlyArray<{ type?: string; seq?: number }>
  surface: { nodes: Iterable<unknown> }
  deriveEventMessage(event: unknown): unknown
  eventAt(seq: unknown): unknown
}

export interface InstalledKernel {
  generation: 'monolithic' | 'split'
  /** Construct a detached session over `seed`. THROWS when the kernel refuses it — the refusal
   *  is itself the contract under test (#338 control row); never swallowed here. */
  create(name: string, seed: readonly Record<string, unknown>[]): KernelSessionView
  /** Still exported from dsh-session in BOTH generations (measured 2026-12-12 on alpha.4). */
  knownEventTypes: { has(t: string): boolean } | null
  isSurfaceEligibleType: ((t: string) => boolean) | null
}

type SessionModule = {
  Session?: { create?: (id: unknown, seed: unknown, projections: unknown, inherited: number) => KernelSessionView }
  SessionId?: (name: string) => unknown
  buildSessionHeader?: (id: unknown) => unknown
  checkSessionLog?: (id: unknown, header: unknown, seed: readonly unknown[], inherited: number, mode: string) => unknown
  KNOWN_SESSION_EVENT_TYPES?: { has(t: string): boolean }
  isSurfaceEligibleType?: (t: string) => boolean
}

// A VARIABLE specifier keeps TypeScript from statically resolving the split-generation packages:
// under the repo's 0.2.2-rc.5 pin they do not exist, and a literal specifier would be a TS2307
// in every typecheck of this file. Runtime resolution is unchanged (walks up from tests/unit).
const importOptional = async (name: string): Promise<unknown> => {
  try { return await import(name) } catch { return null }
}

export async function loadInstalledKernel(): Promise<InstalledKernel | null> {
  const types = (await importOptional('@deepseek-ai/dsh-session')) as SessionModule | null
  if (types === null || typeof types.SessionId !== 'function') return null
  const shared = {
    knownEventTypes: types.KNOWN_SESSION_EVENT_TYPES ?? null,
    isSurfaceEligibleType: typeof types.isSurfaceEligibleType === 'function' ? types.isSurfaceEligibleType : null,
  }
  // Generation 1 (≤ 0.2.3-alpha.3, incl. the 0.2.2-rc.5 pin): the class lives in dsh-session.
  const mono = types.Session
  const SessionId = types.SessionId
  if (mono !== undefined && typeof mono.create === 'function') {
    const create = mono.create
    return { generation: 'monolithic', ...shared, create: (name, seed) => create(SessionId(name), seed, undefined, 0) }
  }
  // Generation 2 (≥ 0.2.3-alpha.4): class in the store package, data handle in the data package,
  // validation helpers still in dsh-session. All four legs must resolve or the gate is unmeasured.
  const store = (await importOptional('@deepseek-ai/dsh-session-store')) as
    { Session?: { fromData?: (data: unknown, options: unknown) => KernelSessionView } } | null
  const data = (await importOptional('@deepseek-ai/dsh-session-data')) as
    { ArraySessionData?: new (log: unknown) => unknown } | null
  if (typeof store?.Session?.fromData !== 'function') return null
  if (typeof data?.ArraySessionData !== 'function') return null
  if (typeof types.buildSessionHeader !== 'function' || typeof types.checkSessionLog !== 'function') return null
  const fromData = store.Session.fromData
  const ArraySessionData = data.ArraySessionData
  const buildSessionHeader = types.buildSessionHeader
  const checkSessionLog = types.checkSessionLog
  return {
    generation: 'split',
    ...shared,
    create: (name, seed) => {
      const id = SessionId(name)
      // the measured alpha.4 chain: validate (refusals throw here, same messages as the
      // monolithic create) → wrap in the array-backed data handle → construct detached.
      const log = checkSessionLog(id, buildSessionHeader(id), seed, 0, 'create')
      return fromData(new ArraySessionData(log), { mode: 'create' })
    },
  }
}
