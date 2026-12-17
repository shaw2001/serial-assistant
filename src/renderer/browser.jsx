// The original controls remain the serial controller's single source of truth.
// The kit is mounted once. No log snapshots, messages or device data enter React.
import './app.mjs'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { GlassTabs } from '@/components/liquid-glass/glass-tabs'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group'

function installControls() {
  const shell = document.getElementById('sui2')
  const find = selector => shell.querySelector(selector)
  const fields = name => find('[data-el="' + name + '"]')
  const action = name => find('[data-action="' + name + '"]')
  const connect = fields('connect'), send = fields('send'), terminal = fields('terminal-toggle')
  const receiveMode = find('.su-lh .su-seg'), sendMode = find('.su-send-seg')
  const pause = fields('pause'), clear = action('clear'), save = action('export')
  const sources = [connect, send, receiveMode, sendMode, pause, clear, save]
  const pressed = node => node.getAttribute('aria-pressed') === 'true'
  const group = (element, key) => {
    const items = [...element.querySelectorAll('button[data-' + key + ']')]
    return {
      items,
      options: items.map(item => ({value: item.getAttribute('data-' + key), label: item.textContent})),
      choose: value => items.find(item => item.getAttribute('data-' + key) === value)?.click(),
      value: () => items.find(pressed)?.getAttribute('data-' + key) ?? null,
    }
  }
  const rx = group(receiveMode, 'mode'), tx = group(sendMode, 'send-mode')
  const mounts = []
  function slot(node, name) {
    const host = document.createElement('div')
    host.className = 'su-kit'
    host.dataset.control = name
    node.before(host)
    mounts.push(host)
    return host
  }
  const connection = slot(connect, 'connect'), transmit = slot(send, 'send')
  const receive = slot(receiveMode, 'mode'), format = slot(sendMode, 'format')
  const tools = slot(pause, 'tools')
  // Fail open for a React fault. The components themselves handle missing WebGL.
  function restore() {
    observer.disconnect()
    for (const source of sources) source.classList.remove('su-bridge-control')
    for (const host of mounts) host.remove()
    shell.classList.remove('su-with-kit')
  }
  const root = createRoot(document.createElement('div'), {
    onUncaughtError(error) { restore(); console.error('Liquid Glass:', error) },
  })
  function Toolbar({paused}) {
    const icon = (node, path) => (
      <GlassButtonGroupItem aria-label={node.title} title={node.title}
        aria-pressed={node === pause ? paused : undefined} disabled={node.disabled}
        className="!px-0" onClick={() => node.click()}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={path}/></svg>
      </GlassButtonGroupItem>
    )
    return <GlassButtonGroup aria-label="日志操作" material="clear">
      {icon(pause, paused ? 'M7 5l12 7-12 7Z' : 'M9 6v12M15 6v12')}
      {icon(clear, 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13')}
      {icon(save, 'M12 4v11M7 10l5 5 5-5M5 20h14')}
    </GlassButtonGroup>
  }
  let previous
  function render() {
    const live = pressed(terminal)
    const snapshot = [connect.textContent, connect.disabled, connect.classList.contains('su-danger'),
      send.textContent, send.disabled, rx.value(), tx.value(), tx.items[0].disabled,
      live, terminal.disabled, pressed(pause), clear.disabled, save.disabled, pause.disabled].join('|')
    if (snapshot === previous) return
    previous = snapshot
    root.render(<>
      {createPortal(<GlassButton material="tinted" size="sm"
        className={connect.classList.contains('su-danger') ? 'bg-rose-600 text-white' : 'bg-blue-600 text-white'}
        disabled={connect.disabled} onClick={() => connect.click()}>{connect.textContent}</GlassButton>, connection)}
      {createPortal(<GlassTabs aria-label="显示模式" options={rx.options} value={rx.value()}
        onValueChange={rx.choose}/>, receive)}
      {createPortal(<>
        <div className="su-kit-tabs" inert={tx.items[0].disabled} aria-disabled={tx.items[0].disabled}>
          <GlassTabs aria-label="发送格式" options={tx.options} value={tx.value()}
            onValueChange={tx.choose}/>
        </div>
        {/* Terminal is a deliberate press, never activated by arrowing through the radios. */}
        <GlassButton material="tinted" className={live ? 'bg-amber-400 text-neutral-950' : 'bg-white text-neutral-900'}
          title={terminal.title} aria-pressed={live} disabled={terminal.disabled}
          onClick={() => terminal.click()}>终端</GlassButton>
      </>, format)}
      {createPortal(<GlassButton material="tinted" className="bg-blue-600 text-white"
        disabled={send.disabled} onClick={() => send.click()}>{send.textContent}</GlassButton>, transmit)}
      {createPortal(<Toolbar paused={pressed(pause)}/>, tools)}
    </>)
  }
  // Watch the fixed controls, never the log subtree. Batched backend updates
  // commonly repeat identical attributes; render only actual state changes.
  const observer = new MutationObserver(render)
  for (const node of [connect, send, terminal, ...rx.items, ...tx.items, pause, clear, save]) {
    observer.observe(node, {attributeFilter:['disabled','class','aria-pressed'], childList:true})
  }
  for (const source of sources) source.classList.add('su-bridge-control')
  shell.classList.add('su-with-kit')
  render()
}

installControls()
