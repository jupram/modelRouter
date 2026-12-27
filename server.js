import http from 'node:http'
import { fork } from 'node:child_process'
import { readFileSync } from 'node:fs'

const port = Number(process.env.PORT || 3211)
const assets = {
  '/': 'public/index.html',
  '/style.css': 'public/style.css',
  '/app.js': 'public/app.js',
  '/marked.js': 'node_modules/marked/lib/marked.umd.js',
  '/purify.js': 'node_modules/dompurify/dist/purify.min.js',
}
let worker,
  target,
  closing = false
let state = 'stopped'
function start() {
  if (worker || closing) return
  state = 'starting'
  worker = fork('./backend.js', [], { windowsHide: true })
  worker.on('message', (msg) => {
    if (state === 'starting' && msg.port) {
      target = msg.port
      state = 'running'
    }
  })
  worker.on('error', console.error)
  worker.once('exit', () => {
    worker = null
    target = null
    state = 'stopped'
    if (closing) process.exit()
  })
}
function stop() {
  if (!worker || state === 'stopping') return
  state = 'stopping'
  if (worker.connected) worker.send('shutdown')
}
function close() {
  closing = true
  if (!worker) process.exit()
  stop()
}
process.on('SIGINT', close)
process.on('SIGTERM', close)

// Keep the static page and Start control available after the chat process exits.
const launcher = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  )
  const json = (value, code = 200) => {
    res.statusCode = code
    res.end(JSON.stringify(value))
  }
  const { host, origin } = req.headers
  if (
    !['localhost:' + port, '127.0.0.1:' + port].includes(host) ||
    (origin && origin !== 'http://' + host)
  )
    return json({ error: 'Local requests only' }, 403)
  const path = req.url
  if (Object.hasOwn(assets, path)) {
    try {
      const bytes = readFileSync(assets[path])
      res.setHeader(
        'Content-Type',
        (path === '/'
          ? 'text/html'
          : path.endsWith('css')
            ? 'text/css'
            : 'text/javascript') + '; charset=utf-8',
      )
      return res.end(bytes)
    } catch {
      return json({ error: 'Missing app files. Run npm ci.' }, 500)
    }
  }
  if (path === '/start' || path === '/stop') {
    if (
      req.method !== 'POST' ||
      req.headers['content-type'] !== 'application/json' ||
      origin !== 'http://' + host
    )
      return json({ error: 'Use the local app controls' }, 403)
    req.resume()
    if (path === '/start') start()
    else stop()
    return json({ state })
  }
  if (state !== 'running') {
    if (path === '/status') return json({ state, ready: [], busy: true })
    return json({ error: 'Start the backend to continue.' }, 503)
  }
  if (
    ![
      '/status',
      '/weights',
      '/settings',
      '/reset',
      '/preview',
      '/models/download',
      '/vote',
      '/chat',
    ].includes(path)
  )
    return json({ error: 'Unknown route' }, 404)
  const request = http.request(
    {
      hostname: '127.0.0.1',
      port: target,
      path,
      method: req.method,
      headers: { 'content-type': req.headers['content-type'] || '' },
    },
    (response) => {
      res.statusCode = response.statusCode
      res.setHeader(
        'Content-Type',
        response.headers['content-type'] || 'application/json',
      )
      response.on('error', () => res.destroy())
      response.pipe(res)
    },
  )
  request.on('error', () => {
    if (res.headersSent) res.destroy()
    else json({ error: 'Backend unavailable' }, 503)
  })
  res.on('close', () => request.destroy())
  req.pipe(request)
})
launcher.listen(port, '127.0.0.1', () => {
  console.log('http://127.0.0.1:' + port)
  start()
})
