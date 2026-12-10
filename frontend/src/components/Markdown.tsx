import 'katex/dist/katex.min.css'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { Source } from '../lib/api'
import { linkSources } from '../lib/sources'

/** remark-math only understands $...$ and $$...$$; models sometimes use \( \) and \[ \]. */
const normalizeMath = (s: string) =>
  s.replace(/\\\[([\s\S]+?)\\\]/g, (_m, x: string) => `$$${x}$$`).replace(/\\\(([\s\S]+?)\\\)/g, (_m, x: string) => `$${x}$`)

/** "(p. 12)" and "pp. 12–14" become links that jump to the page (only outside code and maths). */
const linkPages = (s: string) =>
  s
    .split(/(```[\s\S]*?```|`[^`]*`|\$\$[\s\S]*?\$\$|\$[^$\n]*\$)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\b(pp?\.)\s?(\d{1,4})/g, (_m, p: string, n: string) => `[${p} ${n}](#page-${n})`)))
    .join('')

/**
 * With `onPage`, "p. 12" jumps to that page. With `sources` (an answer drawn from several books),
 * citations like [B1 p. 12] become chips that open that book at that page instead.
 */
export default function Markdown({
  text,
  onPage,
  sources,
  onSource,
}: {
  text: string
  onPage?: (page: number) => void
  sources?: Source[]
  onSource?: (bookId: number, page: number) => void
}) {
  const math = normalizeMath(text)
  const many = !!sources?.length && !!onSource
  const source = many ? linkSources(math, sources) : onPage ? linkPages(math) : math
  return (
    <div className="prose-socrates">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={
          onPage || many
            ? {
                a: ({ href, children }) =>
                  href?.startsWith('#page-') && onPage ? (
                    <button className="font-medium text-accent underline-offset-2 hover:underline" onClick={() => onPage(Number(href.slice(6)))}>
                      {children}
                    </button>
                  ) : href?.startsWith('#src-') && onSource ? (
                    <button
                      className="mx-0.5 inline rounded bg-accent-soft px-1.5 py-px align-baseline text-[0.85em] font-medium whitespace-nowrap text-accent hover:underline"
                      onClick={() => {
                        const [bookId, page] = href.slice(5).split('-').map(Number)
                        onSource(bookId, page)
                      }}
                      title="Open this page"
                    >
                      {children}
                    </button>
                  ) : (
                    <a href={href} target="_blank" rel="noreferrer">
                      {children}
                    </a>
                  ),
              }
            : undefined
        }
      >
        {source}
      </ReactMarkdown>
    </div>
  )
}
