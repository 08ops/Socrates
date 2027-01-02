/**
 * What each page's guide points at and says (components/Guide.tsx, lib/guide.ts). Steps whose thing isn't on the
 * page (no folders yet, a scanned book) are left out when the guide opens.
 */
import type { GuideStep } from '../lib/guide'

const b = (name: string) => <strong className="font-semibold text-ink">{name}</strong>

export const LIBRARY_GUIDE: GuideStep[] = [
  {
    target: 'add-book',
    title: 'Add a book',
    body: (
      <>
        Drop PDFs or PowerPoint slides anywhere in the window, or click here to choose them. Each one is copied into your library on this
        computer.
      </>
    ),
  },
  {
    target: 'connect-gemini',
    title: 'Connect Gemini',
    body: <>A free key from Google lets Socrates answer your questions. It takes about a minute.</>,
  },
  {
    target: 'reading-now',
    title: 'Pick up where you left off',
    body: (
      <>
        The book you opened last. {b('Continue')} opens it at your page; the line shows how far you've read.
      </>
    ),
  },
  {
    target: 'book',
    title: 'Your books',
    body: (
      <>
        Click a cover to read it. The {b('⋯')} in its corner moves it into a folder or removes it, and you can drag a cover onto a folder.
      </>
    ),
  },
  {
    target: 'book-notes',
    title: "A book's notes",
    body: <>Opens the book's notes, laid out like a book. With more than one, pick which from the list.</>,
  },
  {
    target: 'folder',
    title: 'Folders',
    body: <>A course in one place: its books in reading order, notes they share, combined progress and one study page.</>,
  },
  {
    target: 'new-folder',
    title: 'Make a folder',
    body: <>One folder per course keeps its books, notes and study together.</>,
  },
  {
    target: 'search',
    title: 'Search everything',
    body: <>Finds words in all your books at once. Socrates can answer from what it finds.</>,
  },
  {
    target: 'plan-today',
    title: "Today's plan",
    body: <>The sessions on your timetable for today. Click one to open its book.</>,
  },
  {
    target: 'nav-study',
    title: 'Study',
    body: <>Flashcards, quizzes and practice questions made from your chapters, and the questions you saved from your books.</>,
  },
  {
    target: 'nav-notes',
    title: 'Notes',
    body: <>Every note you've written, sorted by folder and book.</>,
  },
  {
    target: 'nav-plan',
    title: 'Plan',
    body: <>A weekly timetable for reading and reviews, and goals to finish a book by a date.</>,
  },
  {
    target: 'connect-phone',
    title: 'Read on your phone',
    body: <>Scan the code with your phone's camera to open your library there, on the same Wi-Fi.</>,
  },
  {
    target: 'settings',
    title: 'Settings',
    body: <>AI models and keys, how pages look, reading aloud and updates.</>,
  },
  {
    target: 'help',
    title: 'Show me around',
    body: <>Each page has a guide like this one. Click here to see it again.</>,
  },
]

/** A line of the book's text near the middle of the window, long enough to select a few words of. */
function lineToSelect(): Element | null {
  const page = document.querySelector('[data-guide="page"]')?.getBoundingClientRect()
  if (!page) return null
  const middle = page.top + page.height * 0.45
  let best: Element | null = null
  let bestDistance = Infinity
  for (const span of document.querySelectorAll('.textLayer span')) {
    if ((span.textContent ?? '').trim().length < 24) continue
    const r = span.getBoundingClientRect()
    if (r.width < 80 || r.top < page.top + 40 || r.bottom > page.bottom - 40 || r.left < page.left || r.right > page.right) continue
    const d = Math.abs(r.top + r.height / 2 - middle)
    if (d < bestDistance) [best, bestDistance] = [span, d]
  }
  return best
}

