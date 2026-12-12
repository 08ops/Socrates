# Privacy Policy

Effective 12 December 2026.

Socrates is a free app that runs on your own computer. It has no accounts, no ads, no analytics and no
tracking. The people who make Socrates receive nothing from it: not your books, notes, questions, keys or
usage. Your data only leaves your computer when you use a feature that needs an online service, and then it
goes straight from your computer to that service.

## What stays on your computer

Everything you put in Socrates is kept in its library folder. In the Windows app that is
`%LOCALAPPDATA%\Socrates` (Windows keeps the Microsoft Store copy's inside `%LOCALAPPDATA%\Packages`), and
**Settings › About** shows it and opens it:

- copies of the PDF books you add, and their cover pictures;
- your notes, highlights, snips (pictures cut from pages), chats with Socrates, flashcards, quizzes, chapter
  summaries and reading activity (time and pages read per day);
- your settings, including any Gemini and Groq keys you add. Keys are saved as plain text in `settings.json`,
  so anyone who can open your Windows account can read them;
- logs of errors, so a problem can be traced. They stay on your computer unless you share them yourself.

The app talks to its own built-in server at `127.0.0.1`, which only your computer can reach.

## What leaves your computer, and when

### AI answers: Google Gemini and Groq

Socrates has no AI of its own. When you ask Socrates something, summarise a chapter, make study cards, have
an answer marked or use **Format with AI**, it sends what the AI needs to the service that answers:

- your question or command, and the passage you selected;
- the text of the surrounding pages, or of the chapter being summarised or studied;
- the book's and chapter's titles, and the recent messages of the chat;
- for snips and scanned pages, the pictures (Gemini only);
- for questions across books, passages found in your other books;
- for **Format with AI**, the text of the note or the part you selected (pictures are never sent).

Which service gets it:

- **Google Gemini** answers by default, using the key you add. Your data is handled under Google's terms and
  privacy policy. With a free key, Google may use what you send, and the answers, to improve its products,
  and people at Google may read it. Don't send anything private or confidential with a free key. See the
  [Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms) and
  [Google's Privacy Policy](https://policies.google.com/privacy).
- **Groq** answers text questions if you add a Groq key, when Gemini can't. Your data is handled under
  [Groq's privacy policy](https://groq.com/privacy-policy).
- **Local Qwen** answers on your own computer through Ollama if you set it up. Nothing is sent anywhere.

Each service sees your internet address, like any website you visit. Socrates sends your key only to the
service it belongs to.

### Updates: GitHub

The installed app asks GitHub whether a new version exists when it starts (at most every six hours), and
downloads it from GitHub when one does. GitHub sees your internet address and the app's version, and nothing
else. You can turn this off in **Settings › Updates**. See
[GitHub's Privacy Statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).
The copy from the Microsoft Store doesn't do this: the Store updates it, under
[Microsoft's Privacy Statement](https://privacy.microsoft.com/privacystatement).

### Only when you ask

- **Downloading the local model** (Settings › AI models) fetches it from Ollama's model library.
- **Feedback** (Settings › Feedback) opens a GitHub page in your browser with your report filled in. Nothing
  is sent until you submit it there, and **GitHub issues are public**, under your GitHub account. The optional
  app details are shown to you first; they never include keys, and your Windows user name is taken out of them.
- **Reporting an answer or summary** (the flag beside it) works the same way: a GitHub page opens with the
  AI's text filled in, and nothing is sent until you submit it.
- **Read-aloud** uses the Windows voice you pick. Voices whose names end in "Online" are read through
  Microsoft's online speech service, which receives the text read aloud; other voices work offline.
- **Links** (for example to get a key) open in your web browser.

The app's window is Microsoft Edge WebView2, part of Windows. Microsoft's diagnostic data for it follows your
Windows privacy settings.

## Deleting your data

Remove a book, note or highlight in the app, or `/clear` a chat. To remove everything, uninstall Socrates
and then delete the library folder. Uninstalling leaves the folder in place on purpose, so reinstalling
doesn't lose your library. Uninstalling the Microsoft Store copy is different: Windows deletes its library
with it. What you already sent to Google or Groq is kept according to their policies.

## Children

Socrates doesn't collect personal information from anyone. Google and Groq set their own age requirements
for their services.

## Changes

Changes to this policy come with new versions of Socrates and are listed in [CHANGELOG.md](CHANGELOG.md). The
effective date at the top shows when it last changed.

## Questions

Ask in [GitHub Issues](https://github.com/08ops/Socrates/issues) (public), or report a security problem
privately as described in [SECURITY.md](SECURITY.md).
