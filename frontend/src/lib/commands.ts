import type { Folder, Mode } from './api'

/** A slash command in Socrates' chat, like /summarize or /define osmosis. */
export interface Command {
  name: string // typed after the slash
  does: string // a few words for the menu
  mode?: Mode // what it asks Socrates to do
  arg?: { label: string; required: boolean } // what can follow it, e.g. "/define <term>"
  session?: 'socratic' | 'quiz' // plain replies keep going in this mode until it's ended
  action?: 'clear' | 'study' | 'formulas' | 'highlights' | 'processes' | 'summarize' // done here rather than asked
}

export function commandsFor(
  folder: Folder | null,
  canStudy: boolean,
  canFormulas = false,
  canHighlights = false,
  canProcesses = false,
  canSummarize = false,
  inNotes = false,
): Command[] {
  // On the notes page questions are about the note showing, and what makes notes is left out.
  if (inNotes)
    return [
      { name: 'explain', mode: 'explain', does: 'Explain this note or selection' },
      { name: 'simplify', mode: 'simplify', does: 'Explain it simply' },
      { name: 'define', mode: 'define', does: 'Define a term', arg: { label: 'term', required: true } },
      { name: 'quiz', mode: 'quiz', does: 'Quiz me on this note', session: 'quiz' },
      { name: 'socratic', mode: 'socratic', does: 'Teach me with questions', session: 'socratic' },
      { name: 'book', mode: 'book', does: 'Answer from the whole book', arg: { label: 'question', required: true } },
      ...(folder
        ? [{ name: 'folder', mode: 'folder' as const, does: `Answer from “${folder.name}”`, arg: { label: 'question', required: true } }]
        : []),
      { name: 'all', mode: 'library', does: 'Answer from all your books', arg: { label: 'question', required: true } },
      ...(canStudy ? [{ name: 'study', action: 'study' as const, does: 'Open the study page' }] : []),
      { name: 'clear', action: 'clear', does: 'Start a new conversation' },
    ]
  return [
    { name: 'explain', mode: 'explain', does: 'Explain this page or selection' },
    { name: 'simplify', mode: 'simplify', does: 'Explain it simply' },
    { name: 'define', mode: 'define', does: 'Define a term', arg: { label: 'term', required: true } },
    canSummarize
      ? { name: 'summarize', action: 'summarize' as const, does: 'Summarize this chapter into a note', arg: { label: 'pages', required: false } }
      : { name: 'summarize', mode: 'summarize' as const, does: 'Summarize this chapter', arg: { label: 'pages', required: false } },
    { name: 'quiz', mode: 'quiz', does: 'Quiz me on this chapter', session: 'quiz' },
    { name: 'answers', mode: 'answers', does: 'Answer every question in this chapter', arg: { label: 'pages', required: false } },
    { name: 'process', mode: 'process', does: 'Steps and an example for the process here', arg: { label: 'which', required: false } },
    { name: 'socratic', mode: 'socratic', does: 'Teach me with questions', session: 'socratic' },
    { name: 'book', mode: 'book', does: 'Answer from the whole book', arg: { label: 'question', required: true } },
    ...(folder
      ? [{ name: 'folder', mode: 'folder' as const, does: `Answer from “${folder.name}”`, arg: { label: 'question', required: true } }]
      : []),
    { name: 'all', mode: 'library', does: 'Answer from all your books', arg: { label: 'question', required: true } },
    ...(canFormulas ? [{ name: 'formulas', action: 'formulas' as const, does: 'Make a formula sheet' }] : []),
    ...(canHighlights ? [{ name: 'highlights', action: 'highlights' as const, does: 'Write my highlights into my notes' }] : []),
    ...(canProcesses ? [{ name: 'processes', action: 'processes' as const, does: 'Steps and worked examples into my notes' }] : []),
    ...(canStudy ? [{ name: 'study', action: 'study' as const, does: 'Open the study page' }] : []),
    { name: 'clear', action: 'clear', does: 'Start a new conversation' },
  ]
}

/** "/define osmosis" → { name: "define", command, rest: "osmosis" }; null when the text isn't a command. */
export function parseCommand(text: string, commands: Command[]) {
  const m = /^\/(\w*)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!m) return null
  const name = m[1].toLowerCase()
  return { name, command: commands.find((c) => c.name === name) ?? null, rest: (m[2] ?? '').trim() }
}

/** The command a message was sent with (shown on it), or null for a plain question. */
export const COMMAND_OF: Partial<Record<Mode, string>> = {
  explain: 'explain',
  simplify: 'simplify',
  define: 'define',
  summarize: 'summarize',
  quiz: 'quiz',
  answers: 'answers',
  process: 'process',
  socratic: 'socratic',
  book: 'book',
  folder: 'folder',
  library: 'all',
}

/** How an answer is credited in notes, e.g. "Socrates (Summary), …". */
export const MODE_NAMES: Record<Mode, string> = {
  ask: 'Ask',
  explain: 'Explain',
  simplify: 'Simplify',
  define: 'Define',
  summarize: 'Summary',
  quiz: 'Quiz',
  answers: 'Answers',
  process: 'Process',
  socratic: 'Socratic',
  book: 'Whole book',
  folder: 'Folder',
  library: 'All books',
}
