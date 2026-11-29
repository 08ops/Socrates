import 'katex/dist/katex.min.css'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

/** remark-math only understands $...$ and $$...$$; models sometimes use \( \) and \[ \]. */
const normalizeMath = (s: string) =>
  s.replace(/\\\[([\s\S]+?)\\\]/g, (_m, x: string) => `$$${x}$$`).replace(/\\\(([\s\S]+?)\\\)/g, (_m, x: string) => `$${x}$`)

/** "(p. 12)" and "pp. 12–14" become links that jump to the page (only outside code and maths). */
const linkPages = (s: string) =>
  s
    .split(/(```[\s\S]*?```|`[^`]*`|\$\$[\s\S]*?\$\$|\$[^$\n]*\$)/)
    .map((part, i) => (i % 2 ? part : part.replace(/\b(pp?\.)\s?(\d{1,4})/g, (_m, p: string, n: string) => `[${p} ${n}](#page-${n})`)))
    .join('')

export default function Markdown({ text, onPage }: { text: string; onPage?: (page: number) => void }) {
  const source = normalizeMath(text)
  return (
    <div className="prose-socrates">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={
          onPage
            ? {
                a: ({ href, children }) =>
                  href?.startsWith('#page-') ? (
                    <button className="font-medium text-accent underline-offset-2 hover:underline" onClick={() => onPage(Number(href.slice(6)))}>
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
        {onPage ? linkPages(source) : source}
      </ReactMarkdown>
    </div>
  )
}
