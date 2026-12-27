const $ = (s) => document.querySelector(s)
const names = ['Ministral 3', 'Mistral Small 3.2'],
  sizes = ['3B', '24B'],
  ids = ['ministral-3:3b', 'mistral-small3.2:24b']
const input = $('textarea'),
  feed = $('#feed'),
  thread = $('#thread')
const samples = [
  'Explain why the sky is blue in two sentences.',
  'Debug this Python function. Explain why it fails for negative inputs and include tests for edge cases.\n\ndef largest(values):\n    best = 0\n    for value in values:\n        best = max(best, value)\n    return best',
  `Design a local inference service for a team of engineers sharing one RTX 5090 with 32 GB of VRAM. The service needs to support short interactive chat, code review, and long document summaries. We have a 3B model and a 24B model, both quantized, and we want to minimize latency while preserving answer quality.

Assume 80% of requests are short, 15% contain several pages of code, and 5% are long summaries. Bursts can reach eight simultaneous users. Requests may include private data and must stay on the workstation. The service should still accept short prompts while long jobs are waiting. Users can rate each answer, but most of them won't.

1. Compare a fixed complexity threshold with a contextual bandit such as LinUCB. Describe what features you would extract and how to normalize them.
2. Derive a reward function that accounts for answer quality, latency, and compute. Explain how you would avoid confusing a missing rating with a bad answer. Show two worked numerical examples.
3. Propose a scheduling algorithm that prevents starvation. Include pseudocode for admission control and explain what happens when there is insufficient memory for a new request.
4. Estimate the memory budget for both models, KV caches, and runtime overhead. State your assumptions and separate estimates from measurements.
5. Design an evaluation plan with a baseline, metrics, failure criteria, and a rollback procedure. Discuss how selection bias affects the feedback you observe.

Finish with a table of the three most important trade-offs and a recommendation for the first version. Keep the entire response under 900 words.`,
]
let history = [],
  ready = [],
  busy = false,
  current,
  latest,
  version = 0
let running = false,
  lifecycle = 'starting',
  refreshId = 0,
  external = false,
  downloading = false
const num = (x) => x.toFixed(3)
const line = (a, b) =>
  '<div class="line"><span>' +
  a +
  '</span><span class="num">' +
  b +
  '</span></div>'