export const READER_GUIDE: GuideStep[] = [
  {
    target: lineToSelect,
    title: 'Select some text',
    body: <>Drag across a few words on this line.</>,
    until: 'selection-bar',
  },
  {
    target: 'selection-bar',
    title: 'Ask about it',
    body: (
      <>
        {b('Explain')}, {b('Simplify')}, {b('Socratic')} (it teaches with questions), {b('Define')}, {b('Process')} or {b('Ask')}: Socrates
        answers in the panel. The dots highlight it in a colour; the last icons put it in your study sets or your notes. Try one.
      </>
    ),
    keys: ['H highlight', '1–4 colour'],
    untilGone: true,
    follows: true,
  },
  {
    target: 'chat',
    title: 'Ask Socrates',
    body: (
      <>
        Type a question about the page you're on. Start with {b('/')} for commands like /summarize, /quiz, /process and /answers. Page
        numbers in answers open that page.
      </>
    ),
  },
  {
    target: 'snip',
    title: 'Snip a picture',
    body: <>Then drag over a figure, table or equation (or click a picture) to ask about it, highlight it or put it in your notes. Scanned pages work this way too.</>,
    keys: ['S'],
  },
  {
    target: 'question-mark',
    title: 'Questions in the book',
    body: <>Exercises are marked. Click one to have it solved, put it in your notes, or add it to your study sets.</>,
    onScreen: true,
  },
  {
    target: 'figure-mark',
    title: 'Pictures in the book',
    body: <>Figures are marked too. Click one to add it to your notes or ask about it, no snipping needed.</>,
    onScreen: true,
  },
  {
    target: 'table-mark',
    title: 'Tables in the book',
    body: <>Tables are marked too. Click one to highlight it, ask about it, copy it, or put it in your notes as a table you can edit.</>,
    onScreen: true,
  },
  {
    target: 'outline',
    title: 'Contents, highlights, search',
    body: <>The chapters (jump to one, or summarize it), every highlight you've made, and search in this book.</>,
  },
  {
    target: 'page-number',
    title: 'Go to a page',
    body: <>Type a page number and press Enter. The red line under this bar is how far through the book you are.</>,
  },
  {
    target: 'tab-notes',
    title: 'Your notes',
    body: <>Open Notes. Each reading session starts a note; answers, highlights and pictures can go straight in.</>,
    until: 'notes-expand',
  },
  {
    target: 'notes-expand',
    title: 'Expand the note',
    body: <>Widens the note over the book to write in; click again to go back to the page.</>,
    follows: true,
  },
  {
    target: 'read-aloud',
    title: 'Listen',
    body: <>Reads the book aloud from this page.</>,
  },
  {
    target: 'study',
    title: 'Study this course',
    body: <>Cards, quizzes and practice made from the chapters you've read.</>,
  },
  {
    target: 'panel',
    title: 'Hide the panel',
    body: <>Gives the page the whole window. Click again to bring Socrates back.</>,
  },
  {
    target: 'help',
    title: 'Any time',
    body: <>This shows the guide again.</>,
  },
]

export const STUDY_GUIDE: GuideStep[] = [
  {
    target: 'course-card',
    title: 'A study page for each course',
    body: <>Every book and folder has one. It shows what's due today; open it to study or make study sets.</>,
  },
  {
    target: 'help',
    title: 'More on each page',
    body: <>A course's study page has its own guide here.</>,
  },
]

export const COURSE_GUIDE: GuideStep[] = [
  {
    target: 'start-session',
    title: "Today's session",
    body: <>A mix of what's due: cards, quiz questions and saved questions. It stays short because cards you know come back less often.</>,
  },
  {
    target: 'study-modes',
    title: 'Or one kind at a time',
    body: <>Flashcards, a quiz, practice in your own words (Socrates marks it), the questions you saved from the book, or the glossary.</>,
  },
  {
    target: 'mastery',
    title: 'Mastery',
    body: <>How much of the course you know well. It grows as you keep getting cards right.</>,
  },
  {
    target: 'make-set',
    title: 'Make a study set',
    body: <>Turns a chapter into cards, a quiz and practice. Socrates picks what kind suits the material.</>,
  },
]

export const NOTES_GUIDE: GuideStep[] = [
  {
    target: 'notes-places',
    title: 'By folder and book',
    body: <>Your notes sorted by where they belong. Drag a note onto a folder or book to move it.</>,
  },
  {
    target: 'notes-search',
    title: 'Search your notes',
    body: <>Finds words in every note here.</>,
  },
  {
    target: 'notes-new',
    title: 'New note',
    body: <>Starts a blank note in the place you're looking at.</>,
  },
  {
    target: 'note-ai',
    title: 'Edit with AI',
    body: <>Say what to change (shorter, add examples, fix the headings) and watch the note change. Select part of it first to change only that.</>,
  },
  {
    target: 'note-format',
    title: 'Format with AI',
    body: <>Tidies a messy note into headings, lists and tables.</>,
  },
]

export const PLAN_GUIDE: GuideStep[] = [
  {
    target: 'plan-week',
    title: 'Your week',
    body: <>Click an empty time on a day to add a session there, or click a session to change it.</>,
  },
  {
    target: 'add-session',
    title: 'Add a session',
    body: <>A time to read a book or review, every week.</>,
  },
  {
    target: 'add-goal',
    title: 'Goals',
    body: <>Finish a book by a date: Socrates works out how many pages each session needs.</>,
  },
]
