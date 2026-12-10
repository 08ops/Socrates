/**
 * Turn common LaTeX into readable Unicode text, e.g.
 *   \Delta G = \Delta H - T\Delta S   ->  ΔG = ΔH − TΔS
 *   x^2 + \frac{a}{b}                 ->  x² + a/b
 * Used when answers are added to the notebook, so notes and exports read naturally.
 * It is not a full TeX engine: unknown commands are kept as their name.
 */

const SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π',
  rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
  approx: '≈', sim: '∼', simeq: '≃', equiv: '≡', propto: '∝', infty: '∞', to: '→', rightarrow: '→',
  leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', leftrightarrow: '↔', implies: '⇒',
  iff: '⇔', mapsto: '↦', sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮', partial: '∂', nabla: '∇',
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩',
  forall: '∀', exists: '∃', emptyset: '∅', varnothing: '∅', degree: '°', circ: '∘', angle: '∠', perp: '⊥',
  parallel: '∥', ldots: '…', cdots: '⋯', dots: '…', hbar: 'ħ', ell: 'ℓ', prime: '′', neg: '¬', lnot: '¬',
  land: '∧', wedge: '∧', lor: '∨', vee: '∨', oplus: '⊕', otimes: '⊗', langle: '⟨', rangle: '⟩',
  lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', mid: '|', vert: '|', Vert: '‖', star: '⋆', ast: '∗',
  quad: ' ', qquad: '  ', ' ': ' ', ',': ' ', ';': ' ', ':': ' ', '!': '', '{': '{', '}': '}', '%': '%',
  '$': '$', '#': '#', '&': '&', '_': '_', '\\': ' ',
}
const NAMED_FUNCS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'log', 'ln', 'exp', 'lim', 'max', 'min', 'det', 'gcd', 'arg', 'sinh', 'cosh', 'tanh', 'arcsin', 'arccos', 'arctan'])
const WRAPPERS = new Set(['text', 'textrm', 'textit', 'textbf', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathcal', 'mathbb', 'boldsymbol', 'operatorname', 'mbox', 'vec', 'hat', 'bar', 'tilde', 'dot', 'ddot', 'overline', 'underline', 'overrightarrow'])
const IGNORED = new Set(['left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'displaystyle', 'textstyle', 'limits', 'nolimits'])

const SUP: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', '∗': '*', '′': '′' }
const SUB: Record<string, string> = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', o: 'ₒ', x: 'ₓ', i: 'ᵢ', j: 'ⱼ', n: 'ₙ', m: 'ₘ', k: 'ₖ', r: 'ᵣ', t: 'ₜ', p: 'ₚ', s: 'ₛ' }

class Reader {
  i = 0
  s: string
  constructor(s: string) {
    this.s = s
  }
  peek() {
    return this.s[this.i]
  }
  done() {
    return this.i >= this.s.length
  }
  skipSpaces() {
    while (this.peek() === ' ') this.i++
  }
  /** One argument: a {group}, a \command, or a single character. Returns raw source. */
  arg(): string {
    this.skipSpaces()
    const c = this.peek()
    if (c === '{') {
      let depth = 0
      const start = this.i
      for (; this.i < this.s.length; this.i++) {
        if (this.s[this.i] === '\\') {
          this.i++
          continue
        }
        if (this.s[this.i] === '{') depth++
        else if (this.s[this.i] === '}' && --depth === 0) {
          this.i++
          return this.s.slice(start + 1, this.i - 1)
        }
      }
      return this.s.slice(start + 1)
    }
    if (c === '\\') {
      const start = this.i++
      if (/[a-zA-Z]/.test(this.peek() ?? '')) {
        while (/[a-zA-Z]/.test(this.peek() ?? '')) this.i++
        const word = this.s.slice(start, this.i)
        this.skipSpaces() // TeX ignores spaces after a control word
        return word
      }
      this.i++
      return this.s.slice(start, this.i)
    }
    this.i++
    return c ?? ''
  }
  optional(): string | null {
    this.skipSpaces()
    if (this.peek() !== '[') return null
    const end = this.s.indexOf(']', this.i)
    if (end < 0) return null
    const v = this.s.slice(this.i + 1, end)
    this.i = end + 1
    return v
  }
}

const wrap = (x: string) => (x.length > 1 && /[\s+\-−×·/=]/.test(x) ? `(${x})` : x)

function script(x: string, table: Record<string, string>, mark: string) {
  const chars = [...x]
  if (chars.length && chars.every((c) => table[c])) return chars.map((c) => table[c]).join('')
  return `${mark}${wrap(x)}`
}

function convert(src: string): string {
  const r = new Reader(src)
  let out = ''
  while (!r.done()) {
    const c = r.peek()
    if (c === '\\') {
      const cmd = r.arg().slice(1)
      if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
        const a = convert(r.arg())
        const b = convert(r.arg())
        const frac = `${wrap(a)}/${wrap(b)}`
        out += /[a-zA-Z0-9(\\]/.test(r.peek() ?? '') ? `(${frac})` : frac
      } else if (cmd === 'sqrt') {
        const n = r.optional()
        const x = convert(r.arg())
        out += `${n ? script(convert(n), SUP, '') : ''}√${wrap(x)}`
      } else if (WRAPPERS.has(cmd)) {
        const inner = r.arg()
        out += cmd.startsWith('text') || cmd === 'mbox' ? inner : convert(inner)
      } else if (IGNORED.has(cmd)) {
        if (cmd === 'left' || cmd === 'right') {
          r.skipSpaces()
          if (r.peek() === '.') r.i++
        }
      } else if (NAMED_FUNCS.has(cmd)) {
        out += cmd
        if (/[a-zA-Z0-9(\\]/.test(r.s[r.i] ?? '')) out += ' '
      } else {
        out += SYMBOLS[cmd] ?? cmd
      }
    } else if (c === '^' || c === '_') {
      r.i++
      const x = convert(r.arg())
      out += c === '^' ? script(x, SUP, '^') : script(x, SUB, '_')
    } else if (c === '{' || c === '}') {
      r.i++
    } else if (c === '&' || c === '~') {
      r.i++
      out += ' '
    } else if (c === '-') {
      r.i++
      out += '−'
    } else {
      r.i++
      out += c
    }
  }
  return out
}

export function latexToText(src: string): string {
  return convert(src)
    .replace(/\s*([=<>×·÷±∓≤≥≠≈≡∝→←⇒⇐⇔↔↦∈∉⊂⊆⊃⊇])\s*/g, ' $1 ')
    .replace(/ {2,}/g, ' ')
    .trim()
}
