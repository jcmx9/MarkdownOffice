// @vitest-environment happy-dom
import { foldEffect, foldedRanges, unfoldAll } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusAgenda, focusCompartment, focusExtensions } from '../../../src/renderer/editor/focus'
import {
  activeEntry,
  type OutlineEntry,
  outlineEntries,
} from '../../../src/renderer/editor/outline'
import {
  chapterView,
  foldsChanged,
  jumpToEntry,
  OutlineSync,
  showFirstPage,
  stepSection,
  toggleEntryFold,
} from '../../../src/renderer/editor/outline-actions'
import { lineIsRendered, quietCursor } from '../../../src/renderer/editor/rendered'
import { foldAllSections } from '../../../src/renderer/editor/sections'
import { createState } from '../../../src/renderer/editor/setup'

const DOC = '# A\nalpha text\n## a1\nmore\n# B\nbeta\n'
const parsedState = (doc: string) => createState(doc, '\n', 'preview')

const views: EditorView[] = []
function mkView(doc = DOC): EditorView {
  const parent = document.createElement('div')
  document.body.append(parent)
  const view = new EditorView({ state: createState(doc, '\n', 'preview'), parent })
  views.push(view)
  return view
}
afterEach(() => {
  for (const v of views.splice(0)) {
    v.dom.parentElement?.remove()
    v.destroy()
  }
})
const folds = (view: EditorView) => {
  const out: [number, number][] = []
  foldedRanges(view.state).between(0, view.state.doc.length, (f, t) => {
    out.push([f, t])
  })
  return out
}
const first = (view: EditorView): OutlineEntry => {
  const e = outlineEntries(view.state)[0]
  if (!e) throw new Error('no entry')
  return e
}

