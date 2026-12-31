# Microsoft Store listing

Text for Partner Center (the app > Store listings > English). Keep it in step with the app.

## Description

Socrates is a PDF reader with an AI tutor beside the page. Open your textbooks and course notes and ask about
the page you're on: Socrates explains, simplifies, defines terms, quizzes you or leads a Socratic dialogue,
and cites the pages it used.

It helps you study, too: notes with formulas, highlights and snips; flashcards, quizzes and practice made for
your kind of course, with spaced repetition; and reading time, streaks and cards due.

Your books, notes and progress stay on your computer. There are no accounts, ads or tracking.

AI-generated content: answers, summaries, flashcards, quizzes and note formatting are written by generative
AI (Google Gemini, with Groq or a local Qwen model as backups), and can be wrong, so check important facts
against your books. The AI needs a free Google Gemini API key; the welcome tour shows how to get one. What you
ask, and the pages needed to answer it, are sent to the AI service that answers. To report an answer or
summary that is wrong or inappropriate, use the flag beside it.

## Short description

Read your PDFs with an AI tutor beside the page.

## Product features

- Ask about the page you're on, a passage you select, or a figure or equation you snip
- Explain, simplify, define, summarize, quiz and Socratic dialogue
- Search a book, a folder of books or your whole library, with answers that cite the page
- Reply to an answer, or to the part of it you select
- Notes with formulas, highlights and pictures, exported to PDF, Word or Markdown
- Format with AI lays out a note without changing its words
- Flashcards, quizzes, a glossary and practice for your course, with spaced repetition
- Highlights, full-text search, read-aloud and a snip tool
- Reading time, pages read, streaks and cards due
- Read and study on your Android phone over Wi-Fi, paired with a code
- Your library stays on your computer: no account, ads or tracking

## Search terms

PDF reader, AI tutor, study, flashcards, textbook, notes, Gemini

## Other fields

- Category: Education.
- Privacy policy URL: https://github.com/08ops/Socrates/blob/HEAD/PRIVACY.md
- Website: https://github.com/08ops/Socrates
- Support contact: https://github.com/08ops/Socrates/issues
- Generative AI: tick "This product incorporates generative AI features" (Store policy 11.16).
- Licence terms (Additional license terms): "Socrates' own code is under the MIT License. The app includes
  PyMuPDF, under the GNU AGPL-3.0, so the app as distributed is covered by the AGPL-3.0 as a whole. Source code
  and all notices: https://github.com/08ops/Socrates (THIRD_PARTY_NOTICES.md)."

## Restricted capability (runFullTrust)

Socrates Study is a desktop (Win32) application, not a UWP app. It is written in Python, bundled with
PyInstaller, shows its interface in a Microsoft Edge WebView2 window, and is packaged as MSIX for the Store.
Like other desktop apps packaged as MSIX, it needs runFullTrust to run as a normal desktop process. It:

- starts its own local web server on 127.0.0.1 (one fixed port, reachable only from this computer), which its
  WebView2 window talks to;
- only if the user turns on Settings > Phone (off by default): also serves the same interface on the local
  network (port 48766) to phones the user has paired with a one-time code, and answers discovery requests from
  the Socrates Android app on UDP port 48767; turning it off stops both;
- opens the PDF files the user chooses to add, and saves exported notes where the user picks in the Save
  dialog;
- keeps the user's library (books, notes, settings) in the package's LocalState folder;
- reads text aloud with the Windows speech voices.

It installs no drivers or services, doesn't start with Windows, doesn't need administrator rights and changes
no system settings. Its source code is public: https://github.com/08ops/Socrates

## Notes for certification

The reader, library, notes, highlights, search and study progress work without an AI key. The AI features
ask for a free Google Gemini API key (https://aistudio.google.com/apikey) the first time they are used; paste
it in the window that opens, or in Settings > AI models.