async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw Error((await res.json()).error)
  return res
}
function enable() {
  $('#chars').textContent = input.value.length
    ? input.value.length.toLocaleString() + ' / 12,000'
    : ''
  const available = ready.includes(ids[current?.choice])
  $('#send').disabled = !running || busy || !input.value.trim() || !available
  $('#target').textContent = !running
    ? 'Backend ' + lifecycle
    : busy
      ? 'Generating…'
      : !input.value.trim()
        ? 'Auto routing'
        : !current
          ? 'Scoring…'
          : sizes[current.choice] +
            (available ? ' preview' : ' · waiting for download')
}
function inspect({ decision: d, row: r, reward: w }, label) {
  const { scores, x, choice } = d
  const max = Math.max(...scores.map((s) => Math.abs(s.total)), 0.001)
  const signals = ['Length + history', 'Reasoning', 'Code', 'Constraints']
  const top = x
    .slice(1)
    .map((v, i) => [v, signals[i]])
    .sort((a, b) => b[0] - a[0])[0]
  const breakdown = scores[0].contributions
    ? '<details><summary>Score breakdown</summary><p>Each column adds up to the model score, before rounding.</p>' +
      line('Contribution', '3B　　 24B') +
      ['Learned bias', ...signals, 'Exploration']
        .map((name, i) =>
          line(
            name,
            scores
              .map((s) => num(i === 5 ? s.bonus : s.contributions[i]))
              .join('　'),
          ),
        )
        .join('') +
      line('Responses learned', scores.map((s) => s.n).join('　　　')) +
      '</details>'
    : ''
  $('#inspector').innerHTML =
    '<h3>' +
    label +
    '</h3>' +
    scores
      .map(
        (s, i) =>
          '<div class="card ' +
          (i === choice ? 'chosen' : '') +
          '">' +
          line(
            '<b>' + names[i] + '</b>',
            '<span class="chip">' +
              sizes[i] +
              (i === choice ? ' ✓' : '') +
              '</span>',
          ) +
          '<div class="bar"><i></i></div>' +
          line(
            '<span class="math">' +
              num(s.mean) +
              ' + ' +
              num(s.bonus) +
              '</span>',
            num(s.total),
          ) +
          '</div>',
      )
      .join('') +
    '<p>Expected reward + exploration bonus (α ' +
    d.alpha +
    '). ' +
    (d.forced
      ? 'Forced exploration picked ' +
        sizes[choice] +
        ' instead of the higher-ranked ' +
        sizes[1 - choice] +
        ' (' +
        d.exploration +
        '% chance).'
      : label === 'Empty prompt baseline'
        ? 'Type to preview the decision.'
        : sizes[choice] +
          ' wins by ' +
          num(Math.abs(scores[0].total - scores[1].total)) +
          '. ' +
          (scores[choice].mean < scores[1 - choice].mean
            ? 'Exploration changed the winner.'
            : top[0] > 0.1
              ? 'Strongest signal is ' + top[1].toLowerCase() + '.'
              : 'Few complexity cues detected.')) +
    (!r && label === 'Live preview' && d.exploration
      ? ' ' + d.exploration + '% chance of trying the other model on send.'
      : '') +
    '</p>' +
    breakdown +
    '<div class="rule"><h3>Prompt signals</h3>' +
    signals.map((s, i) => line(s, Math.round(x[i + 1] * 100) + '%')).join('') +
    '</div>' +
    '<div class="rule">' +
    line(
      '<b>Reward</b>',
      w ? '<b class="accent">' + num(w.total) + '</b>' : '—',
    ) +
    (w
      ? '<p>' +
        (r.vote ? 'Rated' : 'Provisional') +
        ' · ' +
        r.seconds.toFixed(1) +
        ' s · ' +
        r.tokens +
        ' tokens' +
        (r.truncated ? ' · cut short' : '') +
        '</p>' +
        line('Quality', num(w.quality)) +
        line('Latency', '−' + num(w.latency)) +
        line('Compute estimate', '−' + num(w.compute))
      : '<p>After each answer, quality minus latency and compute costs gives the learning reward.</p>') +
    '</div>'
  document
    .querySelectorAll('.bar i')
    .forEach(
      (el, i) =>
        (el.style.width = (100 * Math.max(0, scores[i].total)) / max + '%'),
    )
}
async function preview() {
  const n = ++version
  current = null
  enable()
  if (!running) return
  if (!input.value.trim() && latest) return inspect(latest, 'Last decision')
  try {
    const d = await (
      await post('/preview', { prompt: input.value, history })
    ).json()
    if (n !== version) return
    current = d
    inspect(
      { decision: d },
      input.value.trim() ? 'Live preview' : 'Empty prompt baseline',
    )
    enable()
  } catch (e) {
    $('#error').textContent = e.message
  }
}
function resize() {
  input.style.height = 'auto'
  input.style.height = input.scrollHeight + 'px'
}
input.oninput = () => {
  resize()
  preview()
}
document.querySelectorAll('#samples button').forEach(
  (b, i) =>
    (b.onclick = () => {
      input.value = samples[i]
      input.oninput()
      input.focus()
    }),
)
input.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    if (!$('#send').disabled) $('form').requestSubmit()
  }
}
$('#fresh').onclick = () => {
  history = []
  latest = null
  thread.replaceChildren()
  $('#welcome').hidden = false
  $('#error').textContent = ''
  input.value = ''
  input.oninput()
  input.focus()
}
function add(cls, text = '') {
  const div = document.createElement('div')
  div.className = cls
  div.textContent = text
  thread.append(div)
  return div
}
function actions(turn) {
  const box = add('actions')
  function draw() {
    box.replaceChildren()
    for (const [label, v] of [
      ['Helpful', 1],
      ['Unhelpful', -1],
      ['Inspect · ' + num(turn.reward.total), 0],
    ]) {
      const b = document.createElement('button')
      b.textContent = label
      if (v && turn.row.vote === v) b.className = 'active'
      b.onclick = async () => {
        try {
          if (v) {
            const vote = turn.row.vote === v ? 0 : v
            box.querySelectorAll('button').forEach((el) => (el.disabled = true))
            turn.reward = await (
              await post('/vote', { id: turn.row.id, vote })
            ).json()
            turn.row.vote = vote
            draw()
            refresh()
          }
          if (!busy && !input.value.trim()) {
            inspect(turn, 'Decision at send time')
            if (innerWidth <= 800) $('aside').scrollIntoView()
          } else if (!busy) preview()
        } catch (e) {
          $('#error').textContent = e.message
          draw()
        }
      }
      box.append(b)
    }
    const model = document.createElement('span')
    const { choice } = turn.row
    model.className = 'reply-model'
    model.textContent = `Answered by ${names[choice]} · ${sizes[choice]}`
    if (turn.row.forced) model.textContent += ' · Forced exploration'
    box.append(model)
  }
  draw()
}
$('form').onsubmit = async (e) => {
  e.preventDefault()
  if ($('#send').disabled) return
  busy = true
  version++
  enable()
  input.disabled = $('#fresh').disabled = true
  $('#welcome').hidden = true
  $('#error').textContent = ''
  const prompt = input.value
  input.value = ''
  resize()
  const q = add('user', prompt),
    title = add('accent', 'Routing…'),
    a = add('answer')
  feed.scrollTop = feed.scrollHeight
  let answer = '',
    buf = '',
    turn = {}
  try {
    const res = await post('/chat', { prompt, history })
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buf + chunk).split('\n')
      buf = lines.pop()
      for (const l of lines) {
        const p = JSON.parse(l)
        if (p.error) throw Error(p.error)
        if (p.decision) {
          turn.decision = p.decision
          const i = p.decision.choice
          title.textContent = names[i] + ' · ' + sizes[i] + ' · Loading…'
          inspect(turn, 'Routing decision')
        }
        if (p.text) {
          const bottom =
            feed.scrollHeight - feed.scrollTop - feed.clientHeight < 100
          title.textContent = title.textContent.replace(' · Loading…', '')
          answer += p.text
          a.innerHTML = DOMPurify.sanitize(marked.parse(answer), {
            USE_PROFILES: { html: true },
            FORBID_TAGS: [
              'img',
              'form',
              'input',
              'button',
              'style',
              'audio',
              'video',
            ],
            FORBID_ATTR: ['style', 'id', 'class', 'name'],
          })
          if (bottom) feed.scrollTop = feed.scrollHeight
        }
        if (p.row) Object.assign(turn, p)
      }
    }
    if (!turn.row) throw Error('Response interrupted')
    history.push(
      { role: 'user', content: prompt },
      { role: 'assistant', content: answer },
    )
    history = history.slice(-16)
    latest = turn
    actions(turn)
    inspect(turn, 'Last decision')
    if (feed.scrollHeight - feed.scrollTop - feed.clientHeight < 160)
      feed.scrollTop = feed.scrollHeight
    refresh()
  } catch (e) {
    $('#error').textContent = e.message
    q.remove()
    a.remove()
    title.remove()
    input.value = prompt
    resize()
  } finally {
    busy = false
    input.disabled = $('#fresh').disabled = false
    input.focus()
    if (input.value) preview()
    else enable()
  }
}
$('#models').onclick = () => {
  $('#downloads').showModal()
  refresh()
}
$('#close').onclick = () => $('#downloads').close()
$('#download').onclick = async () => {
  $('#download').disabled = true
  try {
    await post('/models/download', {})
    await refresh()
  } catch (error) {
    $('#progress').textContent = error.message
    $('#download').disabled = false
  }
}
function power(state) {
  lifecycle = state
  running = state === 'running'
  $('#start').disabled = state !== 'stopped'
  $('#stop').disabled = !running
  $('#configure').disabled =
    $('#models').disabled =
    $('#show-weights').disabled =
      !running
  document.body.classList.toggle('offline', !running)
  if (!running) {
    version++
    current = null
    ready = []
    $('#state').className = ''
    $('#state').textContent =
      state === 'stopped'
        ? external
          ? 'Backend stopped · External Ollama unchanged'
          : 'Backend and Ollama stopped'
        : state === 'offline'
          ? 'Launcher offline · Open Start.cmd'
          : state === 'starting'
            ? 'Starting…'
            : 'Stopping…'
    $('#progress').textContent = $('#state').textContent
    $('#download').disabled = true
  }
  enable()
}
async function control(action) {
  if (
    action === 'stop' &&
    (busy || downloading) &&
    !confirm('Stop now and interrupt the current response or download?')
  )
    return
  refreshId++
  power(action === 'start' ? 'starting' : 'stopping')
  $('#error').textContent = ''
  try {
    await post('/' + action, {})
  } catch (e) {
    $('#error').textContent = e.message
  }
  await refresh()
}
$('#start').onclick = () => control('start')
$('#stop').onclick = () => control('stop')
async function refresh() {
  const id = ++refreshId
  try {
    const s = await (await fetch('/status')).json()
    if (id !== refreshId) return
    const resumed = !running
    power(s.state || 'offline')
    if (!running) return
    external = s.managed === false
    downloading = s.busy
    $('#stop').title = external
      ? 'Stop the backend. External Ollama stays running.'
      : 'Stop the backend and its Ollama server'
    ready = s.ready
    const changed =
      stats &&
      (stats.settings.alpha !== s.settings.alpha ||
        stats.settings.exploration !== s.settings.exploration ||
        stats.updates !== s.updates)
    stats = s
    drawDistribution()
    if (resumed || (changed && !busy && input.value.trim())) preview()
    const updates = s.updates ?? s.count
    $('#update-count').textContent =
      updates + (updates === 1 ? ' update' : ' updates')
    if (learning.open && timeline && timeline.events.length !== updates)
      loadWeights()
    const complete = ready.length === ids.length
    const pending = s.busy ?? !complete
    $('#models').textContent = complete ? 'Models' : 'Download models'
    for (const [i, selector] of ['#small', '#large'].entries()) {
      const active = s.active === ids[i] || s.message.startsWith(ids[i])
      $(selector).textContent = ready.includes(ids[i])
        ? 'Installed locally'
        : (i ? '15.2 GB' : '3.0 GB') +
          (active ? ' · ' + s.message.split(' · ').at(-1) : ' · Not installed')
    }
    $('#progress').textContent = complete
      ? 'Both models are ready for offline chat.'
      : pending
        ? s.message + ' — keep the server running.'
        : s.message
    $('#download').textContent = complete
      ? 'Installed'
      : pending
        ? 'Setup in progress…'
        : 'Download missing models'
    $('#download').disabled = pending || complete
    $('#state').textContent =
      ready.length === 2
        ? 'Local · 2 models ready'
        : (ready.length ? '3B ready · ' : '') +
          (s.message.includes('%') ? 'Downloading ' : '') +
          s.message
    $('#state').className = ready.length === 2 ? 'online' : ''
    $('#count').textContent = s.count + ' learned responses · saved locally'
  } catch {
    if (id === refreshId) power('offline')
  } finally {
    if (id === refreshId && ['starting', 'stopping'].includes(lifecycle))
      setTimeout(refresh, 250)
  }
  enable()
}

