/**
 * Reporting something an AI wrote (an answer, a summary) that is wrong, harmful or inappropriate. Like
 * Settings > Feedback it opens a GitHub issue, filled in, that the student reads (and can trim) before posting.
 * The Microsoft Store asks apps with live generative AI for this (Store policy 11.16).
 */
const REPO = '08ops/Socrates'
const URL_MAX = 7000 // longer links are cut off by browsers or GitHub

export function reportUrl(what: string, text: string, provider?: string | null): string {
  const make = (shown: string) => {
    const quote = shown
      .trim()
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
    const body = `**What's wrong with it?**\n\n\n\n---\n**The ${what.toLowerCase()}**${provider ? ` (${provider})` : ''}\n\n${quote}\n`
    return `https://github.com/${REPO}/issues/new?${new URLSearchParams({ title: `Report: ${what.toLowerCase()}`, body, labels: 'ai-report' })}`
  }
  let link = make(text)
  // Formulas and other languages take several characters each once encoded, so measure the link itself.
  for (let keep = text.length; link.length > URL_MAX && keep > 0; ) {
    keep = Math.floor(keep * 0.7)
    link = make(`${text.slice(0, keep)}\n…`)
  }
  return link
}
