import { syntaxTree } from '@codemirror/language'
import type { EditorState, Range } from '@codemirror/state'
import { StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'
import { PAGEBREAK_LINE } from './pagebreak'

/**
 * HTML comments are notes for the writer, not for the reader: the PDF drops them (cmarker,
 * checked by pipeline/tests/test-pdf.sh `comments.md`), so Preview and Present hide them too and
 * only the Code view shows them (owner, 2026-12-01). The page break `<!-- pagebreak -->` is no
 * note but an instruction: it keeps its quiet rule „Seitenumbruch“ (preview.ts).
 *
 * Whole lines can only be hidden by a block replace, which CodeMirror accepts from a state field
 * only (not from the preview's view plugin); inline comments inside a paragraph are hidden by
 * the preview plugin itself (preview.ts). The field lives in the preview extensions only
 * (setup.ts viewExtensions), so the Code view never has it.
 */

const hide = Decoration.replace({ block: true })

/** Blocks that hold no `CommentBlock`: their children are never visited. */
const LEAF =
  /^(Paragraph|ATXHeading\d|SetextHeading\d|Table|FencedCode|CodeBlock|HTMLBlock|Frontmatter|LinkReference)$/

const blank = (state: EditorState, n: number): boolean =>
  n >= 1 && n <= state.doc.lines && state.doc.line(n).text.trim() === ''

/**
 * The line ranges of every comment block that is no page break. A top-level comment between
 * two blank lines takes the blank line after it along (the one before, at the note's end), so
 * the text around it keeps a single paragraph gap, as in the PDF.
 */
export function hiddenCommentRanges(state: EditorState): { from: number; to: number }[] {
  const doc = state.doc
  const out: { from: number; to: number }[] = []
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name !== 'CommentBlock') return !LEAF.test(n.name)
      const first = doc.lineAt(n.from)
      const last = doc.lineAt(n.to)
      if (first.number === last.number && PAGEBREAK_LINE.test(first.text)) return false
      let from = first.from
      let to = last.to
      if (n.node.parent?.name === 'Document') {
        if (blank(state, last.number + 1)) {
          to = doc.line(last.number + 1).to
        } else if (blank(state, first.number - 1)) {
          from = doc.line(first.number - 1).from
        }
      }
      // Two comments may claim the same blank line: one range then, never two overlapping.
      const prev = out[out.length - 1]
      if (prev && from <= prev.to + 1) prev.to = Math.max(prev.to, to)
      else out.push({ from, to })
      return false
    },
  })
  return out
}

function build(state: EditorState): DecorationSet {
  const ranges: Range<Decoration>[] = hiddenCommentRanges(state).map((r) =>
    hide.range(r.from, r.to),
  )
  return Decoration.set(ranges)
}

/** Preview and Present: comment blocks hidden; the cursor steps over them (atomic). */
export const hiddenComments: StateField<DecorationSet> = StateField.define<DecorationSet>({
  create: build,
  update(deco, tr) {
    if (tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return build(tr.state)
    return deco
  },
  provide: (f) => [
    EditorView.decorations.from(f),
    EditorView.atomicRanges.of((view) => view.state.field(f)),
  ],
})
