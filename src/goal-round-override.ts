/**
 * Plugin-side interception of the host goal-round prompt (#829).
 *
 * The host goal-round-driver still schedules each round and owns its goal
 * reservation. This listener gives the chapters prompt-suggestion engine one
 * place to replace the claimed goal message's content at `agent/pre-step`
 * without writing goal state or taking over scheduling:
 *
 *   - it locates the claimed goal-sourced round message;
 *   - it re-reads the live goal view and validates identity, revision, phase,
 *     activation, and the next-round number before and after generation;
 *   - it preserves the message id and source, every other decision message,
 *     and the incoming message array;
 *   - it renders the exact JSON-quoted objective plus the generated directive
 *     verbatim, memoized once per goal message identity;
 *   - a stale revision is never overridden, so the host driver's own fence
 *     rejects the round.
 */

/** One goal-sourced message identity as claimed by the agent loop. */
export interface GoalRoundSource {
  readonly kind: 'goal'
  readonly goalId: string
  readonly revision: number
  readonly round: number
}

/** Exact live goal fields the interceptor validates and renders. */
export interface LiveGoalRound {
  readonly id: string
  readonly revision: number
  readonly objective: string
  readonly phase: string
  readonly activation?: string
  readonly roundsStarted: number
  readonly maxGoalRounds: number
}

/** Minimal content block shape needed by a claimed user message. */
export interface GoalRoundContentBlock {
  readonly type: string
  readonly text?: string
  readonly [key: string]: unknown
}

/** Minimal claimed user message shape needed by the interceptor. */
export interface GoalRoundMessage {
  readonly id: string
  readonly source: {
    readonly kind?: string
    readonly goalId?: unknown
    readonly revision?: unknown
    readonly round?: unknown
    readonly [key: string]: unknown
  }
  readonly content: readonly GoalRoundContentBlock[]
  readonly [key: string]: unknown
}

/** Claimed messages and cancellation signal from one agent pre-step proposal. */
export interface GoalRoundPreStepPayload {
  readonly agent: unknown
  readonly messages: readonly GoalRoundMessage[]
  readonly turn?: number
  readonly signal?: AbortSignal
  readonly [key: string]: unknown
}

/** The subset of `agent/pre-step` decisions this listener observes or returns. */
export type GoalRoundPreStepDecision =
  | { readonly kind: 'reject'; readonly [key: string]: unknown }
  | { readonly kind: 'enter'; readonly messages: readonly GoalRoundMessage[]; readonly [key: string]: unknown }

/** One request to generate the directive for a claimed goal round. */
export interface GoalRoundDirectiveRequest {
  readonly sessionId: string
  readonly agent: unknown
  readonly goal: LiveGoalRound
  readonly round: number
  readonly messageId: string
  readonly turn?: number
  readonly signal: AbortSignal | undefined
}

/** Injected live reads and directive generation for one plugin instance. */
export interface GoalRoundOverrideDeps {
  /** Live GoalView read (the plugin wires this to `ctx.get('goals').get(agent)`). */
  readonly goalOf: (agent: unknown) => LiveGoalRound | undefined
  /** Session id for one agent, used for the armed gate and generator request. */
  readonly sessionOf: (agent: unknown) => string | undefined
  /** Whether the human's autorun opt-in is armed for this session. */
  readonly armed: (sessionId: string) => boolean
  /** Generate one directive; `undefined` keeps the host's own goal prompt. */
  readonly generate: (request: GoalRoundDirectiveRequest) => Promise<string | undefined>
  /** Called after the replacement has been composed into the returned decision. */
  readonly onOverride?: (request: GoalRoundDirectiveRequest) => void
  readonly log?: (message: string) => void
  readonly warn?: (message: string) => void
}

/** Listener signature compatible with the host's `agent/pre-step` waterfall. */
export type GoalRoundPreStepListener = (
  payload: GoalRoundPreStepPayload,
  next: () => Promise<GoalRoundPreStepDecision>,
) => Promise<GoalRoundPreStepDecision>

