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
