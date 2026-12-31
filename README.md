<img src="frontend/public/logo.svg" alt="" width="96" align="right">

# Socrates

Read your PDFs with an AI tutor beside the page. Socrates runs on your own computer: your books, notes and
study progress stay on it, and the AI is free-first (Google Gemini's free tier, with free Groq and a local
Qwen model as backups).

## Download

**[Download Socrates for Windows](https://github.com/08ops/Socrates/releases/latest)**: get
`Socrates-Setup-<version>.exe` under **Assets** and run it. Windows may say "Windows protected your PC" because
the installer isn't signed; click **More info**, then **Run anyway**. Socrates updates itself after that.

For the AI you need a free Gemini key; the welcome tour shows how to get one. Before you start, read the
[Privacy Policy](PRIVACY.md) to see what is sent to Google and other services, and the
[Terms of Use](TERMS.md).

## What it does

- **Welcome tour.** The first time Socrates opens, a short tour shows where things are, explains how the AI
  works (what is sent, the free limits, the backups) and helps add a Gemini key. **Settings > About** shows it
  again, and **Settings > AI models > How it works** opens its AI part.
- **Library.** Add PDFs by dropping them in. Group a course's books into folders, with combined progress
  and one set of notes they share. Search every book at once.
- **Reader.** Contents, highlights, full-text search (this book, its folder or all books), read-aloud,
  and a snip tool for figures and equations.
  - **Questions in the book.** Exercises, problems, review questions, worked examples and questions in the text
    get a small mark beside them (found on your computer, from the page's layout). Click one to **Study** it,
    put it in your **Notes**, or have Socrates **Solve** it; **Study all** saves every question on the page. A
    question takes its parts with it, and the rest of it when it runs onto the next page. Select any words and
    click the bookmark in the bar to save them as a question too.
  - **Pictures in the book.** Pictures, diagrams, charts and tables get a mark beside them too, so there's no
    need to snip them: click one to put it in your **Notes** with its caption ("Figure 2.1: State diagram."),
    have Socrates **Explain** it, ask about it or highlight it. **Add all** puts every picture on the page in your
    notes. Diagrams drawn in pieces are taken whole, labels included.
- **Socrates.** A chat that knows the page you're on. Type `/` for commands:
  `/explain`, `/simplify`, `/define <term>`, `/summarize [pages]`, `/quiz`, `/socratic`,
  `/book`, `/folder` and `/all <question>` (answers cite the book and page), `/study`, `/clear`.
  **Reply** to an answer, or select part of one and click **Reply** beside it, to ask about just that part.
  Summaries, `/processes`, `/highlights` and formula sheets are written in a small card in the corner, so you
  can keep reading; open it when it says it's ready.
  The flag beside an answer reports it as a GitHub issue.
- **Notes.** As many Markdown notes as you like. In the reader, each session gets its own note (named after the
  chapter you're in), and the list button shows your older notes for the book, its folder, or everything. The
  **Notes** page lists every note by date, sorted into folders and books, with search; drag a note onto a folder
  or book to file it there, or use the place button above it. A folder's **Notes** tab shows its own notes and
  its books'. Drag in highlights and snips, resize images, and export to PDF, Word or Markdown. Removing a book
  or folder keeps its notes.
  - Bold, italic, underline, strikethrough and highlights in four colours, from the toolbar or the small menu
    over selected text. A picture can sit on its own line or at the left or right with text beside it (click it);
    PDF and Word exports keep that layout.
  - **Format with AI** lays out the selected part, or the whole note, more readably: headings, bold key terms,
    lists and short paragraphs. The words stay the same: pictures never go to the AI, and a result that drops
    or adds words is refused. One **Undo** puts the note back.
  - **Edit with AI** changes the note the way you say ("simpler", "add an example under each step", "turn this
    into a table"), for the selected part or the whole note, with quick choices for the usual ones. Socrates
    goes through it a section at a time and you watch the text change in place; sections the request doesn't
    touch are left alone, and changed ones are marked in the margin. Then **Keep** or **Undo** (Ctrl+Z also
    takes the whole edit back).
  - **A book's notes, read like the book.** Every note is kept with its book, and the book's line of details
    counts them ("244 pages · 50% · 3 notes"). Click it to open the note (or choose one, when there are
    several): it opens in the reader as pages, with page numbers, its headings as contents, search, highlights,
    reading aloud and Socrates answering about the page you're on. What writes notes stays with the book.
- **Study.** Socrates makes flashcards, quizzes, a glossary and practice for each chapter, shaped by what the
  chapter's pages are: problems for maths, coding tasks for code, cases for medicine and law, translation for
  languages, essay questions for the humanities, and a mix where a chapter mixes them. It allows for lecture
  slides and covers what you highlighted. Study sessions use spaced repetition and, for subjects learned by
  doing, spread practice through the session; Socrates marks each practice answer the way that kind of task
  is marked. Questions you saved from your books come up too, shown as printed, with the book's answer or one
  Socrates writes the first time you ask (and keeps).
- **Progress.** Reading time, pages read, streaks and cards due, for each book, folder and the whole library.
- **On your phone.** The Android and iPhone apps show Socrates from your computer over Wi-Fi once you pair them
  (Settings > Phone). See [mobile/README.md](mobile/README.md).
- **Settings.** A full page (the gear icon) for everything you can tune:
  - **Appearance:** light, dark or system theme, accent colour (or any colour you pick), background tone, reduce motion.
  - **Text:** interface text size, the font for chat and notes, chat and notes text size, line spacing.
  - **Reading:** page style (original, warm, dimmed, dark), zoom, contents panel, side panel width, highlight
    colour, marks beside questions and pictures in books, whether new notes for a book in a folder are filed under the book or
    the folder, read-aloud voice and speed.
  - **Socrates:** answer length, your level, the language to reply in, chapter summary style.
  - **AI models:** keys and models for Gemini, Groq and local Qwen.
  - **Study:** how many flashcards, quiz questions, practice tasks and saved questions a session has, and how big
    new study sets are.
  - **Updates:** the installed app finds new versions, downloads them in the background and installs them with
    **Restart and update** (see "Releasing an update" below).
  - **Feedback:** write a suggestion or a problem report and send it as a GitHub issue (you see it on GitHub
    before it is posted), optionally with app details: version, Windows, which AIs are set up (never keys) and
    recent errors, with your user name taken out of paths.
  - **About:** the version, a button that opens your library folder, the welcome tour, and the privacy
    policy, terms of use and licences.

  Look, text and reading choices are saved on this computer; the rest is saved with your library.

## Run it

You need **Python 3.11+** and **Node.js 22.12+** (or 20.19+); the first run uses Node to build the interface.

```
python start.py            # set up on first run, start, and open in your browser
python start.py --app      # open in its own window; the server stops a while after you close it
python start.py --shortcut # put a Socrates icon on the Desktop and in the Start menu (Windows)
```

The first run creates `backend/.venv`, installs the packages and builds the interface, which takes a few
minutes. After that it starts in seconds. After an update, `start.py` rebuilds what changed and restarts
an older Socrates that is still running.

Other options: `--rebuild` (force a fresh interface build), `--no-browser`, `--dev` (hot reload for
development), `--get-qwen` (download the local model; Ctrl+C pauses and running it again resumes).

## Desktop app (Windows)

Socrates also comes as a normal Windows program: its own window, no browser tab and no terminal, and nothing
else to install. Each person's library lives in `%LOCALAPPDATA%\Socrates`.

- **Installer:** run `Socrates-Setup-<version>.exe`. It installs for your user account (no admin password),
  adds Socrates to the Start menu (and the Desktop if you tick it), and can be removed from Settings > Apps.
  Uninstalling keeps your library.
- **Portable:** unzip `Socrates-<version>-portable.zip` anywhere and run `Socrates\Socrates.exe`.

It needs Microsoft Edge WebView2, which comes with Windows 11 and up-to-date Windows 10. The program isn't
code-signed yet, so Windows may show "Windows protected your PC" the first time: choose **More info > Run anyway**.

To build it yourself (needs Node.js, and Inno Setup 6 for the installer):

```
python desktop/build.py                  # desktop/dist/Socrates-Setup-<version>.exe and the portable zip
python desktop/build.py --no-installer   # just desktop/dist/Socrates/Socrates.exe and the zip
```

The version number is `VERSION` in `desktop/socrates_desktop.py`.

For the Microsoft Store, build the app as above, then `python desktop/build_msix.py` makes
`desktop/dist/Socrates-<version>.msix` (needs the Windows SDK). The package's identity comes from
`desktop/msix/identity.json`, copied from Partner Center (the app > Product management > Product identity); the
Store signs the package, so no certificate is needed. The Store copy doesn't update itself: upload each new
version's `.msix` in Partner Center. Its library is in `%LOCALAPPDATA%\Packages\<the package>\LocalState`.

The phone apps and phone access are described in [mobile/README.md](mobile/README.md).

### Releasing an update

Installed copies check this repository's GitHub Releases when they start (at most every six hours) and from
**Settings > Updates > Check now**. When there's a newer version, they download the installer in the background
(resuming after a lost connection, and checking it against the size and SHA-256 GitHub lists), then offer
**Restart and update**: Socrates closes, the installer runs, and Socrates opens again on the new version.
Libraries are never touched. The portable zip and `start.py` only point to the download page.

1. Raise `VERSION` in `desktop/socrates_desktop.py` (for example `1.0.0` to `1.0.1` for fixes, `1.1.0` for new features).
2. Build: `python desktop/build.py --python backend/.venv/Scripts/python.exe`.
3. On GitHub, **Releases > Draft a new release**. Tag it with the same version and a `v` (`v1.0.1`), write what's new
   (people see it in Settings > Updates), attach `desktop/dist/Socrates-Setup-1.0.1.exe`, and **Publish**.

The repository has to be public for others to download releases. Drafts and pre-releases are ignored, so a
release can be prepared before anyone gets it.

## AI keys

Open **Settings > AI models** in the app, or add the Gemini key in the last step of the welcome tour (it checks
the key with Google first and doesn't keep one Google rejects). Everything there is optional except a Gemini key
for AI features; reading, highlights, notes and search work without any.

- **Gemini** (needed for AI): a free key from <https://aistudio.google.com/apikey>.
- **Groq** (optional backup for text questions): a free key from <https://console.groq.com/keys>.
- **Local Qwen** (optional, unlimited and offline): install [Ollama](https://ollama.com), then download the
  model from Settings or with `python start.py --get-qwen`. The model only runs while Ollama does: a downloaded
  model without Ollama can't answer, and when you're offline the error says so.

When one model runs out of its free quota, the next one answers: deep → everyday → backups → Groq → local Qwen.
Keys can also go in a `.env` file (copy `.env.example`); git ignores it.

## Your data

Everything lives in `data/`: the books, the database (`socrates.db`), images and snips, and
`settings.json`. Back up that folder to keep your library. Git ignores it.

## Troubleshooting

- **A book won't open, or something shows "Something went wrong".** The error is also written to
  `data/socrates-errors.log`. Close the window and start Socrates again, then press Ctrl+Shift+R once.
- **Download managers (IDM) or Edge set to download PDFs.** These are handled: Socrates sends books in a
  form they don't intercept.
- **AI says the quota is used up.** Add a backup in Settings (Groq or local Qwen), or wait for the daily reset.

## Development

```
cd backend && .venv\Scripts\python -m pytest -q         # backend tests
cd frontend && npx tsc -b && npx oxlint && npm run build  # types, lint, build
```

Backend: FastAPI, SQLModel/SQLite, PyMuPDF, google-genai. Frontend: React, Vite, TypeScript, Tailwind,
react-pdf, TipTap.

## Privacy, terms and licence

- [Privacy Policy](PRIVACY.md): no accounts, analytics or tracking; what goes to Gemini, Groq and GitHub, and when.
- [Terms of Use](TERMS.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)
- Socrates' own code is under the [MIT License](LICENSE). The Windows app also contains open-source software
  listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) (made by `desktop/notices.py` at each build).
  One of them, PyMuPDF, is under the AGPL-3.0, so the app as distributed is covered by the AGPL-3.0 as a
  whole; its full source is this repository.
