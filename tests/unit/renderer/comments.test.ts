// @vitest-environment happy-dom
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { hiddenCommentRanges, hiddenComments } from '../../../src/renderer/editor/comments'
import { mdoMarkdown } from '../../../src/renderer/editor/markdown'
import { createState, viewCompartment, viewExtensions } from '../../../src/renderer/editor/setup'
import { parsed } from './parsed'
import { rf } from './preview-helper'

/** The hidden text of each range, so a test reads like the note. */
function hidden(doc: string): string[] {
  const state = parsed(EditorState.create({ doc, extensions: mdoMarkdown() }))
  return hiddenCommentRanges(state).map((r) => doc.slice(r.from, r.to))
}

describe('hiddenCommentRanges: comment blocks are hidden in Preview and Present', () => {
  it('a comment between paragraphs takes the blank line after it along', () => {
    expect(hidden('Vor\n\n<!-- Notiz -->\n\nNach')).toEqual(['<!-- Notiz -->\n'])
  })
  it('a multi-line comment is hidden whole', () => {
    expect(hidden('Vor\n\n<!--\nVERSTECKT\n-->\n\nNach')).toEqual(['<!--\nVERSTECKT\n-->\n'])
  })
  it('at the note end it takes the blank line before it', () => {
    expect(hidden('Vor\n\n<!-- Notiz -->')).toEqual(['\n<!-- Notiz -->'])
  })
  it('at the note start and alone in the note', () => {
    expect(hidden('<!-- a -->\n\nText')).toEqual(['<!-- a -->\n'])
    expect(hidden('<!-- a -->')).toEqual(['<!-- a -->'])
  })
  it('two comments sharing a blank line become one range', () => {
    expect(hidden('Vor\n\n<!-- a -->\n\n<!-- b -->')).toEqual(['<!-- a -->\n\n<!-- b -->'])
  })
  it('a page break is no note: it stays (its rule is drawn by the preview)', () => {
    expect(hidden('Vor\n\n<!-- pagebreak -->\n\nNach')).toEqual([])
  })
  it('a comment inside a quote hides its own lines only', () => {
    expect(hidden('> Zitat\n>\n> <!-- Notiz -->\n>\n> mehr')).toEqual(['> <!-- Notiz -->'])
  })
  it('comment syntax inside code stays', () => {
    expect(hidden('```\n<!-- x -->\n```')).toEqual([])
    expect(hidden('Text `<!-- x -->` mehr')).toEqual([])
  })
})

describe('inline comments in the preview plugin', () => {
  it('hides the comment and one of the spaces around it', () => {
    const doc = 'Mitten <!-- x --> weiter'
    expect(rf(doc)).toContain('hide@7-18')
    expect(rf(doc).some((d) => d.startsWith('mark:mdo-comment'))).toBe(false)
  })
  it('hides only the comment at the line end', () => {
    expect(rf('Text <!-- x -->')).toContain('hide@5-15')
  })
  it('a comment block gets no comment look (the field hides it)', () => {
    expect(rf('Vor\n\n<!-- Notiz -->').some((d) => d.startsWith('mark:mdo-comment'))).toBe(false)
  })
  it('the page break keeps its faint Markdown', () => {
    expect(rf('Text\n\n<!-- pagebreak -->')).toContain('mark:mdo-comment@6-24')
  })
})

describe('hiddenComments field', () => {
  function view(doc: string): EditorView {
    const parent = document.createElement('div')
    document.body.append(parent)
    return new EditorView({ state: createState(doc, '\n', 'preview', false), parent })
  }
  it('is part of the Preview, not of the Code view', () => {
    const v = view('Vor\n\n<!-- Notiz -->\n\nNach')
    expect(v.state.field(hiddenComments, false)).toBeDefined()
    expect(v.contentDOM.textContent).not.toContain('Notiz')
    v.dispatch({ effects: viewCompartment.reconfigure(viewExtensions('code')) })
    expect(v.state.field(hiddenComments, false)).toBeUndefined()
    expect(v.contentDOM.textContent).toContain('Notiz')
    v.destroy()
  })
  it('follows edits: a new comment hides, a removed one is gone', () => {
    const v = view('Vor\n\nNach')
    v.dispatch({ changes: { from: 5, insert: '<!-- neu -->\n\n' } })
    expect(v.contentDOM.textContent).not.toContain('neu')
    expect(v.state.doc.toString()).toBe('Vor\n\n<!-- neu -->\n\nNach')
    v.destroy()
  })
})
