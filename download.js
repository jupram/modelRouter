import { init, status } from './ollama.js'
import { models } from './router.js'
let last
const timer = setInterval(() => {
  if (status.message !== last) console.log((last = status.message))
}, 1000)
await init(true)
clearInterval(timer)
console.log(status.message)
process.exit(status.ready.length === models.length ? 0 : 1)
