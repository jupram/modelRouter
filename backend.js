import http from 'node:http'
import {
  copyFileSync,
  readFileSync,
  existsSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import {
  models,
  policy,
  reward,
  weightHistory,
  defaults,
  chooseForSend,
} from './router.js'
import { status, init, stream } from './ollama.js'
let port
const db = process.env.ROUTER_DB || '.data/learning.json'
mkdirSync('.data', { recursive: true })
if (
  !process.env.ROUTER_DB &&
  !existsSync(db) &&
  existsSync('.data/observations.json')
) {
  copyFileSync('.data/observations.json', db)
}
let records = existsSync(db) ? JSON.parse(readFileSync(db)) : []
let route = policy(records)
const config = db + '.settings.json'
let settings = existsSync(config) ? JSON.parse(readFileSync(config)) : defaults
function distribution(rows) {
  return models.map((_, i) => rows.filter((r) => r.choice === i).length)
}
function save(next) {
  writeFileSync(db + '.tmp', JSON.stringify(next))
  renameSync(db + '.tmp', db)
  records = next
  route = policy(records)
}
let busy = false
const server = http.createServer(async (req, res) => {
  const json = (obj) => res.end(JSON.stringify(obj))
  const send = (obj) => res.write(JSON.stringify(obj) + '\n')
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  )
  try {
    if (
      !['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host) ||
      (req.headers.origin &&
        req.headers.origin !== 'http://' + req.headers.host)
    )
      throw Error('Local requests only')
    const path = req.url
    if (path === '/weights') return json(weightHistory(records))
    if (path === '/status')
      return json({
        ...status,
        state: 'running',
        settings,
        counts: distribution(records),
        recent: distribution(records.slice(-10)),
        forcedCount: records.filter((r) => r.forced).length,
        count: records.length,
        updates: records.reduce((n, r) => n + 1 + (r.edits?.length ?? 0), 0),
      })
    if (
      req.method !== 'POST' ||
      req.headers['content-type'] !== 'application/json'
    )
      throw Error('Invalid request')
    let raw = ''
    req.setEncoding('utf8')
    for await (const s of req) {
      raw += s
      if (raw.length > 500000) throw Error('Request too large')
    }
    const {
      prompt,
      history = [],
      id,
      vote,
      alpha,
      exploration,
      confirm,
    } = JSON.parse(raw)
    if (path === '/settings') {
      if (
        !Number.isFinite(alpha) ||
        alpha < 0 ||
        alpha > 3 ||
        !Number.isInteger(exploration) ||
        exploration < 0 ||
        exploration > 25
      )
        throw Error('Invalid exploration settings')
      writeFileSync(config + '.tmp', JSON.stringify({ alpha, exploration }))
      renameSync(config + '.tmp', config)
      settings = { alpha, exploration }
      return json(settings)
    }
    if (path === '/reset') {
      if (busy || confirm !== 'reset weights')
        throw Error('Confirm reset after generation finishes')
      if (records.length) {
        copyFileSync(db, db + '.backup-' + Date.now() + '.json')
        save([])
      }
      return json({ reset: true })
    }
    if (path === '/models/download') {
      init(true)
      return json(status)
    }
    if (path === '/vote') {
      const r = records.find((r) => r.id === id)
      if (!r || ![-1, 0, 1].includes(vote)) throw Error('Invalid rating')
      if (r.vote === vote) return json(reward(r))
      const revised = {
        ...r,
        vote,
        initialVote: r.initialVote ?? r.vote,
        legacy: r.legacy ?? r.initialVote === undefined,
      }
      const next = records.map((item) => (item === r ? revised : item))
      const last = next.at(-1)
      next[next.length - 1] = {
        ...last,
        edits: [...(last.edits ?? []), { index: records.indexOf(r), vote }],
      }
      save(next)
      return json(reward(revised))
    }
    if (typeof prompt !== 'string' || prompt.length > 12000)
      throw Error('Prompt limit is 12,000 characters')
    const messages = []
    let context = ''
    for (const m of history.slice(-16).reverse()) {
      if (
        !['user', 'assistant'].includes(m.role) ||
        typeof m.content !== 'string'
      )
        throw Error('Invalid history')
      if (
        context.length + m.content.length >
        Math.min(9000, 16000 - prompt.length)
      )
        break
      messages.unshift({ role: m.role, content: m.content })
      context = m.content + context
    }
    if (messages[0]?.role === 'assistant')
      context = context.slice(messages.shift().content.length)
    const preview = route(prompt, context, settings.alpha)
    preview.exploration = status.ready.length === 2 ? settings.exploration : 0
    if (path === '/preview') return json(preview)
    if (path !== '/chat' || !prompt.trim()) throw Error('Enter a prompt')
    if (busy) throw Error('Another response is generating')
    const decision = chooseForSend(preview, preview.exploration)
    const { choice, x } = decision,
      model = models[choice]
    if (!status.ready.includes(model)) throw Error('Model still downloading')
    busy = true
    try {
      res.setHeader('Content-Type', 'application/x-ndjson')
      const abort = new AbortController()
      res.on('close', () => abort.abort())
      send({ decision })
      messages.push({ role: 'user', content: prompt })
      const start = performance.now()
      let length = 0
      for await (const p of stream(
        'chat',
        {
          model,
          messages,
          stream: true,
          options: { num_ctx: 16384, num_predict: 2048, temperature: 0.3 },
        },
        abort.signal,
      )) {
        if (p.message?.content) {
          length += p.message.content.length
          send({ text: p.message.content })
        }
        if (p.done && length) {
          const row = {
            id: crypto.randomUUID(),
            choice,
            forced: decision.forced,
            alpha: decision.alpha,
            exploration: decision.exploration,
            x,
            seconds: (performance.now() - start) / 1000,
            tokens: p.eval_count || 0,
            truncated: p.done_reason === 'length',
            vote: 0,
            initialVote: 0,
          }
          save([...records, row])
          send({ row, reward: reward(row) })
          return res.end()
        }
      }
      throw Error('No complete response received')
    } finally {
      busy = false
    }
  } catch (e) {
    if (res.headersSent) (send({ error: e.message }), res.end())
    else {
      res.statusCode = 400
      json({ error: e.message })
    }
  }
})
server.listen(0, '127.0.0.1', () => {
  port = server.address().port
  process.send({ port })
  init()
})
function shutdown() {
  server.close()
  server.closeAllConnections()
  process.exit()
}
process.on('message', (msg) => {
  if (msg === 'shutdown') shutdown()
})
process.on('disconnect', shutdown)
