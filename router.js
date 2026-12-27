export const models = ['ministral-3:3b', 'mistral-small3.2:24b']
const prior = [
  [0.59, -0.18, -0.12, -0.09, -0.1],
  [0.36, 0.12, 0.13, 0.09, 0.08],
]
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0)
const clamp = (x) => Math.min(1, Math.max(0, x))
export function features(prompt, history = '') {
  const hits = (re) => (prompt.match(re) || []).length
  const reasoning = hits(
    /\b(?:analy[sz]e|compare|contrast|derive|design|prove|proof|debug|optimi[sz]e|evaluate|reason|explain why|trade.?offs?|complexity|architecture|step.by.step|solve|implement|diagnose|justify|algorithm)\b/gi,
  )
  const code = hits(
    /```|=>|[{}]|\b(?:python|javascript|sql|typescript|rust|regex|code|function|class|def|import|select|async|api|database)\b/gi,
  )
  const constraints = hits(
    /\b(?:must|without|include|avoid|ensure|then|also|while|constraints?|at least|at most|and)\b|^\s*(?:[-*]|\d+[.)])\s|\?/gim,
  )
  return [
    1,
    clamp((prompt.length + 0.12 * history.length) / 1600),
    clamp(reasoning / 2),
    clamp(code / 3),
    clamp((constraints - 1) / 4),
  ]
}
// Disjoint LinUCB. Store inverse precision via Sherman–Morrison.
function arm(weights) {
  return {
    inv: weights.map((_, i) => weights.map((_, j) => (i === j ? 0.25 : 0))),
    b: weights.map((v) => 4 * v),
    n: 0,
  }
}
function update(a, x, r) {
  const v = a.inv.map((row) => dot(row, x)),
    d = 1 + dot(x, v)
  a.inv.forEach((row, i) => {
    row.forEach((_, j) => (row[j] -= (v[i] * v[j]) / d))
    a.b[i] += x[i] * r
  })
  a.n++
}
export function reward({ seconds, tokens, choice, truncated, vote }) {
  const quality = vote === 1 ? 1 : vote === -1 ? 0 : truncated ? 0.25 : 0.55
  const latency = 0.15 * clamp(seconds / 30)
  const compute = 0.12 * clamp(tokens / 1024) * (choice === 0 ? 3 / 24 : 1)
  return { quality, latency, compute, total: quality - latency - compute }
}
export function policy(records = []) {
  const arms = prior.map(arm)
  for (const r of records) update(arms[r.choice], r.x, reward(r).total)
  return (prompt, history) => {
    const x = features(prompt, history)
    const scores = arms.map((a) => {
      const v = a.inv.map((row) => dot(row, x))
      const mean = dot(v, a.b),
        bonus = 0.35 * Math.sqrt(dot(x, v))
      const contributions = a.inv.map((row, i) => dot(row, a.b) * x[i])
      return { mean, bonus, total: mean + bonus, n: a.n, contributions }
    })
    return { x, scores, choice: Number(scores[1].total > scores[0].total) }
  }
}
