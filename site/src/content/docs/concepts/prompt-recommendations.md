---
title: "28. Prompt recommendations"
description: A second model reads the context and defines the work — a Suggested Next Step bar above the composer that analyses the session after every turn and offers the prompt, with Run, Autorun, and Off.
lastUpdated: true
---

Every feature so far answers *what did we do*. This one answers *what should we do next*.
One model reads the context and **does** the work; a second model reads the context and
**defines** it: after each completed turn it proposes the next prompt, in a bar docked
directly above the chat input.

It is **off by default** and there is exactly one knob: a model. Setting one —
`/chapters-prompt model <provider/model>` or the `promptModel` config — makes the bar appear
and keeps it there; clearing it (`model clear`, or `off`) removes the bar and stops every
call. No second boolean to drift against the first.

## What you see

A bar in the composer's dock stack — the same strip family that holds your todo list, an
active goal, and queued requests — sitting under them all, immediately above the input. It
has an icon, a status pill, the suggested prompt, and three actions:

- **`Analyzing situation…`** while the second model is working, then the prompt itself in one
  line with **no status label** — the offer is the state, and it takes the whole stretch between
  the left status pill and the right-hand actions. While a turn is in flight the bar reads
  **`Agent running…`**. You are never guessing whether it is thinking or stuck.
