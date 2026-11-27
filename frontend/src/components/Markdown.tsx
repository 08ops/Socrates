import 'katex/dist/katex.min.css'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

/** remark-math only understands $...$ and $$...$$; models sometimes use \( \) and \[ \]. */
const normalizeMath = (s: string) =>
  s.replace(/\\\[([\s\S]+?)\\\]/g, (_m, x: string) => `$$${x}$$`).replace(/\\\(([\s\S]+?)\\\)/g, (_m, x: string) => `$${x}$`)

export default function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-socrates">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>
        {normalizeMath(text)}
      </ReactMarkdown>
    </div>
  )
}