/**
 * Render the replacement envelope around the exact objective and directive.
 * The objective header stays byte-identical to the host template; the
 * directive is inserted verbatim and is never trimmed or summarized.
 * @param goal - validated live goal revision.
 * @param round - admitted positive round number.
 * @param directive - generated directive text.
 * @returns one text block for the admitted goal message.
 */
export function renderGoalRoundReplacement(
  goal: LiveGoalRound,
  round: number,
  directive: string,
): GoalRoundContentBlock[] {
  return [{
    type: 'text',
    text: '<goal_round>\n'
      + `Objective: ${JSON.stringify(goal.objective)}\n`
      + `Round: ${round}/${goal.maxGoalRounds}\n\n`
      + directive
      + '\n</goal_round>',
  }]
}

/** Parse one claimed message's goal source when it is a positive goal round. */
function goalRoundSourceOf(message: GoalRoundMessage): GoalRoundSource | undefined {
  const source = message.source
  if (source.kind !== 'goal') return undefined
  if (typeof source.goalId !== 'string' || typeof source.revision !== 'number' || typeof source.round !== 'number') {
    return undefined
  }
  if (!Number.isFinite(source.revision) || !Number.isInteger(source.round) || source.round <= 0) return undefined
  return { kind: 'goal', goalId: source.goalId, revision: source.revision, round: source.round }
}

/** Whether the live goal still owns the exact claimed round. */
function matchesClaim(goal: LiveGoalRound | undefined, source: GoalRoundSource): goal is LiveGoalRound {
  return goal !== undefined
    && goal.id === source.goalId
    && goal.revision === source.revision
    && goal.phase === 'active'
    && goal.activation === 'armed'
    && source.round === goal.roundsStarted + 1
}

/** One readable line for a generation failure. */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether a turn cancellation signal has already fired. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/**
 * Build one `agent/pre-step` listener that replaces the claimed goal round's
 * content with the exact-objective envelope plus a generated directive.
 * Generation is memoized by goal message id: a re-proposal of the same message
 * awaits the same promise and reuses the same directive.
 * @param deps - live goal read, session identity, armed gate, and generator.
 * @returns a waterfall listener that calls `next()` on every path it does not override.
 */
export function makeGoalRoundOverride(deps: GoalRoundOverrideDeps): GoalRoundPreStepListener {
  const directives = new Map<string, Promise<string | undefined>>()

  const resolveDirective = (request: GoalRoundDirectiveRequest): Promise<string | undefined> => {
    const cached = directives.get(request.messageId)
    if (cached !== undefined) return cached
    const pending = Promise.resolve().then(() => deps.generate(request)).then(
      (text) => {
        if (isAborted(request.signal)) {
          directives.delete(request.messageId)
          return undefined
        }
        return text
      },
      (error: unknown) => {
        directives.delete(request.messageId)
        if (!isAborted(request.signal)) {
          deps.warn?.(`goal-round-override: directive generation failed for ${request.sessionId}: ${describeError(error)}`)
        }
        return undefined
      },
    )
    directives.set(request.messageId, pending)
    return pending
  }

  return async (payload, next) => {
    let submitted: GoalRoundMessage | undefined
    let source: GoalRoundSource | undefined
    for (const message of payload.messages) {
      const candidate = goalRoundSourceOf(message)
      if (candidate !== undefined) {
        submitted = message
        source = candidate
        break
      }
    }
    if (submitted === undefined || source === undefined) return next()

    const sessionId = deps.sessionOf(payload.agent)
    if (sessionId === undefined) return next()
    if (deps.armed(sessionId) !== true) return next()
    const reservedGoal = deps.goalOf(payload.agent)
    if (!matchesClaim(reservedGoal, source)) return next()

    const directive = await resolveDirective({
      sessionId,
      agent: payload.agent,
      goal: reservedGoal,
      round: source.round,
      messageId: submitted.id,
      signal: payload.signal,
      ...(payload.turn === undefined ? {} : { turn: payload.turn }),
    })
    if (directive === undefined || isAborted(payload.signal)) return next()

    const decision = await next()
    if (decision.kind !== 'enter' || isAborted(payload.signal)) return decision

    const liveGoal = deps.goalOf(payload.agent)
    if (!matchesClaim(liveGoal, source)) {
      deps.log?.(`goal-round-override: leaving round ${String(source.round)} for ${sessionId} to the host driver — the live goal changed during generation`)
      return decision
    }
    const replacement = renderGoalRoundReplacement(liveGoal, source.round, directive)
    const messages = decision.messages.map((message) =>
      message.id === submitted.id ? { ...message, content: replacement } : message)
    deps.onOverride?.({
      sessionId,
      agent: payload.agent,
      goal: liveGoal,
      round: source.round,
      messageId: submitted.id,
      signal: payload.signal,
      ...(payload.turn === undefined ? {} : { turn: payload.turn }),
    })
    deps.log?.(`goal-round-override: replaced round ${String(source.round)} prompt for ${sessionId} with a generated directive`)
    return { ...decision, messages }
  }
}

