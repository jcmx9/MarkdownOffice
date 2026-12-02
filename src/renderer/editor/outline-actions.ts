import { foldEffect, foldedRanges, unfoldEffect } from '@codemirror/language'
import type { EditorState, Transaction, TransactionSpec } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { focusAgenda, focusHiddenField, focusStepTarget, pathTop, setFocusAgenda } from './focus'
import { frontmatterRange } from './frontmatter'
import {
  activeEntry,
  foldsAt,
  OUTLINE_DEPTH_DEFAULT,
  type OutlineEntry,
  outlineEntries,
} from './outline'
import { setQuietCursor } from './rendered'

/**
 * Unfolds the folds stored at the heading line end (their real ranges, which may differ from
 * the recomputed section after edits), or folds the current section range. The editor's
 * folds decide, not the possibly stale `entry.folded`, so a click never stacks a second fold.
 * A cursor strictly inside a new fold moves to the heading end.
 */
export function toggleEntryFold(view: EditorView, entry: OutlineEntry): void {
  // A stale entry (rendered before the latest edit) must not act on an arbitrary range.
  if (entry.to > view.state.doc.length) return
  const existing = foldsAt(view.state, entry.to)
  if (existing.length > 0) {
    view.dispatch({ effects: existing.map((r) => unfoldEffect.of(r)) })
    return
  }
  const { fold } = entry
  if (fold === null || fold.from !== entry.to || fold.to > view.state.doc.length) return
  const spec: TransactionSpec = { effects: foldEffect.of(fold) }
  const head = view.state.selection.main.head
  if (head > fold.from && head < fold.to) spec.selection = { anchor: entry.to }
  view.dispatch(spec)
}

/**
 * Cursor to the end of the heading line, scrolled to the top area, focus to the editor. `quiet`
 * (Present): the cursor still moves, so focus mode follows, but the editor loses the keyboard
 * focus and reveals no Markdown (quietCursor) until the text is clicked.
 */
export function jumpToEntry(view: EditorView, entry: OutlineEntry, quiet = false): void {
  if (entry.to > view.state.doc.length) return
  jumpToHeading(view, entry, quiet)
}

/**
 * Present's arrows and remote keys: the next or previous section with text of its own, shown like
 * an outline click (quiet, chapter heading at the top). False at the first or last such section.
 */
export function stepSection(view: EditorView, dir: 1 | -1): boolean {
  const to = focusStepTarget(view.state, view.state.selection.main.head, dir)
  if (to === null) return false
  jumpToHeading(view, { from: view.state.doc.lineAt(to).from, to }, true)
  return true
}

/**
 * A Present starts at the top of page one, wherever the cursor was in the editor (owner,
 * 2026-11-02): the cursor goes behind the header, quiet, so the arrow keys step from there and no
 * caret blinks. Clicking into the text edits as usual. With focus on it starts as the agenda
 * (focus.ts focusAgenda, owner 2026-12-02): only the chapter headings, no section open yet.
 */
export function showFirstPage(view: EditorView): void {
  const { doc } = view.state
  const header = frontmatterRange(doc)
  const anchor = header ? Math.min(doc.lineAt(header.to).to + 1, doc.length) : 0
  view.dispatch({
    selection: { anchor },
    effects: [
      EditorView.scrollIntoView(0, { y: 'start' }),
      setQuietCursor.of(true),
      setFocusAgenda.of(true),
    ],
  })
  view.contentDOM.blur()
}

function jumpToHeading(
  view: EditorView,
  { from, to }: { from: number; to: number },
  quiet: boolean,
) {
  // Focus: every click puts the slide's chapter heading at the top (owner, 2026-10-30), also
  // when the section did not change and focus.ts's own scroll on a section change stays out.
  const focused = view.state.field(focusHiddenField, false) !== undefined
  const top = focused ? (pathTop(view.state, to) ?? from) : from
  view.dispatch({
    selection: { anchor: to },
    effects: [
      EditorView.scrollIntoView(top, { y: 'start', yMargin: 24 }),
      setQuietCursor.of(quiet),
    ],
  })
  if (quiet) view.contentDOM.blur()
  else view.focus()
}

/** True when the transaction changed the folded ranges (effects or folds cleared by the selection). */
export function foldsChanged(tr: Transaction): boolean {
  return (
    tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)) ||
    foldedRanges(tr.startState) !== foldedRanges(tr.state)
  )
}

/**
 * The outline as Present shows it (owner, 2026-12-02): only the chapters (the top-level
 * entries), each closed except the one holding the shown section, so the bar reads as the
 * agenda and not as the whole table of contents. `manual` holds the chapters opened or closed by
 * their chevron (index → open). The editor's folds are neither read nor changed for chapters:
 * this is the outline's own state, and the text's folds are the same after the Present.
 * `active` is mapped to the returned entry when it is a chapter itself.
 */
export function chapterView(
  entries: OutlineEntry[],
  active: OutlineEntry | null,
  manual: ReadonlyMap<number, boolean> = new Map(),
): { entries: OutlineEntry[]; active: OutlineEntry | null; chapter: number } {
  const chapter = activeChapter(entries, active)
  const view = entries.map((e, i) => ({ ...e, folded: !(manual.get(i) ?? i === chapter) }))
  const own = chapter >= 0 && entries[chapter] === active
  return { entries: view, active: own ? (view[chapter] ?? null) : active, chapter }
}

