// Presentation only. The native controls remain the dialog controller's state,
// including its validation, disabled states, and serial/RTT bridge operations.
import { useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { GlassCard } from '@/components/liquid-glass/glass-card'
import { GlassSelect } from '@/components/liquid-glass/glass-select'
import { GlassTabs } from '@/components/liquid-glass/glass-tabs'

const trim = node => node.textContent.trim()
const pressed = node => node.getAttribute('aria-pressed') === 'true'
const change = (node, value) => {
  if (node.disabled || value === null || node.value === value) return
  node.value = value
  node.dispatchEvent(new Event('change', {bubbles:true}))
}

export function installDialogGlass() {
  const shell = document.getElementById('sui2')
  const overlay = shell.querySelector('[data-el=overlay]')
  const modal = overlay.querySelector('.su-dialog')
  const display = shell.querySelector('[data-el=display-pop]')
  const more = shell.querySelector('[data-el=more-pop]')
  const scopes = [modal,display,more]
  for (const panel of scopes) panel.setAttribute('data-glass-skip','')
  const controls = new Map()
  const locations = new Map()
  let id = 0, previous = '', next = false, stopped = false
  const observer = new MutationObserver(schedule)
  const island = createRoot(document.createElement('div'), {onUncaughtError(error) {
    stopped = true
    observer.disconnect()
    shell.removeEventListener('change',schedule)
    for (const source of controls.keys()) source.classList.remove('su-glass-source')
    for (const record of controls.values()) record.target.remove()
    for (const [panel, target] of locations) {
      target.remove()
      panel.classList.remove('su-glass-panel')
    }
    console.error('Liquid Glass dialog:', error)
  }})
  function schedule() {
    if (stopped || next) return
    next = true
    queueMicrotask(() => {next = false; render()})
  }
  function decorate(panel) {
    if (locations.has(panel)) return locations.get(panel)
    const host = document.createElement('div')
    host.className = 'su-glass-decor'
    host.setAttribute('aria-hidden','true')
    host.setAttribute('data-glass-skip','')
    panel.prepend(host)
    locations.set(panel,host)
    return host
  }
  function slot(node,kind) {
    // The form's select labels wrap the input. A kit select has its own label;
    // replace the *whole* visual field, not the control inside its old label.
    const source = kind === 'select' ? node.closest('label') : node
    if (!source) return null
    let record = controls.get(source)
    if (!record) {
      const target = document.createElement(kind === 'button' ? 'span' : 'div')
      target.className = 'su-kit su-glass-field'
      if (source.classList.contains('full')) target.classList.add('full')
      if (source.classList.contains('su-serial-only')) target.classList.add('su-serial-only')
      if (kind === 'select') target.dataset.glassSelect = ''
      if (kind === 'tabs') target.classList.add('su-glass-kind')
      source.before(target)
      record = {key:++id,target,source}
      controls.set(source,record)
    }
    return record
  }
  function Field({record,children}) {
    useLayoutEffect(() => {
      const wasFocused = record.source.contains(document.activeElement)
      record.source.classList.add('su-glass-source')
      if (wasFocused) {
        const replacement = record.target.querySelector('[role=radio][aria-checked=true],button:not(:disabled)')
        replacement?.focus({preventScroll:true})
      }
    },[record])
    return children
  }
  function Panel({panel}) {
    useLayoutEffect(() => {
      panel.classList.add('su-glass-panel')
      return () => panel.classList.remove('su-glass-panel')
    },[panel])
    return <GlassCard className="su-glass-card rounded-[inherit]" tint={0.91} blur={3} aria-hidden="true"/>
  }
  function render() {
    const panels = scopes.filter(panel => !panel.closest('[hidden]'))
    const slots = [], active = new Set()
    for (const panel of panels) {
      for (const node of panel.querySelectorAll('.su-kind-seg')) {
        const record = slot(node,'tabs')
        const buttons = [...node.querySelectorAll('[data-new-kind]')]
        active.add(record.source)
        const options = buttons.map(button => ({value:button.dataset.newKind,label:trim(button)}))
        const value = buttons.find(pressed)?.dataset.newKind ?? null
        slots.push({record,data:['tabs',value],html:<GlassTabs size="sm" aria-label="连接类型" options={options} value={value}
          onValueChange={v=>buttons.find(b=>b.dataset.newKind===v)?.click()}/>})
      }
      for (const node of panel.querySelectorAll('select')) {
        if (node.closest('.su-kit') || node.closest('[hidden]')) continue
        const record = slot(node,'select')
        if (!record) continue
        active.add(record.source)
        const label = [...record.source.childNodes].filter(n=>n !== node).map(trim).join(' ').trim()
        const options = [...node.options].map(o=>({value:o.value,label:trim(o),disabled:o.disabled}))
        slots.push({record,data:['select',node.value,node.disabled,label,options],html:<GlassSelect
          label={label} options={options} value={node.selectedIndex < 0 ? null : node.value} disabled={node.disabled}
          className="w-full min-w-0" onValueChange={v=>change(node,v)} />})
      }
      for (const node of panel.querySelectorAll('button[data-action],button[data-confirm-close-session]')) {
        if (node.closest('.su-kit') || node.closest('[hidden]')) continue
        const record = slot(node,'button'), danger = node.classList.contains('su-danger') || node.hasAttribute('data-confirm-close-session'), solid = node.classList.contains('su-primary')
        active.add(record.source)
        const label = trim(node), accessible = node.getAttribute('aria-label') || label, title = node.title
        const paths = [...node.querySelectorAll('svg path')].map(path=>path.getAttribute('d'))
        const icon = paths.length ? <svg viewBox="0 0 24 24" aria-hidden="true">{paths.map((d,i)=><path key={i} d={d}/>)}</svg> : null
        slots.push({record,data:['button',label,accessible,title,danger,solid,node.disabled],html:<GlassButton
          size="sm" material="tinted" className={danger ? 'bg-rose-600 text-white' : solid ? 'bg-blue-600 text-white' : 'bg-white text-neutral-900'}
          aria-label={accessible} title={title || undefined} icon={icon} iconPosition="start"
          disabled={node.disabled} onClick={()=>node.click()}>{label}</GlassButton>})
      }
    }
    for (const [source,record] of controls) {
      if (active.has(source)) continue
      source.classList.remove('su-glass-source')
      // Let React dispose the view before detaching its host when closing a
      // panel. Detached old modal bodies are released after this commit.
      record.target.hidden = true
      controls.delete(source)
      retire.push(record.target)
    }
    const snapshot = JSON.stringify([panels.map(p=>p.className.split(' ')[0]),slots.map(({record,data})=>[record.key,data])])
    if (snapshot === previous) return
    previous = snapshot
    island.render(<>
      <Cleanup/>
      {panels.map(panel=>createPortal(<Panel panel={panel}/>,decorate(panel),panel.getAttribute('data-el') || 'modal'))}
      {slots.map(({record,html})=>createPortal(<Field record={record}>{html}</Field>,record.target,record.key))}
    </>)
  }
  const retire = []
  function Cleanup() {
    useLayoutEffect(() => { for (const target of retire.splice(0)) target.remove() })
    return null
  }
  for (const section of [overlay,display,more]) {
    observer.observe(section,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','hidden','title','aria-pressed']})
  }
  shell.addEventListener('change',schedule)
  render()
}
