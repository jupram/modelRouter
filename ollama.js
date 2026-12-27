import { existsSync, mkdirSync } from 'node:fs'
import { spawn, execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { models } from './router.js'
let installer
async function run(file, args) {
  const operation = promisify(execFile)(file, args, { windowsHide: true })
  installer = operation.child
  try {
    return await operation
  } finally {
    installer = null
  }
}
const endpoint = process.env.OLLAMA_URL || 'http://127.0.0.1:11519'
export const status = { ready: [], message: 'Starting Ollama', busy: false }
let child
export async function* stream(path, data, signal) {
  const res = await fetch(endpoint + '/api/' + path, {
    method: 'POST',
    body: JSON.stringify(data),
    signal,
    headers: { 'Content-Type': 'application/json' },
  })
  if (!res.ok) throw Error((await res.json()).error || res.statusText)
  let buf = ''
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buf + chunk).split('\n')
    buf = lines.pop()
    for (const line of lines) {
      if (!line.trim()) continue
      const item = JSON.parse(line)
      if (item.error) throw Error(item.error)
      yield item
    }
  }
  if (buf.trim()) yield JSON.parse(buf)
}
async function list() {
  const res = await fetch(endpoint + '/api/tags', {
    signal: AbortSignal.timeout(3000),
  })
  return (await res.json()).models.map((m) => m.name)
}
async function setup(download) {
  mkdirSync('.runtime', { recursive: true })
  if (!process.env.OLLAMA_URL && !(await list().catch(() => null))) {
    if (!existsSync('.runtime/ollama.exe')) {
      status.message = 'Downloading Ollama (1.8 GB)'
      await run('curl.exe', [
        '-fsSL',
        '--retry',
        '3',
        '-C',
        '-',
        'https://github.com/ollama/ollama/releases/download/v0.40.26/ollama-windows-amd64.zip',
        '-o',
        '.runtime/ollama.zip',
      ])
      status.message = 'Checking runtime'
      const { stdout } = await run('certutil.exe', [
        '-hashfile',
        '.runtime/ollama.zip',
        'SHA256',
      ])
      if (
        !stdout
          .toLowerCase()
          .includes(
            '29af00634c3e9122d0c48bc4973b96b5a1fd62ce359b0a25043c36c522bfc891',
          )
      )
        throw Error('Runtime checksum mismatch')
      await run('tar.exe', ['-xf', '.runtime/ollama.zip', '-C', '.runtime'])
    }
    child = spawn('.runtime/ollama.exe', ['serve'], {
      windowsHide: true,
      stdio: 'inherit',
      env: {
        ...process.env,
        OLLAMA_HOST: new URL(endpoint).host,
        OLLAMA_NO_CLOUD: '1',
        OLLAMA_NUM_PARALLEL: '1',
      },
    })
    child.on('error', console.error)
    for (let i = 0; i < 60; i++) {
      if (await list().catch(() => null)) break
      await sleep(500)
    }
  }
  const installed = await list()
  status.managed = !!child && child.exitCode === null
  status.ready = models.filter((m) => installed.includes(m))
  if (!download && status.ready.length < models.length) {
    status.message = 'Models missing'
    return
  }
  for (const model of models) {
    if (status.ready.includes(model)) continue
    status.active = model
    status.message = 'Preparing ' + model
    let done = false
    for await (const p of stream('pull', { model, stream: true })) {
      status.message =
        model +
        ' · ' +
        (p.total
          ? Math.floor((100 * (p.completed || 0)) / p.total) + '%'
          : p.status)
      done = p.status === 'success'
    }
    if (!done) throw Error('Download interrupted')
    status.ready.push(model)
  }
  status.message = 'Both models ready'
}
export async function init(download = false) {
  if (status.busy) return
  status.busy = true
  try {
    await setup(download)
  } catch (e) {
    console.error(e)
    status.message = 'Setup failed · ' + e.message.slice(0, 90)
  } finally {
    status.active = null
    status.busy = false
  }
}
process.on('exit', () => {
  installer?.kill()
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return
  // Only the private server started above and its inference runners belong to us.
  if (process.platform === 'win32') {
    const result = spawnSync(
      'taskkill.exe',
      ['/PID', String(child.pid), '/T', '/F'],
      {
        windowsHide: true,
        timeout: 10000,
      },
    )
    if (result.status === 0) return
  }
  child.kill()
})
process.on('SIGINT', () => process.exit())
process.on('SIGTERM', () => process.exit())
