import { Loader2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api } from "../lib/api";
import { closeDoc, openDoc, useOpenDoc, type DocName } from "../lib/docs";

const LINKS: Record<string, DocName> = {
  "PRIVACY.md": "privacy",
  "TERMS.md": "terms",
  LICENSE: "license",
  "THIRD_PARTY_NOTICES.md": "notices",
};

const REPO_FILES = "https://github.com/08ops/Socrates/blob/HEAD/";

/**
 * The notices are long (hundreds of components and their licence texts), too long to lay out as Markdown or
 * one block quickly. The introduction is Markdown, the list a plain table, and each licence text is folded
 * away until opened.
 */
function splitNotices(text: string): { intro: string; rows: string[][]; licences: { title: string; text: string }[] } {
  const list = text.indexOf('\n## Components')
  const after = text.indexOf('\n## Licence texts')
  if (list < 0 || after < 0) return { intro: text, rows: [], licences: [] }
  const rows = text
    .slice(list, after)
    .split('\n')
    .filter((l) => l.startsWith('| ') && !l.startsWith('| Component') && !l.startsWith('| ---'))
    .map((l) => l.slice(2, -2).split(' | '))
  const licences = text
    .slice(after)
    .split(/^### /m)
    .slice(1)
    .map((part) => {
      const nl = part.indexOf('\n')
      return {
        title: part.slice(0, nl).trim(),
        text: part
          .slice(nl)
          .replace(/^`{3,}(text)?$/gm, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim(),
      }
    })
  return { intro: text.slice(0, list), rows, licences }
}

function Notices({ text, markdown }: { text: string; markdown: (md: string) => ReactNode }) {
  const { intro, rows, licences } = useMemo(() => splitNotices(text), [text])
  return (
    <>
      {markdown(intro)}
      <h2>Components</h2>
      <table>
        <thead>
          <tr>
            <th>Component</th>
            <th>Version</th>
            <th>Licence</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, version, licence], i) => (
            <tr key={i}>
              <td>{name}</td>
              <td>{version}</td>
              <td>{licence}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Licence texts</h2>
      <div className="not-prose space-y-1">
        {licences.map((l, i) => (
          <details key={i} className="rounded-md border border-line">
            <summary className="cursor-pointer px-3 py-1.5 text-sm hover:bg-sunken">{l.title}</summary>
            <pre className="overflow-x-auto border-t border-line px-3 py-2 font-mono text-[0.7rem] leading-snug whitespace-pre-wrap">{l.text}</pre>
          </details>
        ))}
      </div>
    </>
  )
}

type Loaded =
  | { name: DocName; title: string; text: string; markdown: boolean }
  | { name: DocName; error: string };

/** The open document, over everything else (even the welcome tour). Links between the documents stay inside. */
export default function DocViewer() {
  const name = useOpenDoc();
  const [doc, setDoc] = useState<Loaded | null>(null);

  useEffect(() => {
    if (!name) return;
    let stale = false;
    api.doc(name).then(
      (d) => !stale && setDoc({ name, ...d }),
      (e: Error) => !stale && setDoc({ name, error: e.message }),
    );
    return () => {
      stale = true;
    };
  }, [name]);

  useEffect(() => {
    if (!name) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeDoc();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [name]);

  if (!name) return null;
  const shown = doc?.name === name ? doc : null;
  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/45 p-4 pt-[max(1rem,5vh)]"
      onClick={closeDoc}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={shown && "title" in shown ? shown.title : "Document"}
        className="relative w-full min-w-0 max-w-3xl rounded-xl border border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="btn-icon absolute top-3 right-3"
          onClick={closeDoc}
          aria-label="Close"
          title="Close (Esc)"
        >
          <X size={16} />
        </button>
        <div className="px-8 py-7">
          {!shown && (
            <div className="flex justify-center py-16 text-muted">
              <Loader2 className="animate-spin" />
            </div>
          )}
          {shown && "error" in shown && (
            <p className="py-10 text-center text-sm text-danger">
              {shown.error}
            </p>
          )}
          {shown && "text" in shown && shown.markdown && (
            <div className="prose prose-sm max-w-none dark:prose-invert prose-headings:font-serif prose-code:before:content-none prose-code:after:content-none prose-table:text-xs">
              {(() => {
                const md = (text: string) => (
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      a: ({ href = "", children }) => {
                        const file = href.replace(/^\.\//, "");
                        const inside = LINKS[file];
                        if (inside)
                          return (
                            <a
                              href={`#${inside}`}
                              onClick={(e) => (
                                e.preventDefault(),
                                openDoc(inside)
                              )}
                            >
                              {children}
                            </a>
                          );
                        // Other files of the project (SECURITY.md, CHANGELOG.md) are read on GitHub.
                        const url = /^[a-z]+:/i.test(href)
                          ? href
                          : REPO_FILES + file;
                        return (
                          <a href={url} target="_blank" rel="noreferrer">
                            {children}
                          </a>
                        );
                      },
                    }}
                  >
                    {text}
                  </ReactMarkdown>
                );
                return name === "notices" ? (
                  <Notices text={shown.text} markdown={md} />
                ) : (
                  md(shown.text)
                );
              })()}
            </div>
          )}
          {shown && "text" in shown && !shown.markdown && (
            <>
              <h1 className="mb-4 font-serif text-2xl">{shown.title}</h1>
              <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap text-ink">
                {shown.text}
              </pre>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