- **The suggestion is a prompt for the model, pasted by you — never an instruction to you.**
  It must be a message the worker model in the session receives and can act on with its own
  tools: telling it to run tests, edit files, execute commands, investigate — all right. A
  sentence only the human could perform (typing a slash command, opening a UI, clicking this
  bar) or one that is about the suggestion system itself is a contract violation, and the
  generation rules name the failure explicitly (#273).
- **And it must be FORWARD.** The offer names a step the session has **not begun** — never a
  restatement of work already in flight. A live sample proposed "Create the #273 echo-adjacency
  issue and run the pre-change sampler" while the issue was already filed and the sampler was
  running: a mirror, not a director. Mid-task, the suggestion is what comes *after* the task
  lands — its verification, its follow-up — or a different line of work the state plainly
  calls for (#279).
- **Click the prompt to expand it** — the row tooltip says so while collapsed. The expanded
  pane shows the complete prompt; the **collapse control (▾ — it folds the pane back down,
  #309) lives in the bar's own action row** (top-right, never over the text — an early build
  floated it inside the pane and the two click targets fought, #295), and folding keeps the
  offer — only a human prompt or **Off** dismisses it (#282).
- **Click it while expanded to send it to the chat input for editing — and the bar folds back**
  to its normal size in the same gesture (#295) — **but only when the chat input is empty.**
  If you are mid-sentence, the bar will not append to or overwrite your text; the tooltip
  changes to say what it would take (*clear the existing prompt first*), and clicking states
  that on the bar instead of acting (#309). Tooltips ride the host's own themed tooltip seat,
  so they look like everything else in the app.
  This handoff is **live-verified in use**: the maintainer's
  2026-11-03 report ("you got the click to chat input working… I love that") supersedes the
  `draftRev` refusal measured in #126/#162 on earlier builds; where the host still refuses a
  dock's write, the bar says so on its face rather than leaving a button that did nothing.
- **While the agent is running, the bar shows that, not a stale offer.** When a turn starts —
  whether from **Run**, autorun, or your own prompt — the bar clears the previous suggestion,
  collapses, and carries a generic running line; the offer comes back through the normal
  post-turn flow (the suggestion generated for the turn that just ended). Acting on a stale
  offer is how a bar lies, and a running agent makes every on-screen offer obsolete (#282).
- **Anything you type retires the offer — the bar never answers a new question with an old one (#340).**
  A generation is triggered at a turn boundary, and the offer is cached against the pair
  *(last turn boundary, newest human turn)* rather than the boundary alone. Both halves are needed and
  they pull against each other: keyed on the boundary only, a message you sent afterwards could not
  retire the cached offer, so `/chapters-prompt suggest` mid-turn returned the **previous** turn's
  answer — the "one turn behind" report. Keyed on the newest event at all, every step would regenerate,
  which is #113's original defect (one turn, three different suggestions). The pair keeps both
  guarantees: stable for every step inside a turn, retired the moment you speak — including a message
  spliced into a turn already running.
- **What the director reads is your request, not the notice that followed it.** The prompt's "Last
  turn" block starts at your most recent **typed** message. Some host narration is deliberately kept as
  conversation — a settled-subagent notice, an `agent-message` relay whose whole text may be
  "Continue" — and it used to be able to *start* that block, which cut your actual request out of the
  input entirely (measured on real sessions: 22 of 152 turns on one project, 1 of 3 on another). The
  narration stays in the block; it just is no longer mistaken for the boundary.
- **Run** submits the offer as your own turn, through the same follow-up path autorun uses —
  one code path for "run it", whether you clicked it or the loop armed it. **A successful run
  consumes its offer:** the server retires the row's suggestion the moment it submits it, so no
  second tab, and no repeated click, can ever re-run a step that already ran (#285 —
  the self-proving test: click Run twice; the second click has nothing left to run).
- **The loop never queues (#609).** Run while a turn is running is refused, with the reason
  said: the offer stays on the bar for the idle edge. Autorun fires only at completed-turn
  boundaries, never mid-step — a directive must never land inside someone else's turn, and a
  queue card that appears where your bar was is exactly what that rule prevents.
- **One firing authority (#613).** The SERVER loop decides every automatic fire, at each
  completed-turn boundary, with its full gate: armed, budget, goal precedence, intent,
  running, one fire per offer. The bar itself never fires anything on a timer — an earlier
  build let it re-check per poll, and the poll fold made it blind to a running turn, so the
  bar knocked on the server's fence repeatedly (each knock a timeline card) and, at a real
  idle edge, could have fired a stale offer against the goal driver's reserved round. The bar
  displays, arms, disarms, and runs only what YOU click.
- **And a delivered offer is never served again (#289).** An offer whose exact words later
  arrived as one of your own turns has run, whatever path sent it — including rows consumed
  by a version that predates run-consumption. The state read renders it resting, and a Run
  attempt refuses and retires it on the spot. Comparison is byte-exact against the durable
  log (reminder spans stripped, host narration and goal rounds excluded) — never a guess,
  never a model call: the same read-the-log discipline as the archive.
- **Autorun / Autorun off** is the loop: after each completed turn the bar generates the next
  step and runs it, until you stop it, until a **typed human prompt** arrives, or until the goal
  finishes. The loop’s own fired prompts — which since 0.2.51 ride the human lane carrying the
  `` `[auto] ` `` marker — do **not** count as you taking the wheel (#532: the disarm listener used to
  mistake the loop’s own message for human input, so autorun died at its first fire, every run).
- **An active, started goal arms the loop for you (#852).** If a goal is active and its own
  driver is armed, and the prompt suggestions are enabled for this session, the goal's rounds
  already run multiple turns; enabling the suggestions with a model is treated as authorization
  for the chapters loop to use each round's fresh suggestion without another click. In that state
  the bar keeps the prompt and the status pill, hides **Run** and **Autorun**, and offers only
  **Off** (plus the prompt's own expand/collapse reading control). As soon as the goal is paused,
  blocked, completed, stopped, or cleared, **Run** and **Autorun** are shown again; with no goal
  every control is available. A typed human prompt still disarms the manual Autorun switch, but
  it does not revoke the goal's automatic authorization while the goal is still driving.
- **The bar's ✕ turns suggestions off for THIS session only** (#291). The configured model is
  kept; turning it back on is one action (`/chapters-prompt on`, or set a model again). This is
  also the escape hatch while a goal is driving: it durably turns generation and the goal-round
  composition off for this session, across its rounds and turns, and hides the bar until you
  turn it back on.
- **The command `/chapters-prompt off` is plane-wide** — it clears the model for every session —
  and its reply now says so in those words. It used to be what the bar's ✕ ran: a
  session-scoped label executing a plane-scoped kill, which is how one exploratory click
  silenced every suggestion on the machine while the door kept faithfully reporting `off`
  (#291, found by the maintainer's live test).
- **Nothing shows when there is nothing to recommend.** "Not yet" is not an error, and an
  error is never a blank — a failure stays labelled, with its reason.

The prompt names the model that wrote it. That matters: the whole point is a *different*
model defining the work, and you should know which mind suggested it.

## What the bar's states mean

| state | what you see | what it means |
|---|---|---|
| *(nothing)* | no row at all | switched off: no model configured, or you pressed **Off** |
| `idle` | "No suggestion yet — I will recommend one after your next turn" | enabled, and there is no completed turn to read yet |
| `analyzing` | "Analyzing the session…" | a generation is running for the current turn |
| `ready` | the prompt, with no status label | an offer is on screen, yours to run or ignore |
| `failed` | the reason, in red | the call did not work — the bar keeps the last offer rather than pretending. Since #583 the reason is the HOST'S OWN WORDS (`host llm.stream failed: …`) whenever the stream carried one: 'the call completed with no text blocks' is now reserved for completions that genuinely had no text. While autorun is armed, a failure re-decides on the drains' own ladder — 60s, 3m, 9m — and an armed loop that still cannot reach the model says `OFFER STALLED` once, loudly, instead of waiting in silence |
| `running` (a wire state since #620; also a local overlay) | "Agent running…" — at a goal round generation begins at the ROUND START (#709) and the pre-step override composes the round's prompt (#829), otherwise when it ends | a turn is in flight (from Run, autorun, or your own prompt): the previous offer is cleared and the bar collapsed, because acting on a stale offer is how a bar lies (#282) |

`idle` exists because an earlier build collapsed "enabled but nothing to say yet" into `off`, and the bar
rendered nothing while the feature was in fact working. A disabled feature and a waiting one must not look
alike. Since #609 that is a visibility rule, not just a display nicety: every implicit
retirement — nothing to recommend, an offer delivered as your own turn, a run that consumed
its offer, a reclaimed stale claim, `on` — keeps the bar `idle`. `off` now means exactly one
thing: you switched it off. When the prompt model is set, the bar is visible.

## Why a docked bar and not a ghost over the placeholder

The first version of this feature was a ghost layer inside the composer's overlay slot. It
was removed, for reasons worth stating: it re-fired inside a single turn, it reported "nothing
to offer" as an error on a fresh session, and its overlay sat on top of the host's placeholder
text — where it read as a sticker and could not be styled out of the way.

The dock fixes the geometry rather than restyling it. A docked row reserves its own space, so
it **cannot** cover the placeholder or collide with the send buttons; and the placeholder is
not plugin-writable anyway ([measured](https://github.com/fractalsynapse/dsh-chapters/blob/main/docs/contract.md)):
the host computes it from its own states and locale dictionaries, and no config key, slot, or
projection feeds a plugin value into that chain. The bar next to the input is the honest
surface; the text inside the input was never ours.

## How it composes with a goal

**The goal chip (#665, bar truth since #697/#700).** The pill says, in one word, WHO owns the next
turn boundary — and a goal's state always outranks the autorun switch: **goal-driven** (amber)
while a goal is active and its own driver is armed (the goal rounds start the turns; with the
prompt suggestions enabled the chapters loop is automatically armed by that goal, and the pre-step
override composes each round's prompt with the fresh suggestion, #829/#852; the loop neither starts
nor steers the turn);
**goal stopped** (red) the moment a present goal is not driving — you pressed its
stop, or it sits paused, blocked or completed — and autorun halts with it at the next boundary by
itself, no keystroke needed; **loop-driven** (amber) with no goal and your autorun armed;
**loop off** (gray) with no goal and the switch off. The dead phases keep their single word:
**paused**, **blocked** (red), **completed** (green). One word, colored by the host's own state
tokens, never the objective text (space-safe by design). Hover and the FULL objective appears with
its revision and who drives. The plugin never writes the goal's activation — the old #620
displacement of the goal driver's fixed rounds is DELETED — so 'inactive' on the host's goal bar
has exactly one author: you. The activation bit is process-local on the host and never durable, so
the pushed record carries it from the same live service read the fire gate consults: chip and gate
agree by construction. The fact arrives on the channels the bar already listens to — the goal
seat, the sessions list row, the push record — zero extra commands. A goal mutation (stop, pause,
completion) mirrors into the record at once, so the pill flips **goal-driven → goal stopped** the
second you press the goal's own control, not at the next offer.



A goal is autorun with a fixed directive: the same objective, re-injected every turn, until
the model decides it is done. This bar is autorun with a **fresh directive every turn** — it
re-reads the session and specifies the next step rather than repeating one. Same shape,
different purpose, and they are built to run together:

- if a goal is active, its objective and revision are stated to the model **before** the
  conversation slice, with the instruction that the recommended step must *advance* it — and
  that if the objective is already met, the right recommendation is to close the goal out
  rather than take another round;
- with a goal ACTIVE and its own driver armed, the GOAL's continuation runs the boundaries and the
  chapters loop **replaces that round's prompt before the step enters** through the host's
  `agent/pre-step` waterfall (#829, superseding the old `[steer]` delivery from #709): **each goal
  round gets exactly ONE fresh suggestion, generated as the round opens**. When prompt suggestions
  are enabled for the session and the live goal still owns the exact next round, the loop is
  automatically armed for that goal (#852 — no Autorun click is needed) and the claimed goal
  message becomes a
  `<goal_round>` envelope quoting the objective verbatim, followed by the generated directive — one
  message, goal prompt and directive together, nothing displaced. A generation failure, stale goal
  revision, stopped goal or switched-off suggestions leaves the host's own goal prompt untouched.
  **Once per round is the contract**; the step-boundary `promptStepPairing` cadence and its
  `pairing` verb were removed with the steer lane. The loop's own `[auto]` messages are never read
  back to the suggesting model as human requests — the "Last turn" the director reads starts at
  your real keystroke. While that automatic arming is in force, the bar hides **Run** and
  **Autorun** and keeps only **Off** (besides the prompt's reading control): the goal rounds are
  already running, so executing the suggestion by hand or toggling the switch would be a second
  authority. Once the goal is paused, blocked, completed, stopped or cleared, the buttons come back
  and the human owns the bar again. Arming the loop manually while an offer is already waiting
  (no goal driving it) acts on it immediately, through the same gate. The chip still reads
  `goal-driven`
  — it names who STARTS the turns, which remains the goal's own rounds. With the goal STOPPED
  (inactive, paused, blocked or complete) the loop HALTS with it at the next boundary and disarms
  itself on the spot; with no goal the loop drives the boundaries itself
  (#697/#700 absolutes stand — see "Who is allowed to start the next turn" below)
- a **typed human prompt** disarms the manual autorun switch immediately. Generation keeps
  going on later turn boundaries — suspending the loop is not disabling the feature — and
  re-arming the manual switch is always your action. While a goal is active and its own
  driver is armed, however, enabling the prompt suggestions for the session keeps the loop
  automatically authorized for the goal's rounds (#852); stopping the goal or pressing **Off**
  is how that authority ends. A prompt the loop fired itself (marked `[auto] ` in the lane)
  is not a human prompt: the loop surviving its own first fire is what #532 fixed.

That is the working pair this feature is for: a **director** that keeps defining the next
move, and a **worker** that executes it, potentially on different models.

### Who is allowed to start the next turn

This is the part that has to be exact, because the host splits the authority and the feature has to live
inside that split rather than around it:

- **A present goal owns the boundary (#697/#700, maintainer ruling — supersedes #620; the chapters
  prompt is composed in the round's pre-step, #829).** Two engines must not race for one turn, and the old answer — the
  loop disarming the goal driver (`GoalService.disarm`) to take it — fabricated a button press that
  never happened: the goal bar read 'inactive' while the loop advanced, and a goal the human had
  stopped kept advancing under 30 minutes of `[auto]` turns (live evidence, 2026-12-01). The rule is
  BAR TRUTH: the plugin never writes the goal's activation, and the goal's STATE decides every
  boundary — active+armed ⇒ the driver STARTS the turns and the chapters pre-step override composes
  that round's prompt from the generated directive (#829: the goal message quotes the objective and
  carries the directive, nothing displaced; #852: when prompt suggestions are enabled the loop is
  automatically armed by that state, and the bar keeps only **Off**); present+stopped ⇒ the loop
  halts with it, loudly and by itself and **Run**/**Autorun** return; no goal ⇒ the loop fires its
  offers as turns with all controls available. The generation is begun at the round's
  `turn/start` and the pre-step awaits it before the step enters, so there is no mid-round steering
  race. Never-queue (#609) keeps its letter for turns the goal does NOT own — the loop never starts
  or queues a suggestion into a goal round, and the pre-step override only composes the host's own
  claimed goal message rather than adding a message of its own.
- **A step that re-cuts the goal is never auto-run.** The gate is ours, and it is deliberate:
  since 0.2.51 a fired prompt rides the human lane, so the host WOULD grant it goal-edit authority —
  which is exactly why the loop withholds it. A `goal-edit` offer is held for a keystroke: you see it
  on the bar, and only your own click runs a re-cut. What changed in 0.2.51 is the WHY — the old reason
  (“an autorun message is authored by the plugin, so it could not perform the edit”) is no longer true
  of the bytes; the authority decision is still true, and it now sits with the operator on purpose.
  The recommending model prefixes such a step with `GOAL:` — only when an
  ACTIVE goal actually governs the session (#300: with no active goal the prefix is never legal, not even
  for "close out this release cycle"-flavored wording) — and the bar carries the fact in its one message
  slot: the row's label reads **`Goal edit — run it yourself`** (ordinary ready offers carry no label),
  and **Run** stays enabled in manual mode: your keystroke is exactly what makes it legitimate. While
  an active started goal is driving the automatic loop (#852), **Run** and **Autorun** are hidden; a
  goal-edit offer is still never auto-run, so it waits until you stop the goal or press **Off**, after
  which **Run** returns and your keystroke can make the re-cut. (The badge used to be a SECOND
  message beside the label; it overflowed the row and clipped the composer — the dock has room for one
  sentence, and this one earns the slot.) The prefix is stripped before the text reaches anyone, so the
  worker never sees scaffolding.
- **A goal edit invalidates the offer made against the old revision.** Revisions bump by one per accepted
  change, so an outstanding offer written against the previous objective is dropped rather than pushed into
  the objective you just re-cut.

So the pair divides cleanly: the **goal** is what you own and re-cut, the **suggestion** is what the director
re-derives every turn. With no goal driving, the manual autorun armed means the director drives; with a
started goal, the goal's rounds drive and the director defines each round's prompt; your keystroke drives
the objective.

## What the model reads

The director cannot research — no tools, no session, one bounded call — so the input IS its whole
world, and an ignorant director leads a stupid worker. The assembly (deterministic: same facts ⇒
same bytes) carries, in order:

- **the goal directive** when a goal is active — objective **whole**, because nothing the model
  reads is ever truncated,
- **the active plan**, if one governs the session — folded from the session's own durable log by the
  SAME carry a compaction checkpoint seeds with (`detectPlans` → `carryActivePlan`, #398). It is not
  read from a registry row: plan full-text lives in the log and the artifact store, and a row carries
  only citations,
- **the core rules** in force — the same block a rebuilt head renders from,
- **the chapter history**: every chapter on the **ancestor path** (a continuation mid-goal inherits
  its lineage's history, not an empty list), each as **title + detailed summary + every plot line**
  its span carries. Plots are the historical trajectory, extracted deterministically from the
  archived bytes (`PLOT:` lines — zero model tokens), and the summaries are detailed because
  enrichment writes them for exactly this reader (#188). The section opens with a **tense label**
  (#317): everything it introduces is PAST, *including archived blocks phrased as open work* —
  the generator was once faithfully offering "check whether bash-32 has completed the 0.2.26
  release chain" because a chapter verbatim still said OPEN REQUEST. An archived dispatch, merge,
  publication or awaited notification is history, never a next step,
- **the recent history**: completed turns that are not in a chapter yet — the conversation from
  the session's first unarchived seq through the last completed turn before the newest human
  request. This is its own block, between the chapter history and the last turn, and it closes
  the gap between them (#848): a root session archives only at a continuation, fork, save or
  compaction, so turns completed since its last archive used to be absent from the input. It is
  screened and labelled exactly like the last turn (host injections dropped, reminder spans
  stripped, plugin-authored suggestions labelled as already delivered), omitted when empty, and
  protected — never sliced,
- **the last turn**, whole: the human's request through the final response,
- nothing else. Host-injected context is defused before assembly; command results, notices, and
  your private instruction files are not silently fed to a second model.

**Zero truncation is an invariant.** A sliced message is a hallucination invite, so the budget
(`promptContextChars`) is enforced purely by a **drop ladder with announcements**: over budget, the
OLDEST chapter drops first, and onward until the history fits — recent trajectory leads. The
protected set (skeleton, goal, plan, rules, recent history, last turn) is never sliced; if it alone
exceeds the budget the suggestion **refuses with the numbers** and the bar shows the reason. A
refused suggestion costs one turn; a truncated one poisons the next.

The model is also told the `GOAL:` protocol above, so it can mark a step that changes the objective.
The answer must be a single imperative prompt of at most `promptMaxChars` characters. An
oversized or empty answer is retried **once** with the cap restated, then **refused** — this
project does not truncate to fit.

## The cost, honestly

This is the **one place the plugin spends model tokens at human cadence**. Everything else in
dsh-chapters is zero-inference (rendered from the log, indexed without a model). Here:

- **one recommendation per completed turn per session** — one auxiliary completion, or two
  when the first fails validation and gets its single restated retry. Turn-keyed, not
  step-keyed: a long turn with many tool calls still costs one call;
- concurrent readers of the same session share one in-flight request, and a cached suggestion
  is reused while its turn watermark is current, so revisiting a session costs nothing until a
  new turn completes;
- the completion runs under the existing `enrichmentMaxTokens` budget (one auxiliary budget,
  now three consumers: annotation, mined rules, recommendations);
- **autorun multiplies the turns, not the calls**: each round is a real turn, so it costs what
  you would have spent running that prompt yourself, plus the one call that proposed it.
  `promptMaxRounds` bounds how many rounds one arming may start **when no goal is active**, and
  re-arming does **not** refresh the budget — arming cannot become an infinite loop. With a goal,
  the budget stands down: the pursuit is bounded by the goal's own lifecycle (complete, blocked,
  cleared) and never cut off by the suggestion budget (#188). A blocked goal disarms autorun on
  both planes, exactly like a completed one.

## Where it never goes

- **Never into the system prompt.** The header is process-global; a suggestion is per-session,
  per-turn, and append-only.
- **As you, marked.** Since #522 (maintainer delegation: *"I am authorizing the agent to write
  prompts on my behalf"*), every fired prompt — Run-clicked or loop-fired — enters the
  conversation as a human-lane message carrying the `[auto] ` marker. It renders in the timeline
  like any prompt (one way to see prompts, no second-class kind), it is archived as the
  conversation it is, and the marker keeps its provenance readable in the text itself. The trade
  is stated plainly: human-lane turns carry the host's goal-edit authority, so a fired turn can
  edit the goal; what still holds is that a *goal-re-cutting offer* is never auto-fired — that
  one needs your keystroke. Sessions from before 0.2.51 keep their original producer-kind
  records; the archive reads both eras.
- **Never across a restart armed.** Like the goal loop, autorun is process-local: it starts
  disarmed, and a restart cannot resurrect it. An unattended loop is impossible by
  construction, not by promise.
- **Off stays off across a restart.** The session-scoped **Off** is a durable row fact, not a
  process-local switch: a cold boot hydrates it, and the goal auto-arm path cannot override it.
- **Never eager.** Headless and subagent sessions have no composer, so they neither show the
  bar nor pay for it.

## Commands and config

Syntax is at [§15 Commands](/reference/commands/), keys at
[§17 Configuration](/reference/configuration/). The short form:

| Key | Default | Meaning |
|---|---|---|
| `promptModel` | `''` | the defining model; **empty ⇒ the feature does not exist**. Setting it is the enable |
| `promptContextChars` | derived | budget for the assembled input. **Model-derived by default**: `contextWindow × promptContextRatio` at 4 chars/token when the prompt model's window resolves; this key is the fallback when no window is known, and `/chapters-prompt model <id> [maxChars] [contextChars]` stores an explicit pair beside the model |
| `promptContextRatio` | 0.5 | share of the model's context window the derived budget takes — a 1M-window model and a 32K model get budgets 30× apart from one rule |
| `promptMaxChars` | 4096 | cap on the accepted answer (was 240 — a cap that cannot carry a paragraph cannot carry an instruction); over-cap ⇒ retry once ⇒ refuse with numbers |
| `promptMaxRounds` | **0 = unlimited** (since #505; was 24) | how many turns one arming of autorun may start **with no active goal**; re-arming does not refresh it. An active goal bounds the loop by its own lifecycle instead (#188). Runtime: `/chapters-prompt rounds <n | unlimited | show | clear>` — the wall an operator can actually raise |

To look at the state rather than the bar: `/chapters-prompt state` prints the status, the
model and where it came from, the autorun flag and rounds spent, the turn the offer belongs
to, and the prompt itself. `/chapters-status` carries the same line, in every state including
unlinked.

## Transport (for future maintainers)

**The bar is push-only (#658). There is no pull mechanism.** Every state the bar renders
arrives through one of three push channels the host already owns, and the bar hydrates from
whichever answers first:

1. the **projection seat** — the plugin registers its prompt projection; the host delivers
   every record change to the component through its own push transport (#194, host 0.2.1+);
2. the **session snapshot fold** — the offer fields ride the session object the host hands
   every open view, folded through the same reducer as the seat (this is what kept the bar
   live when the seat channel died on the maintainer's Firefox, #649 — `dsh-client-hmr`
   ships no EventSource reconnect, upstream #664);
3. the **sessions list store** — the dock folds its row from the list store the sidebar
   itself renders (`byId[id].projectionValues`), so a tab whose SSE stream is dead still
   hydrates at boot with zero invocations (#682/#683).

The plugin resolves the host's own `appendPluginRecord` across both published package layouts:
`@deepseek-ai/dsh-session-store` on the split kernel generation (`0.2.3-alpha.4` onward, including
`0.3.0-rc.4`) and `@deepseek-ai/dsh-session` on older monolithic hosts (the API arrived at
`0.2.1-alpha.2`). The projection registration is awaited before the bar treats the transport as
live. A host that predates the API (`0.2.0-rc.1/rc.2`, `0.2.1-alpha.1`) cannot host the bar; the
plugin reports the unavailable transport instead of pretending a pull channel exists.

**The commands that cross the wire are the ones a human runs.** Run, the autorun toggle and
the off switch each execute exactly one command per click; `/chapters-prompt state` survives
as a human-typed diagnostic — no client module parses its text anymore (the parser, its
callers and every timer that could reach them were deleted, guarded by named absence rows).

**A degraded tab says so; it does not fall back.** When a host offers neither the projection
seat nor the sessions list store, the bar renders a visible error — *"push transport
unavailable"* — instead of a silently waiting row. This is the maintainer's ruling made
code: an error over a cover. The pull schedule that used to sit under this section
(mount discovery, the 10/20/40/60 s belts, edge kicks, staleness confirms, the first-pull
retry with its ceiling) is deleted, not dormant; its history lives in the changelog.
## What proves it, in which class

The pixels (dock order 30, Analyzing → suggestion, expand, Run submitting a human-authored turn,
Off hiding the bar) are asserted by the tape-backed `prompt` and `prompt-off` legs — and the
suggestion text in that corpus was written by a REAL model: the 2026-10-30 re-record ran the leg
against the live provider with the browser asserting, and the committed tape entry decodes to the
real completion. The recent-history block has its own provider-backed leg, `prompt-history` (own
boot, port 41747, recorded against the hosted provider, 7 entries): turn 1 is archived with
`/chapters-save`, turn 2 completes unarchived, and turn 3 asks for the codeword only turn 2 holds.
Its record+replay asserts the archived watermark before turn 2, the recent-history block in the
director's recorded request carrying turn 2, and the bar's offer naming that codeword. The
goal/suggestion interplay runs live-only (`prompt-goal-live`, real provider, wall-clock bound)
because an armed goal has no tape-able rest state; the process-level J5 prompt-Off restart is
covered live-only by `prompt-goal-restart-live` (its own boot, real host restart over the same
home; the goal auto-arm path cannot override the hydrated Off). `/chapters-models` — the
discovery surface for the setting this page's feature rides — is proven live by
`model-activities-live` (#175): an identifier the command prints is passed to a setter and echoed
back as the stored override. The live legs are absent from the model-free acceptance job by
design; every claim on this page names the class that covers it.
