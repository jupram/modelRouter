import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { models } from './router.js'

test('chat streams the selected model, saves only observations and revises feedback', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'router-test-'))
  const db = join(folder, 'test.json')
  let last
  const installed = [models[0]]
  const mock = createServer(async (req, res) => {
    if (req.url === '/api/tags')
      return res.end(
        JSON.stringify({ models: installed.map((name) => ({ name })) }),
      )
    let data = ''
    for await (const piece of req) data += piece
    last = JSON.parse(data)
    if (req.url === '/api/pull') {
      installed.push(last.model)
      return res.end('{"status":"success"}\n')
    }
    res.write('{"message":{"content":"Hi')
    res.end('!"}}\n{"done":true,"eval_count":2}\n')
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const port = free.address().port
  free.close()
  const app = spawn(process.execPath, ['server.js'], {
    env: {
      ...process.env,
      PORT: port,
      OLLAMA_URL: 'http://127.0.0.1:' + mock.address().port,
      ROUTER_DB: db,
    },
  })
  t.after(() => {
    app.kill()
    mock.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const url = 'http://127.0.0.1:' + port
  for (let i = 0; i < 80; i++) {
    if (
      await fetch(url + '/status')
        .then((r) => r.json())
        .then((r) => !r.busy)
        .catch(() => false)
    )
      break
    await sleep(50)
  }
  const post = (path, body) =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  assert.equal((await (await fetch(url + '/status')).json()).ready.length, 1)
  for (let attempt = 0; attempt < 2; attempt++) {
    await post('/models/download', {})
    for (let i = 0; i < 80; i++) {
      if (!(await (await fetch(url + '/status')).json()).busy) break
      await sleep(25)
    }
    assert.deepEqual(installed, models)
  }
  const settings = { alpha: 1.2, exploration: 0 }
  assert.equal(
    (await post('/settings', { alpha: -1, exploration: 0 })).status,
    400,
  )
  assert.deepEqual(await (await post('/settings', settings)).json(), settings)
  for (const [i, prompt] of [
    'secret question',
    'Design and implement an algorithm in Python',
  ].entries()) {
    const res = await post('/chat', { prompt })
    const [d, chunk, end] = (await res.text())
      .trim()
      .split('\n')
      .map(JSON.parse)
    assert.equal(d.decision.choice, i)
    assert.equal(last.model, models[i])
    assert.equal(chunk.text, 'Hi!')
    assert.equal(end.reward.quality, 0.55)
    for (const vote of [1, -1]) {
      const result = await (
        await post('/vote', { id: end.row.id, vote })
      ).json()
      assert.equal(result.quality, vote === 1 ? 1 : 0)
    }
  }
  const { events } = await (await fetch(url + '/weights')).json()
  assert.deepEqual(
    events.map((e) => e.vote),
    [0, 1, -1, 0, 1, -1],
  )
  assert.deepEqual(events.at(-1).counts, [1, 1])
  const raw = readFileSync(db, 'utf8')
  assert.equal(JSON.parse(raw).length, 2)
  assert.ok(!raw.includes('secret question'))
  assert.equal((await post('/chat', { prompt: 'a'.repeat(12001) })).status, 400)
  await t.test(
    'power controls require same origin and preserve external Ollama and weights',
    async () => {
      const control = (action) =>
        fetch(url + action, {
          method: 'POST',
          headers: { Origin: url, 'Content-Type': 'application/json' },
          body: '{}',
        })
      const waitFor = async (state) => {
        for (let i = 0; i < 80; i++) {
          const status = await (await fetch(url + '/status')).json()
          if (status.state === state && (state === 'stopped' || !status.busy))
            return status
          await sleep(50)
        }
        assert.fail('Timed out waiting for ' + state)
      }
      assert.equal((await post('/stop', {})).status, 403)
      assert.equal((await control('/stop')).status, 200)
      await waitFor('stopped')
      assert.equal((await post('/preview', { prompt: 'hello' })).status, 503)
      assert.ok(mock.listening)
      assert.equal((await control('/start')).status, 200)
      const restarted = await waitFor('running')
      assert.equal(restarted.managed, false)
      assert.deepEqual(restarted.settings, settings)
      assert.deepEqual(restarted.counts, [1, 1])
      assert.equal(restarted.updates, events.length)
      assert.deepEqual(
        (await (await fetch(url + '/weights')).json()).events,
        events,
      )
      assert.equal((await post('/reset', {})).status, 400)
      assert.equal(
        (await post('/reset', { confirm: 'reset weights' })).status,
        200,
      )
      assert.deepEqual(
        (await (await fetch(url + '/status')).json()).counts,
        [0, 0],
      )
      const backup = readdirSync(folder).find((name) =>
        name.includes('.backup-'),
      )
      assert.equal(readFileSync(join(folder, backup), 'utf8'), raw)
    },
  )
})