/** Host context surface used to read the live goals service. */
export interface GoalRoundWiringCtx {
  readonly get?: (name: string) => unknown
}

/** The loop fact the wiring reads for the per-session autorun gate. */
export interface GoalRoundLoopLike {
  statusOf(sessionId: string): { readonly autorun: 'armed' | 'disarmed' }
}

/** Dependencies the plugin injects to arm the goal-round override listener. */
export interface ChaptersGoalRoundOverrideDeps {
  readonly ctx: GoalRoundWiringCtx
  readonly promptLoop: GoalRoundLoopLike
  /** Delegates to the prompt-runner's round-start generation. */
  readonly goalRoundDirective: (sessionId: string, turn?: number) => Promise<string | undefined>
  /** Marks the generated offer consumed once the replacement is composed. */
  readonly onOverride?: (sessionId: string) => void
  readonly log?: (message: string) => void
  readonly warn?: (message: string) => void
}

/** Read the live GoalView through the host goals service. */
function liveGoalRoundOf(ctx: GoalRoundWiringCtx, agent: unknown): LiveGoalRound | undefined {
  try {
    const goals = ctx.get?.('goals') as { get?: (agent: unknown) => unknown } | undefined
    const view = goals?.get?.(agent)
    if (view === null || typeof view !== 'object') return undefined
    const value = view as Record<string, unknown>
    if (typeof value.id !== 'string'
      || typeof value.revision !== 'number'
      || typeof value.objective !== 'string'
      || typeof value.phase !== 'string'
      || typeof value.roundsStarted !== 'number'
      || typeof value.maxGoalRounds !== 'number') return undefined
    return {
      id: value.id,
      revision: value.revision,
      objective: value.objective,
      phase: value.phase,
      ...(typeof value.activation === 'string' ? { activation: value.activation } : {}),
      roundsStarted: value.roundsStarted,
      maxGoalRounds: value.maxGoalRounds,
    }
  } catch { return undefined }
}

/** Extract the session id from a host agent payload. */
function sessionIdOfAgent(agent: unknown): string | undefined {
  const candidate = agent as { id?: unknown; session?: { id?: unknown } } | undefined
  const sessionId = candidate?.session?.id ?? candidate?.id
  return typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined
}

/**
 * Build the plugin's wired listener: live goals accessor from `ctx.get('goals')`,
 * autorun-armed from the prompt loop, and directive generation delegated to the
 * prompt-runner's `prompt.suggest` path.
 * @param deps - host context, loop gate, generator, and override callback.
 * @returns the `agent/pre-step` listener for one plugin instance.
 */
export function makeChaptersGoalRoundOverride(deps: ChaptersGoalRoundOverrideDeps): GoalRoundPreStepListener {
  return makeGoalRoundOverride({
    goalOf: (agent) => liveGoalRoundOf(deps.ctx, agent),
    sessionOf: sessionIdOfAgent,
    armed: (sessionId) => deps.promptLoop.statusOf(sessionId).autorun === 'armed',
    generate: (request) => deps.goalRoundDirective(request.sessionId, request.turn),
    ...(deps.onOverride === undefined
      ? {}
      : { onOverride: (request: GoalRoundDirectiveRequest) => deps.onOverride?.(request.sessionId) }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
    ...(deps.warn === undefined ? {} : { warn: deps.warn }),
  })
}
