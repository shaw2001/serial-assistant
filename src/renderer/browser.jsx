// The original controls remain the serial controller's single source of truth.
// The kit is mounted once. No log snapshots, messages or device data enter React.
import './app.mjs'
import { useLayoutEffect } from 'react'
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
  const connect = fields('connect'), send = fields('send'), sessionTabs = fields('tabs')
  const workspace = shell.querySelector('#su2-workspace')
  const receiveMode = find('.su-lh .su-seg'), sendMode = find('.su-send-seg')
  const pause = fields('pause'), clear = action('clear'), save = action('export')
  const sources = [connect, send, receiveMode, sendMode, pause, clear, save, sessionTabs]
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
  const tools = slot(pause, 'tools'), dock = slot(sessionTabs, 'sessions')
  // Dragging the lens or clicking the gutter of the group must never drag or
  // maximize the native window. The surrounding title bar remains draggable.
  for (const type of ['mousedown', 'dblclick']) dock.addEventListener(type, e => e.stopPropagation())
  function sessionState() {
    return [...sessionTabs.querySelectorAll('[data-session]')].map(button => ({
      id: button.dataset.session,
      name: button.querySelector('b').textContent,
      details: button.title,
      selected: button.getAttribute('aria-selected') === 'true',
      dot: button.querySelector('[data-tab-dot]').classList[1] || 'idle',
      unread: button.querySelector('[data-tab-unread]').textContent,
    }))
  }
  function chooseSession(id) {
    if (!fields('overlay').hidden) return
    // The hidden DOM is replaced on switch; always resolve the current control.
    const button = [...sessionTabs.querySelectorAll('[data-session]')].find(b => b.dataset.session === id)
    button?.click()
  }
  // The original radio control owns the directional arrows and Space. Home
  // and End remain the desktop app's first/last session shortcuts.
  dock.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        !e.target.closest('[role=radio]') || !['Home','End'].includes(e.key) || !fields('overlay').hidden) return
    const items = [...sessionTabs.querySelectorAll('[data-session]')]
    const options = [...dock.querySelectorAll('[role=radio]')]
    const index = e.key === 'Home' ? 0 : items.length - 1
    if (!items[index] || !options[index]) return
    e.preventDefault()
    options[index].focus()
    chooseSession(items[index].dataset.session)
  })
  let focusAfterClose = null
  function SessionDock({items}) {
    const current = items.find(item => item.selected)
    const options = items.map(item => ({
      value: item.id,
      'aria-label': item.details || item.name,
      label: <span className="su-kit-device" title={item.details} id={'su-kit-port-' + item.id}>
        <i aria-hidden="true" className={'su-status-dot ' + item.dot}/>
        <span className="su-kit-device-name">{item.name}</span>
        {item.unread && <span className="su-tab-unread" aria-hidden="true">{item.unread}</span>}
      </span>,
    }))
    useLayoutEffect(() => {
      if (!current) return
      // The upstream segmented control uses radios. The content is a named
      // region instead of a tabpanel when the enhanced control is mounted.
      workspace.setAttribute('role','region')
      workspace.setAttribute('aria-labelledby','su-kit-port-' + current.id)
      for (const button of dock.querySelectorAll('[role=radio]')) button.setAttribute('aria-controls', workspace.id)
      if (focusAfterClose && !items.some(item => item.id === focusAfterClose.id)) {
        const active = document.activeElement
        if (active === focusAfterClose.origin || active === document.body) {
          dock.querySelector('[role=radio][aria-checked=true]')?.focus()
        }
        focusAfterClose = null
      }
    })
    if (!current) return null
    return <>
      <GlassTabs aria-label="多串口会话" options={options} value={current.id} onValueChange={chooseSession}
        size="sm" className="su-kit-session-track" highlightClassName="bg-sky-100"/>
      {items.length > 1 && <button type="button" className="su-kit-session-close" data-kit-session-close=""
        aria-label={'关闭当前会话：' + current.name} title={'关闭当前会话：' + current.name}
        onClick={e => {
          if (e.detail > 1 || !fields('overlay').hidden) return
          const source = [...sessionTabs.querySelectorAll('[data-close-session]')]
            .find(button => button.dataset.closeSession === current.id)
          if (!source || source.hidden) return
          focusAfterClose = {id: current.id, origin: e.currentTarget}
          source.click()
        }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10m0-10L7 17"/></svg>
      </button>}
    </>
  }
  // Fail open for a React fault. The components themselves handle missing WebGL.
  function restore() {
    observer.disconnect()
    for (const source of sources) source.classList.remove('su-bridge-control')
    for (const host of mounts) host.remove()
    shell.classList.remove('su-with-kit')
    workspace.setAttribute('role','tabpanel')
    const selected = sessionTabs.querySelector('[aria-selected=true]')
    if (selected) workspace.setAttribute('aria-labelledby', selected.id)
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
    const items = sessionState()
    const snapshot = [connect.textContent, connect.disabled, connect.classList.contains('su-danger'),
      send.textContent, send.disabled, rx.value(), tx.value(), tx.items[0].disabled,
      pressed(pause), clear.disabled, save.disabled, pause.disabled, items]
    const key = JSON.stringify(snapshot)
    if (key === previous) return
    previous = key
    root.render(<>
      {createPortal(<SessionDock items={items}/>, dock)}
      {createPortal(<GlassButton material="tinted" size="sm"
        className={connect.classList.contains('su-danger') ? 'bg-rose-600 text-white' : 'bg-blue-600 text-white'}
        disabled={connect.disabled} onClick={() => connect.click()}>{connect.textContent}</GlassButton>, connection)}
      {createPortal(<GlassTabs aria-label="显示模式" options={rx.options} value={rx.value()}
        onValueChange={rx.choose}/>, receive)}
      {createPortal(<div className="su-kit-tabs" inert={tx.items[0].disabled} aria-disabled={tx.items[0].disabled}>
          <GlassTabs aria-label="发送格式" options={tx.options} value={tx.value()}
            onValueChange={tx.choose}/>
        </div>, format)}
      {createPortal(<GlassButton material="tinted" className="bg-blue-600 text-white"
        disabled={send.disabled} onClick={() => send.click()}>{send.textContent}</GlassButton>, transmit)}
      {createPortal(<Toolbar paused={pressed(pause)}/>, tools)}
    </>)
  }
  // Watch the fixed controls, never the log subtree. Batched backend updates
  // commonly repeat identical attributes; render only actual state changes.
  const observer = new MutationObserver(render)
  for (const node of [connect, send, ...rx.items, ...tx.items, pause, clear, save]) {
    observer.observe(node, {attributeFilter:['disabled','class','aria-pressed'], childList:true})
  }
  observer.observe(sessionTabs, {subtree:true, childList:true, attributes:true, attributeFilter:['aria-selected','title','class']})
  for (const source of sources) source.classList.add('su-bridge-control')
  shell.classList.add('su-with-kit')
  render()
}

installControls()
