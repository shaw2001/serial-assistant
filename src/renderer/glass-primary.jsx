// Enhance the fixed chrome only. The original browser controls keep ownership of
// serial settings, permissions, and actions. The engine never reads log contents.
import { createRoot } from 'react-dom/client'
import { createPortal, flushSync } from 'react-dom'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { Checkbox } from '@/components/liquid-glass/controls/Checkbox'

const icons = {
  'add-port':'M12 5v14M5 12h14',
  refresh:'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  profile:'M4 6h16M4 12h16M4 18h10',
  more:'M4 12h.1m7.9 0h.1m7.9 0h.1',
  'toggle-display':'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M17 7l1.4-1.4M7 17l-1.4 1.4M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  'log-theme':'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
  'expand-input':'M8 4H4v4M16 4h4v4M4 16v4h4m12-4v4h-4',
  'commands-io':'M3 8h18M3 16h18M7 4 3 8l4 4m10 0 4 4-4 4',
  'add-command':'M12 5v14M5 12h14',
  'toggle-rail':'M9 6l6 6-6 6',
}

export function installPrimaryGlass(shell = document.getElementById('sui2')) {
  const field = name => shell.querySelector('[data-el="' + name + '"]')
  const action = name => shell.querySelector('[data-action="' + name + '"]')
  const bits = [
    ['toggle-meta', '时间 / 方向', true],
    ['autoscroll', '自动滚动'],
    ['capture', '落盘'],
    ['wrap-lines', '自动折行'],
    ['show-meta', '时间 / 方向'],
    ['only-matches', '只看匹配'],
    ['highlight', '高亮关键字'],
    ['always-top', '窗口置顶'],
  ]
  const entries = []
  function slot(key, source, hiddenSource, kind, extra = {}) {
    if (!source || !hiddenSource) return
    const node = document.createElement('span')
    node.className = 'su-kit su-kit-primary'
    node.dataset.primaryKit = key
    node.title = hiddenSource.title
    for (const c of ['su-serial-only','su-rtt-only']) if (source.classList.contains(c)) node.classList.add(c)
    hiddenSource.before(node)
    entries.push({key, source, hiddenSource, node, kind, ...extra})
  }
  for (const key of [
    'add-port','refresh','params','rtt-settings','reconnect','profile','more',
    'log-theme','toggle-display','expand-input','periodic','commands-io','add-command','toggle-rail',
  ]) {
    const node = action(key)
    slot(key,node,node,'button')
  }
  for (const [key, label, pressed] of bits) {
    const source = pressed ? action(key) : field(key)
    const kind = ['wrap-lines','show-meta','only-matches','highlight'].includes(key) ? 'check' : 'switch'
    slot(key,source,pressed ? source : source?.closest('label'),kind,{label,pressed})
  }
  const directions = shell.querySelector('.su-filt')
  if (directions) slot('directions',directions,directions,'directions',{items:[...directions.querySelectorAll('button')]})

  function restore() {
    observer.disconnect()
    for (const entry of entries) {
      entry.hiddenSource.classList.remove('su-primary-source')
      entry.node.remove()
    }
    shell.removeEventListener('serial-chrome-state', render)
  }
  const root = createRoot(document.createElement('div'), {
    onUncaughtError(error) { restore(); console.error('Liquid Glass controls:', error) },
  })
  const checked = source => source.getAttribute('aria-pressed') === 'true'
  const permitted = () => field('overlay').hidden
  // Route actions through the original control, preserving browser change and
  // click semantics. These updates also catch a native capture toggle rollback.
  const onToggle = (entry,next) => {
    if (!permitted() || entry.source.disabled) return
    if (entry.pressed ? checked(entry.source) !== next : entry.source.checked !== next) {
      // Commit the user's visible intent before any asynchronous backend
      // rejection can restore the same previous checked prop in one batch.
      entry.source.click()
      flushSync(render)
    }
  }
  let previous
  function render() {
    const next = entries.map(({node,key,source,kind,pressed,label,items}) => {
      if (kind==='directions') return items.map(checked)
      node.hidden = source.hidden
      if (kind==='button') return [source.textContent,source.title,source.disabled,source.classList.contains('on'),
        source.getAttribute('aria-pressed'),source.getAttribute('aria-expanded') ??
          (key==='toggle-display' ? String(!field('display-pop').hidden) : undefined),
        source.hidden,source.getAttribute('aria-label'),source.getAttribute('aria-haspopup')]
      // Re-render when the session replaces checked properties without attributes.
      return [pressed ? checked(source) : source.checked,source.disabled,label]
    })
    const signature = JSON.stringify(next)
    if (signature === previous) return
    previous = signature
    root.render(<>{entries.map((entry,i) => {
      const key=JSON.stringify(next[i])
      if (entry.snapshot!==key) {
        entry.snapshot=key
        entry.portal=renderPortal(entry,next[i])
      }
      return entry.portal
    })}</>)
  }
  function renderPortal(entry,value) {
    const {key,kind,node,source,items}=entry
    if (kind==='directions') return createPortal(
      <GlassButtonGroup aria-label="按日志方向过滤" size="sm" material="clear">
        {items.map((button,index) => <GlassButtonGroupItem key={button.dataset.dir}
          aria-pressed={value[index]} title={button.textContent}
          onClick={() => permitted() && button.click()}>{button.textContent}</GlassButtonGroupItem>)}
      </GlassButtonGroup>, node,key)
    if (kind!=='button') {
      const [active,disabled,label]=value, Control = kind==='check' ? Checkbox : Switch
      return createPortal(<Control size="sm" color={key==='capture' ? '#b52f45' : undefined}
        label={label} checked={active} disabled={disabled}
        onChange={value => onToggle(entry,value)}/>,node,key)
    }
    const [caption,title,disabled,on,pressed,expanded,,ariaLabel,haspopup]=value
    const icon=icons[key], selected=on || pressed==='true'
    return createPortal(<GlassButton size="sm" material={selected ? 'tinted' : 'clear'}
      className={(selected ? 'bg-blue-600 text-white ' : '') + (icon ? 'w-8 !px-0' : 'su-kit-primary-label')}
      disabled={disabled} title={title} aria-label={ariaLabel || title || undefined}
      aria-pressed={pressed ?? (key==='periodic' ? String(on) : undefined)}
      aria-expanded={expanded}
      aria-haspopup={haspopup || undefined}
      onClick={() => permitted() && source.click()}>
      {icon ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon}/></svg> : caption}
    </GlassButton>, node,key)
  }
  const observer = new MutationObserver(render)
  for (const {source,hiddenSource,items} of entries) {
    observer.observe(source,{attributes:true,attributeFilter:['disabled','hidden','title','class','aria-label','aria-pressed','aria-expanded'],childList:true})
    for (const item of items || []) observer.observe(item,{attributes:true,attributeFilter:['aria-pressed']})
    hiddenSource.classList.add('su-primary-source')
  }
  observer.observe(field('display-pop'),{attributes:true,attributeFilter:['hidden']})
  shell.addEventListener('serial-chrome-state',render)
  render()
}