/** Index of the top-level entry that is `active` or holds it, -1 without one. */
function activeChapter(entries: OutlineEntry[], active: OutlineEntry | null): number {
  if (!active) return -1
  let found = -1
  entries.forEach((e, i) => {
    if (e.from <= active.from) found = i
  })
  return found
}

export interface OutlineTarget {
  render(entries: OutlineEntry[], active: OutlineEntry | null): void
  setVisible(on: boolean): void
  /** Centre the list again on the next render (another note is shown). */
  recentre(): void
  /** Fit the width to the titles on the next render (outline shown, Present switch). */
  fitWidth(): void
}

export interface FrameScheduler {
  request(cb: () => void): number
  cancel(id: number): void
}

const animationFrames: FrameScheduler = {
  request: (cb) => requestAnimationFrame(cb),
  cancel: (id) => cancelAnimationFrame(id),
}

/**
 * Keeps the outline in step with the shown editor state. Entries are recomputed only after a
 * doc or fold change, a tab switch or when the outline becomes visible; otherwise only the
 * active entry moves. At most one render per animation frame, nothing while hidden.
 */
export class OutlineSync {
  private visible = false
  private entries: OutlineEntry[] | null = null
  private frame: number | null = null
  private depth = OUTLINE_DEPTH_DEFAULT
  /** Present: chapters only, see chapterView. */
  private chaptersOnly = false
  /** Chapters opened or closed by their chevron (index → open), until the chapter shown changes. */
  private readonly manual = new Map<number, boolean>()
  private chapter = -1
  /** The next render fits the width: measured with every chapter open, see flush. */
  private fitFull = false

  constructor(
    private readonly target: OutlineTarget,
    private readonly state: () => EditorState | null,
    private readonly frames: FrameScheduler = animationFrames,
    private readonly compute: (
      state: EditorState,
      depth: number,
    ) => OutlineEntry[] = outlineEntries,
  ) {}

  /**
   * Heading levels to list (settings „Ebenen in der Gliederung“), applied at once. The titles
   * change, so the width follows them once, as when the outline is shown.
   */
  setDepth(depth: number): void {
    if (depth === this.depth) return
    this.depth = depth
    this.entries = null
    this.fit()
  }

  /** Present on or off: chapters only (chapterView); each Present starts with all of them closed. */
  setChaptersOnly(on: boolean): void {
    if (on === this.chaptersOnly) return
    this.chaptersOnly = on
    this.manual.clear()
    this.chapter = -1
    this.refresh()
  }

  /**
   * A chevron click on a chapter in Present opens or closes it in the outline only. False when
   * `entry` is no chapter or outside Present: the caller then folds the text as usual.
   */
  toggleChapter(entry: OutlineEntry): boolean {
    if (!this.chaptersOnly || !this.entries) return false
    const i = this.entries.findIndex((e) => e.from === entry.from)
    if (i < 0) return false
    this.manual.set(i, !(this.manual.get(i) ?? i === this.chapter))
    this.schedule()
    return true
  }

  setVisible(on: boolean): void {
    if (on === this.visible) return
    this.visible = on
    this.target.setVisible(on)
    this.entries = null
    if (on) this.schedule()
    else this.cancel()
  }

  /** After transactions of the shown tab. */
  update(trs: readonly Transaction[]): void {
    if (!this.visible) return
    if (trs.some((tr) => tr.docChanged || foldsChanged(tr))) this.entries = null
    this.schedule()
  }

  /** The shown state was replaced (tab switch, reload). */
  invalidate(): void {
    this.entries = null
    this.target.recentre()
    if (this.visible) this.schedule()
  }

  /** The width follows the titles once, on the next render. */
  fit(): void {
    this.fitFull = true
    this.target.fitWidth()
    if (this.visible) this.schedule()
  }

  /** Re-render with cached entries (mode or view switch). */
  refresh(): void {
    if (this.visible) this.schedule()
  }

  private schedule(): void {
    if (this.frame !== null) return
    this.frame = this.frames.request(() => this.flush())
  }

  private cancel(): void {
    if (this.frame !== null) this.frames.cancel(this.frame)
    this.frame = null
  }

  private flush(): void {
    this.frame = null
    const state = this.state()
    if (!this.visible || !state) return
    this.entries ??= this.compute(state, this.depth)
    // The agenda a Present starts with has no section open, so no entry is the active one.
    const agenda = state.field(focusAgenda, false) === true
    const active = agenda ? null : activeEntry(this.entries, state.selection.main.head)
    const fitFull = this.fitFull
    this.fitFull = false
    if (!this.chaptersOnly) {
      this.target.render(this.entries, active)
      return
    }
    const now = chapterView(this.entries, active).chapter
    // Another chapter is shown: the chevron choices belonged to the slide before.
    if (now !== this.chapter) this.manual.clear()
    this.chapter = now
    if (fitFull) {
      // The width must hold the sub-chapter titles too, which show once their chapter opens:
      // fitted on the open list first (same frame, never painted), then centred as it is shown.
      const open = new Map(this.entries.map((_, i) => [i, true]))
      const full = chapterView(this.entries, active, open)
      this.target.render(full.entries, full.active)
      this.target.recentre()
    }
    const view = chapterView(this.entries, active, this.manual)
    this.target.render(view.entries, view.active)
  }
}
