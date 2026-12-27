import test from 'node:test'
import assert from 'node:assert/strict'
import { policy, reward, features } from './router.js'
const row = {
  choice: 0,
  x: features('hello'),
  seconds: 3,
  tokens: 512,
  truncated: false,
  vote: 0,
}
test('seeded choices and scores', () => {
  const route = policy()
  assert.equal(route('hello').choice, 0)
  assert.equal(route('x'.repeat(1600)).choice, 1)
  assert.equal(route('Design and implement an algorithm in Python').choice, 1)
  for (const s of route('hi').scores) assert.equal(s.mean + s.bonus, s.total)
})
test('normalized signals', () => {
  for (const f of features('compare code and '.repeat(1000)))
    assert.ok(f >= 0 && f <= 1)
})
test('reward breakdown, clipping, rating replacement', () => {
  const r = reward(row)
  assert.equal(r.quality, 0.55)
  assert.equal(r.total, 0.55 - 0.015 - 0.0075)
  assert.equal(reward({ ...row, truncated: true }).quality, 0.25)
  assert.equal(reward({ ...row, vote: 1 }).quality, 1)
  assert.equal(
    reward({ ...row, vote: -1, choice: 1, seconds: 90, tokens: 3000 }).total,
    -0.27,
  )
})
test('disjoint posterior responds to feedback and reduces uncertainty', () => {
  const before = policy()('hello')
  const after = policy(Array(4).fill({ ...row, vote: -1 }))('hello')
  assert.deepEqual(after.scores[1], before.scores[1])
  assert.ok(after.scores[0].bonus < before.scores[0].bonus)
  assert.equal(after.choice, 1)
  assert.equal(after.scores[0].n, 4)
})

test('history replays delayed corrections without adding observations', async () => {
  const { weightHistory } = await import('./router.js')
  const records = [
    { ...row, initialVote: 0, vote: -1 },
    {
      ...row,
      choice: 1,
      initialVote: 0,
      edits: [
        { index: 0, vote: 1 },
        { index: 0, vote: -1 },
      ],
    },
  ]
  const { initial, events } = weightHistory(records)
  assert.deepEqual(events[0].before, initial[0])
  assert.deepEqual(events[2].after[1], events[1].after[1])
  assert.deepEqual(events[3].counts, [1, 1])
  assert.ok(events[2].after[0][0] > events[3].after[0][0])
  const { scores, x } = policy(records)(
    'Compare Python and SQL and justify the choice',
  )
  scores.forEach((s, i) =>
    assert.ok(
      Math.abs(
        s.mean - events.at(-1).after[i].reduce((v, w, j) => v + w * x[j], 0),
      ) < 1e-12,
    ),
  )
  assert.ok(weightHistory([row]).events[0].reconstructed)
})
test('exploration bonus scales separately from a single forced choice on send', async () => {
  const { chooseForSend } = await import('./router.js')
  const route = policy([row])
  const preview = route('hello', '', 0)
  assert.equal(preview.scores[0].bonus, 0)
  assert.equal(route('hello', '', 1.8).scores[0].mean, preview.scores[0].mean)
  assert.equal(
    chooseForSend(preview, 5, () => 0.049).choice,
    1 - preview.choice,
  )
  assert.equal(chooseForSend(preview, 5, () => 0.05).choice, preview.choice)
  assert.equal(chooseForSend(preview, 0, () => 0).forced, false)
})