describe('toggleEntryFold', () => {
  it('folds an unfolded section and unfolds a folded one; the document is untouched', () => {
    const view = mkView()
    const a = first(view)
    toggleEntryFold(view, a)
    expect(folds(view)).toEqual([[a.fold?.from, a.fold?.to]])
    expect(first(view).folded).toBe(true)
    toggleEntryFold(view, first(view))
    expect(folds(view)).toEqual([])
    expect(view.state.doc.toString()).toBe(DOC)
  })
  it('moves a cursor strictly inside the folded range to the heading end', () => {
    const view = mkView()
    view.dispatch({ selection: { anchor: DOC.indexOf('more') } })
    const a = first(view)
    toggleEntryFold(view, a)
    expect(first(view).folded).toBe(true)
    expect(view.state.selection.main.head).toBe(a.to)
  })
  it('leaves a cursor outside the range alone', () => {
    const view = mkView()
    const pos = DOC.indexOf('beta')
    view.dispatch({ selection: { anchor: pos } })
    toggleEntryFold(view, first(view))
    expect(view.state.selection.main.head).toBe(pos)
  })
  it('is a no-op without a fold range or for a stale range', () => {
    const view = mkView('# A\n# B\n')
    const a = first(view)
    expect(a.fold).toBeNull()
    const spy = vi.spyOn(view, 'dispatch')
    toggleEntryFold(view, a)
    toggleEntryFold(view, { ...a, fold: { from: 3, to: 999 } })
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('toggleEntryFold after the folded section changed', () => {
  const DRIFT = '# A\ntext\n\n# B\nb\n'
  function drifted(): EditorView {
    const view = mkView(DRIFT)
    toggleEntryFold(view, first(view))
    view.dispatch({ changes: { from: DRIFT.indexOf('\n# B'), insert: 'more' } })
    return view
  }
  it('the chevron unfolds the mapped fold in one click', () => {
    const view = drifted()
    expect(folds(view)).toHaveLength(1)
    expect(first(view).folded).toBe(true)
    toggleEntryFold(view, first(view))
    expect(folds(view)).toEqual([])
    expect(first(view).folded).toBe(false)
  })
  it('never stacks a second fold on the same heading', () => {
    const view = drifted()
    toggleEntryFold(view, first(view))
    toggleEntryFold(view, first(view))
    const a = first(view)
    expect(folds(view)).toEqual([[a.fold?.from, a.fold?.to]])
    expect(a.folded).toBe(true)
  })
  it('a stale "unfolded" entry does not add a second fold', () => {
    const view = drifted()
    toggleEntryFold(view, { ...first(view), folded: false })
    expect(folds(view)).toEqual([])
  })
})

describe('stepSection', () => {
  it('skips a heading directly followed by the next one, quietly, both ways', () => {
    const doc = '# A\ntext a\n\n# B\n\n## B1\n\ntext b1\n\n# C\ntext c\n'
    const view = mkView(doc)
    view.dispatch({ selection: { anchor: doc.indexOf('text a') } })
    expect(stepSection(view, 1)).toBe(true)
    expect(view.state.selection.main.head).toBe(doc.indexOf('## B1') + '## B1'.length)
    expect(view.state.field(quietCursor)).toBe(true)
    expect(stepSection(view, 1)).toBe(true)
    expect(view.state.selection.main.head).toBe(doc.indexOf('# C') + '# C'.length)
    expect(stepSection(view, 1)).toBe(false)
    expect(stepSection(view, -1)).toBe(true)
    expect(view.state.selection.main.head).toBe(doc.indexOf('## B1') + '## B1'.length)
  })
})

describe('showFirstPage', () => {
  it('puts a quiet cursor behind the header, wherever it was', () => {
    const doc = '---\ntitle: x\n---\n\n# A\ntext\n# B\nbeta\n'
    const view = mkView(doc)
    view.dispatch({ selection: { anchor: doc.indexOf('beta') } })
    showFirstPage(view)
    expect(view.state.selection.main.head).toBe(doc.indexOf('\n# A'))
    expect(view.state.field(quietCursor)).toBe(true)
  })

  it('with focus on it opens the agenda: no section, though the cursor is on the first heading', () => {
    const doc = '---\ntitle: x\n---\n# A\ntext\n# B\nbeta\n'
    const view = mkView(doc)
    view.dispatch({ effects: focusCompartment.reconfigure(focusExtensions(true)) })
    view.dispatch({ selection: { anchor: doc.indexOf('beta') } })
    showFirstPage(view)
    expect(view.state.selection.main.head).toBe(doc.indexOf('# A'))
    expect(view.state.field(focusAgenda)).toBe(true)
    expect(stepSection(view, 1)).toBe(true)
    expect(view.state.selection.main.head).toBe(doc.indexOf('# A') + '# A'.length)
    expect(view.state.field(focusAgenda)).toBe(false)
  })

  it('starts at the very top without a header', () => {
    const view = mkView()
    view.dispatch({ selection: { anchor: DOC.indexOf('beta') } })
    showFirstPage(view)
    expect(view.state.selection.main.head).toBe(0)
  })
})

describe('jumpToEntry', () => {
  it('puts the cursor at the heading end, focuses the editor and keeps the fold', () => {
    const view = mkView()
    const b = outlineEntries(view.state)[1] as OutlineEntry
    view.dispatch({ effects: foldEffect.of(b.fold as { from: number; to: number }) })
    const focus = vi.spyOn(view, 'focus')
    jumpToEntry(view, outlineEntries(view.state)[1] as OutlineEntry)
    expect(view.state.selection.main.head).toBe(b.to)
    expect(focus).toHaveBeenCalled()
    expect(folds(view)).toEqual([[b.fold?.from, b.fold?.to]])
  })
  it('quiet (Present): cursor moves, no focus, no revealed Markdown until the text gets focus', async () => {
    const view = mkView()
    const b = outlineEntries(view.state)[1] as OutlineEntry
    const focus = vi.spyOn(view, 'focus')
    jumpToEntry(view, b, true)
    expect(view.state.selection.main.head).toBe(b.to)
    expect(focus).not.toHaveBeenCalled()
    expect(view.state.field(quietCursor)).toBe(true)
    const line = view.state.doc.lineAt(b.from)
    expect(lineIsRendered(view.state, line)).toBe(true)
    // A click into the text gives it focus: it edits as usual again.
    focus.mockRestore()
    view.focus()
    await Promise.resolve()
    expect(view.state.field(quietCursor)).toBe(false)
    expect(lineIsRendered(view.state, line)).toBe(false)
    jumpToEntry(view, b, true)
    // A later plain jump (Edit) ends the quiet state at once.
    jumpToEntry(view, b)
    expect(view.state.field(quietCursor)).toBe(false)
    expect(lineIsRendered(view.state, line)).toBe(false)
  })
  it('focus on: every click scrolls the chapter heading of the slide to the top', () => {
    const view = mkView()
    view.dispatch({ effects: focusCompartment.reconfigure(focusExtensions(true)) })
    const spy = vi.spyOn(view, 'dispatch')
    const a1 = (outlineEntries(view.state)[0] as OutlineEntry).children[0] as OutlineEntry
    jumpToEntry(view, a1)
    jumpToEntry(view, a1)
    const targets = spy.mock.calls.map((c) => {
      const effects = [(c[0] as { effects: unknown }).effects].flat() as {
        value: { range?: { from: number } }
      }[]
      return effects.find((e) => e.value?.range)?.value.range?.from
    })
    // Both clicks (also the second, same section) aim at „# A“, not at „## a1“.
    expect(targets).toEqual([0, 0])
  })
  it('ignores an entry beyond the document (stale)', () => {
    const view = mkView()
    const spy = vi.spyOn(view, 'dispatch')
    jumpToEntry(view, { ...first(view), from: 500, to: 503 })
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('sync via the model', () => {
  it('after foldAllSections every entry with a fold is folded; unfoldAll clears them', () => {
    const view = mkView()
    foldAllSections(view)
    const all = outlineEntries(view.state).flatMap((e) => [e, ...e.children])
    for (const e of all) expect(e.folded).toBe(e.fold !== null)
    unfoldAll(view)
    expect(outlineEntries(view.state).every((e) => !e.folded)).toBe(true)
  })
})

describe('foldsChanged', () => {
  it('is true for fold/unfold effects, false for selection-only transactions', () => {
    const view = mkView()
    const a = first(view)
    const sel = view.state.update({ selection: { anchor: 2 } })
    expect(foldsChanged(sel)).toBe(false)
    const fold = view.state.update({
      effects: foldEffect.of(a.fold as { from: number; to: number }),
    })
    expect(foldsChanged(fold)).toBe(true)
  })
})

describe('OutlineSync', () => {
  function setup(doc = DOC) {
    const view = mkView(doc)
    const render = vi.fn<(entries: OutlineEntry[], active: OutlineEntry | null) => void>()
    const setVisible = vi.fn<(on: boolean) => void>()
    const recentre = vi.fn<() => void>()
    const fitWidth = vi.fn<() => void>()
    const frames: (() => void)[] = []
    const compute = vi.fn(outlineEntries)
    const sync = new OutlineSync(
      { render, setVisible, recentre, fitWidth },
      () => view.state,
      {
        request: (cb) => {
          frames.push(cb)
          return frames.length
        },
        cancel: (id) => {
          frames[id - 1] = () => undefined
        },
      },
      compute,
    )
    const flush = () => {
      for (const f of frames.splice(0)) f()
    }
    const dispatch = (spec: Parameters<EditorView['dispatch']>[0]) => {
      const tr = view.state.update(spec)
      view.dispatch(tr)
      sync.update([tr])
    }
    return { view, render, setVisible, recentre, fitWidth, sync, flush, compute, dispatch }
  }

  it('a new depth (settings) recomputes with it, fits the width and renders at once', () => {
    const { sync, render, fitWidth, flush, compute } = setup('# A\n## a1\n### deep\n')
    sync.setVisible(true)
    flush()
    expect(render.mock.calls[0]?.[0][0]?.children[0]?.children).toEqual([])
    sync.setDepth(3)
    flush()
    expect(compute).toHaveBeenLastCalledWith(expect.anything(), 3)
    expect(fitWidth).toHaveBeenCalledTimes(1)
    expect(render.mock.calls[1]?.[0][0]?.children[0]?.children.map((e) => e.text)).toEqual(['deep'])
    sync.setDepth(3)
    flush()
    expect(render).toHaveBeenCalledTimes(2)
  })

  it('does nothing while hidden', () => {
    const { sync, render, compute, flush, dispatch } = setup()
    dispatch({ changes: { from: 0, insert: 'x' } })
    sync.refresh()
    sync.invalidate()
    flush()
    expect(render).not.toHaveBeenCalled()
    expect(compute).not.toHaveBeenCalled()
  })
  it('renders once per frame after becoming visible', () => {
    const { sync, render, setVisible, flush, compute } = setup()
    sync.setVisible(true)
    expect(setVisible).toHaveBeenCalledWith(true)
    sync.refresh()
    sync.refresh()
    flush()
    expect(render).toHaveBeenCalledTimes(1)
    expect(compute).toHaveBeenCalledTimes(1)
    expect(render.mock.calls[0]?.[0].map((e) => e.text)).toEqual(['A', 'B'])
  })
  it('selection-only transactions reuse the cached entries and move the active entry', () => {
    const { sync, render, flush, compute, dispatch, view } = setup()
    sync.setVisible(true)
    flush()
    dispatch({ selection: { anchor: DOC.indexOf('beta') } })
    flush()
    expect(compute).toHaveBeenCalledTimes(1)
    expect(render).toHaveBeenCalledTimes(2)
    const [entries, active] = render.mock.calls[1] ?? []
    expect(active).toBe(activeEntry(entries ?? [], view.state.selection.main.head))
    expect(active?.text).toBe('B')
  })
  it('recomputes after doc changes, fold changes and tab switches', () => {
    const { sync, flush, compute, dispatch, view } = setup()
    sync.setVisible(true)
    flush()
    dispatch({ changes: { from: view.state.doc.length, insert: '# C\n' } })
    flush()
    expect(compute).toHaveBeenCalledTimes(2)
    dispatch({ effects: foldEffect.of(first(view).fold as { from: number; to: number }) })
    flush()
    expect(compute).toHaveBeenCalledTimes(3)
    sync.invalidate()
    flush()
    expect(compute).toHaveBeenCalledTimes(4)
  })
  it('hiding cancels a pending frame', () => {
    const { sync, render, flush, setVisible } = setup()
    sync.setVisible(true)
    sync.setVisible(false)
    expect(setVisible).toHaveBeenLastCalledWith(false)
    flush()
    expect(render).not.toHaveBeenCalled()
  })
  it('a replaced state (tab switch) centres the list again', () => {
    const { sync, recentre } = setup()
    sync.invalidate()
    expect(recentre).toHaveBeenCalledTimes(1)
  })

  describe('chapters only (Present)', () => {
    const DOC2 = '# A\nalpha\n## a1\nmore\n# B\nbeta\n## b1\nlast\n'
    const last = (render: ReturnType<typeof setup>['render']) => {
      const call = render.mock.calls.at(-1)
      if (!call) throw new Error('not rendered')
      return { folded: call[0].map((e) => e.folded), active: call[1]?.text ?? null }
    }

    it('closes every chapter but the one shown and follows the cursor', () => {
      const { sync, render, flush, dispatch } = setup(DOC2)
      sync.setChaptersOnly(true)
      sync.setVisible(true)
      flush()
      expect(last(render)).toEqual({ folded: [false, true], active: 'A' })
      dispatch({ selection: { anchor: DOC2.indexOf('last') } })
      flush()
      expect(last(render)).toEqual({ folded: [true, false], active: 'b1' })
    })

    it('the agenda has no active entry: every chapter is closed', () => {
      const { view, sync, render, flush } = setup(DOC2)
      view.dispatch({ effects: focusCompartment.reconfigure(focusExtensions(true)) })
      showFirstPage(view)
      sync.setChaptersOnly(true)
      sync.setVisible(true)
      flush()
      expect(last(render)).toEqual({ folded: [true, true], active: null })
    })

    it('a chevron opens a chapter in the outline only, until another chapter is shown', () => {
      const { view, sync, render, flush, dispatch } = setup(DOC2)
      sync.setChaptersOnly(true)
      sync.setVisible(true)
      flush()
      const b = render.mock.calls.at(-1)?.[0][1] as OutlineEntry
      expect(sync.toggleChapter(b)).toBe(true)
      flush()
      expect(last(render).folded).toEqual([false, false])
      expect(folds(view)).toEqual([])
      dispatch({ selection: { anchor: DOC2.indexOf('beta') } })
      flush()
      expect(last(render).folded).toEqual([true, false])
    })

    it('a sub-entry or Edit is not handled: the caller folds the text', () => {
      const { sync, flush } = setup(DOC2)
      sync.setVisible(true)
      flush()
      const a = outlineEntries(parsedState(DOC2))[0] as OutlineEntry
      expect(sync.toggleChapter(a)).toBe(false)
      sync.setChaptersOnly(true)
      flush()
      expect(sync.toggleChapter(a.children[0] as OutlineEntry)).toBe(false)
    })

    it('fits the width on the open list, then centres and shows the closed one', () => {
      const { sync, render, recentre, flush } = setup(DOC2)
      sync.setChaptersOnly(true)
      sync.setVisible(true)
      sync.fit()
      flush()
      expect(render).toHaveBeenCalledTimes(2)
      expect(render.mock.calls[0]?.[0].map((e) => e.folded)).toEqual([false, false])
      expect(recentre).toHaveBeenCalledTimes(1)
      expect(last(render).folded).toEqual([false, true])
    })

    it('Edit shows the text folds again', () => {
      const { sync, render, flush } = setup(DOC2)
      sync.setChaptersOnly(true)
      sync.setVisible(true)
      flush()
      sync.setChaptersOnly(false)
      flush()
      expect(last(render).folded).toEqual([false, false])
    })
  })
})

describe('chapterView', () => {
  it('maps an active chapter to its copy and leaves the entries untouched', () => {
    const entries = outlineEntries(parsedState('# A\nx\n# B\ny\n'))
    const view = chapterView(entries, entries[1] ?? null)
    expect(view.chapter).toBe(1)
    expect(view.active).toBe(view.entries[1])
    expect(view.entries.map((e) => e.folded)).toEqual([true, false])
    expect(entries.map((e) => e.folded)).toEqual([false, false])
  })
})
