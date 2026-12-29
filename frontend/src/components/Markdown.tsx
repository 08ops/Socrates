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

/** "(p. 12)" and "pp. 12–14" become links that jump to the page (only outside code, maths and pictures). */
const linkPages = (s: string) =>
  s
    .split(/(```[\s\S]*?```|`[^`]*`|\$\$[\s\S]*?\$\$|\$[^$\n]*\$|!\[[^\]\n]*\]\([^)\n]*\))/)
    .map((part, i) => (i % 2 ? part : part.replace(/\b(pp?\.)\s?(\d{1,4})/g, (_m, p: string, n: string) => `[${p} ${n}](#page-${n})`)))
    .join('')

/** A picture's size and side go after its alt text, as in notes: ![p. 3|420|left](…). */
function Picture({ src, alt }: { src?: string | Blob; alt?: string }) {
  const m = /^(.*?)(?:\|(\d{1,4}))?(?:\|(?:left|right))?$/.exec(alt ?? '')
  const width = m?.[2] ? Number(m[2]) : null
  return <img src={typeof src === 'string' ? src : undefined} alt={m ? m[1] : alt} style={width ? { width: `min(${width}px, 100%)` } : undefined} />
}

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
                img: Picture,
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
            : { img: Picture }
        }
      >
        {source}
      </ReactMarkdown>
    </div>
  )
}