const learning = $('#learning')
const picker = $('#event')
let timeline
const featureLabels = [
  'Bias',
  'Length + history',
  'Reasoning',
  'Code',
  'Constraints',
]
const formatWeight = (v) =>
  Math.abs(v) < 1e-12
    ? '0.0000'
    : (v > 0 ? '+' : '−') +
      (Math.abs(v) < 0.00005
        ? Math.abs(v).toExponential(1)
        : Math.abs(v).toFixed(4))

function renderStep(index) {
  const { initial, events } = timeline
  const step = events[index]
  picker.selectedIndex = Math.max(index, 0)
  $('#earlier').disabled = index <= 0
  $('#newest').disabled = $('#later').disabled = index >= events.length - 1
  $('#event-caption').textContent = !step
    ? 'No rewards yet. Both models start at their initial weights.'
    : (index === events.length - 1
        ? 'Latest update'
        : 'Update ' + (index + 1) + ' of ' + events.length) +
      ' · ' +
      sizes[step.choice] +
      ' · Reward ' +
      num(step.total) +
      (step.reconstructed
        ? ' · Reconstructed from the saved rating. Earlier rating edits were not recorded.'
        : '')
  $('#weight-tables').innerHTML = initial
    .map((start, i) => {
      const selected = step?.choice === i
      const learned = step?.after[i] ?? start
      const rows = start
        .map((base, j) => {
          const delta = selected ? learned[j] - step.before[j] : 0
          const tone =
            Math.abs(delta) < 1e-12 ? 'flat' : delta > 0 ? 'up' : 'down'
          return (
            '<tr><th scope="row">' +
            featureLabels[j] +
            '</th><td>' +
            formatWeight(base) +
            '</td><td><b>' +
            formatWeight(learned[j]) +
            '</b></td><td class="' +
            tone +
            '">' +
            (tone === 'flat' ? '—' : formatWeight(delta)) +
            '</td></tr>'
          )
        })
        .join('')
      const count = step?.counts[i] ?? 0
      return (
        '<section class="weights-panel ' +
        (selected ? 'updated' : '') +
        '"><div><b>' +
        names[i] +
        ' · ' +
        sizes[i] +
        '</b><small>' +
        count +
        ' answer' +
        (count === 1 ? '' : 's') +
        (step ? (selected ? ' · Selected' : ' · Unchanged') : '') +
        '</small></div><table aria-label="' +
        names[i] +
        ' weights"><thead><tr><th>Feature</th><th>Initial</th><th>Learned</th><th>Change</th></tr></thead><tbody>' +
        rows +
        '</tbody></table></section>'
      )
    })
    .join('')
}
async function loadWeights() {
  try {
    const response = await fetch('/weights')
    if (!response.ok) throw Error('Restart the app server to load its weights.')
    const data = await response.json()
    const keep =
      timeline && picker.selectedIndex < timeline.events.length - 1
        ? picker.selectedIndex
        : -1
    timeline = data
    const options = data.events.map(
      (e, i) =>
        new Option(
          '#' +
            (i + 1) +
            ' · Answer ' +
            e.turn +
            ' · ' +
            sizes[e.choice] +
            ' · ' +
            (e.vote === 1
              ? 'Helpful'
              : e.vote === -1
                ? 'Unhelpful'
                : e.revision
                  ? 'Rating removed'
                  : 'Provisional') +
            ' · ' +
            num(e.total),
          i,
        ),
    )
    picker.replaceChildren(
      ...(options.length ? options : [new Option('Starting weights')]),
    )
    picker.disabled = !options.length
    renderStep(keep >= 0 && keep < options.length ? keep : options.length - 1)
  } catch (e) {
    $('#event-caption').textContent = e.message
  }
}
$('#show-weights').onclick = () => {
  timeline = null
  picker.disabled =
    $('#newest').disabled =
    $('#earlier').disabled =
    $('#later').disabled =
      true
  learning.showModal()
  loadWeights()
}
$('#dismiss-learning').onclick = () => learning.close()
picker.onchange = () => renderStep(picker.selectedIndex)
$('#earlier').onclick = () => renderStep(picker.selectedIndex - 1)
$('#later').onclick = () => renderStep(picker.selectedIndex + 1)
$('#newest').onclick = () => renderStep(timeline.events.length - 1)
let stats
function drawDistribution() {
  if (!stats) return
  const [a, b] = $('#window').selectedIndex ? stats.recent : stats.counts
  const percent = a + b ? Math.round((100 * a) / (a + b)) : 0
  $('#split i').style.width = percent + '%'
  $('#split').classList.toggle('empty', !a && !b)
  $('#share-small').textContent =
    '3B · ' + a + (a + b ? ' (' + percent + '%)' : '')
  $('#share-large').textContent =
    '24B · ' + b + (a + b ? ' (' + (100 - percent) + '%)' : '')
  $('#configure span').textContent =
    'α ' +
    stats.settings.alpha +
    ' · ' +
    stats.settings.exploration +
    '% forced'
}
$('#window').onchange = drawDistribution
const tuning = $('#tuning')
function showLevels() {
  $('#alpha-value').textContent = Number($('#alpha').value).toFixed(2)
  $('#exploration-value').textContent = $('#exploration').value + '%'
}
$('#alpha').oninput = $('#exploration').oninput = showLevels
$('#configure').onclick = () => {
  if (!stats) return
  $('#alpha').value = stats.settings.alpha
  $('#exploration').value = stats.settings.exploration
  $('#reset-policy').disabled = !stats.count || busy
  $('#tuning-error').textContent = ''
  showLevels()
  tuning.showModal()
}
$('#close-tuning').onclick = () => tuning.close()
async function updatePolicy(reset) {
  if (
    reset &&
    !confirm(
      'Archive all learned responses and reset both models? Previous answers will no longer accept ratings.',
    )
  )
    return
  try {
    if (reset) {
      await post('/reset', { confirm: 'reset weights' })
      latest = null
      for (const b of document.querySelectorAll(
        '.actions button:not(:last-of-type)',
      ))
        b.disabled = true
    } else
      await post('/settings', {
        alpha: Number($('#alpha').value),
        exploration: Number($('#exploration').value),
      })
    tuning.close()
    await refresh()
    if (!busy) preview()
  } catch (e) {
    $('#tuning-error').textContent = e.message
  }
}
$('#apply-settings').onclick = () => updatePolicy(false)
$('#reset-policy').onclick = () => updatePolicy(true)
refresh()
setInterval(refresh, 3000)
