// Bridge the pinned Liquid Glass Select to the existing native-control state.
// Device option IDs, defaults, change events and validators remain owned by app.mjs.
import { useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { createPortal } from 'react-dom'
import { GlassSelect } from '@/components/liquid-glass/glass-select'

export const hasPopupLayer = () => typeof HTMLElement.prototype.showPopover === 'function'

const readOptions = node => [...node.options].map(o=>({
  value:o.value,label:o.textContent.trim(),disabled:o.disabled || !!o.closest('optgroup[disabled]'),
}))

export function selectState(node, label, options=readOptions(node)) {
  return {label,value:node.selectedIndex < 0 ? null : node.value,disabled:node.disabled,options}
}

export function RoutedGlassSelect({node,state,compact=false}) {
  const wrap = useRef(null)
  useLayoutEffect(() => {
    const trigger = wrap.current?.querySelector('[role=combobox]')
    if (!trigger) return
    const value = state.options.find(option=>option.value===state.value)?.label || state.label
    const hint = state.detail && !value.includes(state.detail) ? ' · ' + state.detail : ''
    trigger.title = (value === state.label ? state.label : state.label + '：' + value) + hint
    trigger.setAttribute('aria-description',value + hint)
    if (node.dataset.el==='port' && state.value && value.startsWith(state.value+' · ')) {
      trigger.setAttribute('data-short-port',state.value)
    } else trigger.removeAttribute('data-short-port')
  },[state,node])
  return <div ref={wrap} className={compact ? 'su-kit-select-inline' : 'su-kit-select-form'}>
    <GlassSelect {...state} className="w-full min-w-0" tempo="quick"
      onValueChange={value=>{
        if (!node.isConnected || node.disabled || value === null || ![...node.options].some(o=>o.value===value && !o.disabled && !o.closest('optgroup[disabled]'))) return
        if (node.value === value) return
        node.value = value
        node.dispatchEvent(new Event('change',{bubbles:true}))
      }}/>
  </div>
}

// Only the seven real top-level selects. The send-mode select is a hidden model
// input for GlassTabs and must not become a second interactive format picker.
const controls = {
  port:'当前设备',baud:'波特率','receive-encoding':'接收编码', history:'发送历史',
  encoding:'发送编码',ending:'行尾','command-group':'指令分组',
}

export function installMainSelects() {
  if (!hasPopupLayer()) return // Older engines keep accessible native selects.
  const shell=document.getElementById('sui2')
  const entries=Object.entries(controls).map(([key,label])=>{
    const node=shell.querySelector('[data-el="'+key+'"]')
    const source=node.closest('label')||node
    const meta=key==='port' ? source.querySelector('[data-el=port-meta]') : null
    const host=document.createElement('div')
    host.className='su-kit su-main-dropdown'
    host.dataset.dropdown=key
    if (source.classList.contains('su-serial-only')) host.classList.add('su-serial-only')
    source.before(host)
    return {key,label,node,source,host,meta}
  })
  let last=[],scheduled=false
  // State snapshots can change every receive batch. Read dynamic option text
  // only when the original app actually replaces/edits that option list.
  const choices=new Map()
  const observer=new MutationObserver(changes=>{
    for(const change of changes){
      const owner=change.target.nodeType===1 ? change.target : change.target.parentElement
      const select=owner?.closest('select')
      if(select && (owner!==select || change.type!=='attributes')) choices.delete(select)
    }
    schedule()
  })
  const root=createRoot(document.createElement('div'), {onUncaughtError(error){
    observer.disconnect()
    shell.removeEventListener('change',schedule)
    shell.removeEventListener('serial-chrome-state',schedule)
    for (const {source,host} of entries) {
      source.classList.remove('su-glass-source')
      host.remove()
    }
    console.error('Liquid Glass select:',error)
  }})
  function Field({entry,state}) {
    const {node,source,key}=entry
    useLayoutEffect(()=>{
      const focused=source.contains(document.activeElement)
      source.classList.add('su-glass-source')
      if(focused)entry.host.querySelector('[role=combobox]')?.focus({preventScroll:true})
    },[entry])
    return <>
      <RoutedGlassSelect node={node} state={state} compact/>
      {key==='history' && <svg className="su-dropdown-history-mark" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>
      </svg>}
    </>
  }
  function render(){
    const states=entries.map(({node,label,key,meta})=>{
      if(!choices.has(node))choices.set(node,readOptions(node))
      const state=selectState(node,label,choices.get(node))
      if(key==='history')state.disabled ||= state.options.length<=1
      if(meta)state.detail=meta.title || meta.textContent
      return state
    })
    if(states.every(({value,disabled,options,detail},i)=>{
      const previous=last[i]
      return previous?.value===value && previous?.disabled===disabled &&
        previous?.options===options && previous?.detail===detail
    }))return
    last=states
    root.render(<>{entries.map((entry,i)=>createPortal(<Field entry={entry} state={states[i]}/>,entry.host,entry.key))}</>)
  }
  function schedule(){
    if(!scheduled){scheduled=true;queueMicrotask(()=>{scheduled=false;render()})}
  }
  for(const {node,meta} of entries){
    observer.observe(node,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['disabled','label','selected']})
    if(meta)observer.observe(meta,{childList:true,attributes:true,attributeFilter:['title']})
  }
  shell.addEventListener('change',schedule)
  shell.addEventListener('serial-chrome-state',schedule)
  render()
}
