/**
 * Ready-made note layouts for the notebook. Each one is plain HTML the editor understands
 * (headings, lists, paragraphs), with empty bullets to fill in.
 */
import { escapeHtml } from './markdown'

export interface NoteTemplate {
  id: string
  label: string
  hint: string
  html: (ctx: { book: string; date: string }) => string
}

const empty = '<ul><li><p></p></li></ul>'
const numbered = '<ol><li><p></p></li></ol>'
const meta = (title: string, ctx: { book: string; date: string }) =>
  `<h2>${title}</h2><p><em>${escapeHtml(ctx.book)} · ${escapeHtml(ctx.date)} · pages: </em></p>`

export const TEMPLATES: NoteTemplate[] = [
  {
    id: 'cornell',
    label: 'Cornell notes',
    hint: 'Cues and questions, notes, then a summary in your own words',
    html: (c) =>
      meta('Cornell notes: &lt;topic&gt;', c) +
      `<h3>Cues and questions</h3>${empty}<h3>Notes</h3>${empty}<h3>Summary (in my own words)</h3><p></p>`,
  },
  {
    id: 'outline',
    label: 'Chapter outline',
    hint: 'The big idea, the sections, key terms and open questions',
    html: (c) =>
      meta('Chapter outline: &lt;chapter&gt;', c) +
      `<h3>The big idea</h3><p></p><h3>Sections</h3>${numbered}<h3>Key terms</h3><ul><li><p><strong>Term</strong>: meaning</p></li></ul>` +
      `<h3>Questions I still have</h3>${empty}`,
  },
  {
    id: 'problem',
    label: 'Worked problem',
    hint: 'Know, find, steps, answer, check',
    html: (c) =>
      meta('Worked problem', c) +
      `<h3>Problem</h3><p></p><h3>What I know</h3>${empty}<h3>What I need to find</h3><p></p><h3>Steps</h3>${numbered}` +
      `<h3>Answer</h3><p></p><h3>Check and what I learned</h3><p></p>`,
  },
  {
    id: 'compare',
    label: 'Compare and contrast',
    hint: 'Two ideas side by side',
    html: (c) =>
      meta('Compare: &lt;A&gt; vs &lt;B&gt;', c) +
      `<h3>A in one sentence</h3><p></p><h3>B in one sentence</h3><p></p><h3>Similarities</h3>${empty}` +
      `<h3>Differences</h3>${empty}<h3>When each one applies</h3><p></p>`,
  },
  {
    id: 'vocab',
    label: 'Vocabulary list',
    hint: 'Terms with meanings and page numbers',
    html: (c) =>
      meta('Vocabulary', c) +
      `<ul><li><p><strong>Term</strong>: meaning (p. )</p></li><li><p><strong>Term</strong>: meaning (p. )</p></li></ul>`,
  },
  {
    id: 'revision',
    label: 'Exam revision sheet',
    hint: 'Must-know facts, formulas, common mistakes, practice',
    html: (c) =>
      meta('Revision sheet: &lt;topic&gt;', c) +
      `<h3>Must-know facts</h3>${empty}<h3>Formulas and definitions</h3>${empty}<h3>Common mistakes</h3>${empty}` +
      `<h3>Practice questions</h3>${numbered}<h3>How confident I feel (1 to 5)</h3><p></p>`,
  },
  {
    id: 'reflection',
    label: 'Reading reflection',
    hint: 'For novels, essays and humanities reading',
    html: (c) =>
      meta('Reflection: &lt;chapter&gt;', c) +
      `<h3>What happened / what was argued</h3><p></p><h3>Quotes that stood out</h3><blockquote><p></p></blockquote>` +
      `<h3>Themes and ideas</h3>${empty}<h3>My response</h3><p></p>`,
  },
]

export const renderTemplate = (t: NoteTemplate, book: string) =>
  t.html({ book, date: new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) })
