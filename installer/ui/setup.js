const { core, event, window: win } = window.__TAURI__
const $ = id => document.getElementById(id), root = document.documentElement
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
let info, step = 'loading'

// The logo is the progress bar: 0 two circles apart, 1 overlapped with the almond between them.
let met = 0, want = 0, frame = 0
function draw() {
  const d = 150 - 86 * met, disc = x => `M${x - 128} 256a128 128 0 1 1 256 0a128 128 0 1 1-256 0Z`
  $('discs').setAttribute('d', disc(256 - d) + disc(256 + d))
  const k = Math.max(0, met * 4 - 3)
  $('almond').setAttribute('transform', `translate(256 256) scale(${k}) translate(-256 -256)`)
}
function tick() {
  frame = 0
  met += (want - met) * (calm ? 1 : .13)
  if (Math.abs(want - met) > .002) wake(); else met = want
  draw()
}
const wake = () => { frame ||= requestAnimationFrame(tick) }
const meet = v => { want = v; wake() }

function show(next, title, text, button) {
  step = next; root.dataset.step = next
  $('title').textContent = title; $('text').textContent = text
  if (button) { $('go').textContent = button; $('go').focus({ preventScroll: true }) }
}
function progress(p) { const n = Math.round(p * 100); $('percent').textContent = n + '%'; $('percent').setAttribute('aria-valuenow', n); meet(p) }
const fail = e => { meet(.12); show('error', 'That did not work', String(e?.message ?? e), 'Try again') }

async function begin() {
  try {
    info = await core.invoke('info')
    if (!info.ready) return fail('This setup file does not contain the app.')
    if (info.running) { show('waiting', 'Conjunct is open', 'Let any running reply finish, then close it to continue.', 'I closed it'); return meet(.35) }
    $('dir').textContent = info.dir
    const same = info.installed === info.version
    show('ready', info.installed ? (same ? 'Reinstall Conjunct' : 'Update Conjunct') : 'Conjunct', info.installed ? (same ? `Version ${info.version} is already installed. Your chats and settings stay.` : `Version ${info.installed} to ${info.version}. Your chats and settings stay.`) : info.renamed ? 'The new name for VisionCode. Your chats and settings stay.' : 'All your AIs in one place.', info.installed ? (same ? 'Reinstall' : 'Update') : 'Install')
    meet(1)
  } catch (e) { fail(e) }
}
async function install() {
  show('installing', info.installed ? 'Updating' : 'Installing', 'This usually takes a few seconds.'); progress(0)
  try { await core.invoke('install', { desktop: $('desktop').checked }); progress(1); show('done', 'Ready when you are', 'Conjunct is installed.', 'Open Conjunct') } catch (e) { fail(e) }
}
$('go').onclick = () => {
  if (step === 'ready') install()
  else if (step === 'done') core.invoke('launch').catch(fail)
  else if (step !== 'installing') begin()
}
$('min').onclick = () => win.getCurrentWindow().minimize()
$('close').onclick = () => win.getCurrentWindow().close()
event.listen('progress', e => { if (step === 'installing') progress(e.payload) })
draw(); begin()
