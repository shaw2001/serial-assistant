import {LogModel,toHex} from './model.mjs';
import {LOG_PAGE,LOG_TAIL,logWindow,unreadCount} from './log-window.mjs';
import {groupKeys,groupLabel,parseCommandsFile,applyImport,exportJSON,exportCSV,templateCommands} from './commands-io.mjs';
import {compileSearch,MAX_DECORATIONS} from './search.mjs';
import {startCompletion,advanceCompletion} from './completion.mjs';
import {cleanText} from './display.mjs';
import {LEVELS,LEVEL_NAMES,LEVEL_DEFAULTS,logLevel,normalizeLevelColors,normalizeLogTheme} from './levels.mjs';
import {createShellCompletion} from './shell-completion.mjs';
import {RTT_DEFAULTS,normalizeRTT,validateRTT,rttSummary,rttLabel,rttCommand,rttFieldsHTML,readRTTFields,rttNote,rttReadOnlyOptions} from './rtt.mjs';
let logTheme='light',levelColors=normalizeLevelColors(),renderCost=0,lastRender=0,jlinkDefaults=normalizeRTT(RTT_DEFAULTS),newKind='serial';
const isRTT=s=>s?.kind==='rtt';
const rttReadOnly=s=>isRTT(s)&&rttReadOnlyOptions(s.rtt);
const root=document.getElementById('sui2'),api=window.serialAPI;
const el=n=>root.querySelector('[data-el="'+n+'"]');
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(1)+' MiB';
const stamp=s=>{const d=new Date(s);if(Number.isNaN(d.getTime()))return '';const p=n=>String(n).padStart(2,'0');return p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds())+'.'+String(d.getMilliseconds()).padStart(3,'0');};
let sessions=[],state,ports=[],commands={},saveTimer,noticeTimer,previewNonce=0,dialogOrigin,dialogSession,imported,alwaysTop=false,inputComposing=false,rememberInput=false,autoUpdate=false,logsDirectory='';
const uuid=()=>crypto.randomUUID?.()||'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=crypto.getRandomValues(new Uint8Array(1))[0]&15;return (c==='x'?n:(n&3)|8).toString(16);});
// Single solid-white theme; the old dark-mode preference is discarded.
try{localStorage.removeItem('sa-theme');if(localStorage.getItem('sa-rail')==='off')root.classList.add('su-rail-off');}catch{}
if(document.fonts&&document.fonts.load)document.fonts.load('14px "OPPO Sans UI"').catch(()=>{});
function paintStats(){if(!state)return;const total=(state.backend?.rx||0)+(state.backend?.tx||0),now=Date.now();if(!state.rateAt){state.rateAt=now;state.rateBytes=total;state.rate=0;}else if(now-state.rateAt>=1000){state.rate=Math.max(0,(total-state.rateBytes)*1000/(now-state.rateAt));state.rateBytes=total;state.rateAt=now;}const rate=el('rate'),up=el('uptime');if(rate)rate.textContent=!state.rate||state.rate<1?'0 B/s':state.rate<1024?Math.round(state.rate)+' B/s':state.rate<1048576?(state.rate/1024).toFixed(1)+' KB/s':(state.rate/1048576).toFixed(1)+' MB/s';if(up){const sec=state.connectedAt?Math.floor((now-state.connectedAt)/1000):0,p=n=>String(n).padStart(2,'0');up.textContent=p(Math.floor(sec/3600))+':'+p(Math.floor(sec/60)%60)+':'+p(sec%60);}}
setInterval(paintStats,1000);
const parity={none:'N',even:'E',odd:'O',mark:'M',space:'S'};
function newSession(saved={}){return{id:'session-'+uuid(),path:'',baud:'115200',customBaud:'250000',params:{data:8,parity:'none',stop:1,flow:'none'},receiveEncoding:'utf-8',receiveNewline:'auto',wrapLines:false,showMeta:true,logFontSize:'13',draft:{content:'',mode:'text',encoding:'utf-8',ending:'crlf'},history:[],mode:'text',group:'rtt',interval:'1000',highlight:true,onlyMatches:false,autoscroll:true,query:'',kind:'serial',rtt:null,...saved,capture:saved.capture===true&&saved.privacyVersion===1,status:'disconnected',model:new LogModel(saved.receiveEncoding||'utf-8',saved.receiveNewline||'auto'),backend:{rx:0,tx:0,errors:0,recorded:0,viewDropped:0,captureDropped:0,trimmed:0},paused:false,frozen:null,currentHit:null,hit:-1,unread:0,sending:false,draftRevision:0,histIndex:-1,histDraft:null,periodic:null,payloadValid:false,payloadBytes:[],everOpened:false,clearCutoff:0,dirty:false,tailExpanded:false};}
const shell=createShellCompletion({
  send:(id,payload)=>api.send(id,payload),
  changed:s=>{if(s===state)updatePreview();},
  notice:(s,text)=>{if(s===state)notify(text);},
  adopt:(s,prefix,line,revision)=>{
    if(s.draftRevision!==revision||s.draft.content!==prefix)return;
    s.draftRevision++;
    s.draft.content=line;
    if(s===state){const x=el('input');x.value=line;x.setSelectionRange(line.length,line.length);updatePreview();}
    autosave();
  }
});
function notify(text,ms=5500){el('notice').textContent=text;el('notice').hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>el('notice').hidden=true,ms);}
function serialize(){return{schema:1,activeId:state?.id,devices:sessions.map(s=>({id:s.id,path:s.path,baud:validBaud(s)?s.baud:s.lastGoodBaud||'115200',customBaud:s.customBaud,params:s.params,receiveEncoding:s.receiveEncoding,receiveNewline:s.receiveNewline,wrapLines:s.wrapLines,showMeta:s.showMeta,logFontSize:s.logFontSize,draft:rememberInput?s.draft:{...s.draft,content:''},history:rememberInput?s.history.slice(0,100):[],mode:s.mode,capture:s.capture,group:s.group,interval:s.interval,highlight:s.highlight,onlyMatches:s.onlyMatches,autoscroll:s.autoscroll,...(isRTT(s)?{kind:'rtt',rtt:normalizeRTT(s.rtt)}:{})})),commands,ui:{alwaysTop,rememberInput,autoUpdate,privacyVersion:1,jlink:jlinkDefaults,logTheme,levelColors}};}
function save(){clearTimeout(saveTimer);return api.saveConfig(serialize());}
function autosave(){clearTimeout(saveTimer);saveTimer=setTimeout(()=>save().catch(e=>notify('配置未保存：'+e.message)),250);}
function saveFields(){if(!state)return;if(state.draft.content!==el('input').value)state.draftRevision++;state.draft={content:el('input').value,mode:el('send-mode').value,encoding:el('encoding').value,ending:el('ending').value};state.interval=el('interval').value;state.query=el('search').value.trim();if(el('command-group').value!=='all')state.group=el('command-group').value;state.highlight=el('highlight').checked;state.onlyMatches=el('only-matches').checked;state.autoscroll=el('autoscroll').checked;}
const busy=s=>['opening','connected','closing'].includes(s.status);
const validBaud=s=>/^\d+$/.test(s.baud)&&Number(s.baud)>=1&&Number(s.baud)<=12000000;
function renderTabs(){el('tabs').innerHTML=sessions.map(s=>'<div class="su-tab-wrap'+(s===state?' active':'')+'"><button type="button" class="su-tab" role="tab" id="tab-'+s.id+'" aria-controls="su2-workspace" aria-selected="'+(s===state)+'" data-session="'+s.id+'"><span class="su-status-dot" data-tab-dot="'+s.id+'"></span><b>'+esc(s.path||'新会话')+'</b><span class="su-tab-status" data-tab-status="'+s.id+'"></span><span class="su-tab-unread" data-tab-unread="'+s.id+'"></span></button><button type="button" class="su-tab-close" data-close-session="'+s.id+'" aria-label="关闭 '+esc(s.path||'当前')+' 会话" '+(sessions.length===1?'hidden':'')+'>×</button></div>').join('');el('session-count').textContent=sessions.length+' / 4 个设备';el('add-port').disabled=sessions.length>=4;if(!root.classList.contains('su-with-kit'))root.querySelector('#su2-workspace').setAttribute('aria-labelledby','tab-'+state.id);updateTabs();}
function updateTabs(){
  const tabs=el('tabs');
  const statuses={disconnected:'未连接',opening:'连接中',connected:'已连接',closing:'关闭中',error:'已断开'};
  for(const wrap of tabs.children){
    const tb=wrap.querySelector('[data-session]'),s=sessions.find(item=>item.id===tb?.dataset.session);
    if(!s)continue;
    const dot=tb.querySelector('[data-tab-dot]'),dotClass='su-status-dot '+(s.status==='connected'?'ok':s.status==='error'?'err':'idle');
    if(dot.className!==dotClass)dot.className=dotClass;
    const error=s.status==='error';if(wrap.classList.contains('is-error')!==error)wrap.classList.toggle('is-error',error);
    const status=tb.querySelector('[data-tab-status]'),statusText=statuses[s.status]||'';
    if(status.textContent!==statusText)status.textContent=statusText;
    const unread=tb.querySelector('[data-tab-unread]'),unreadText=s.unread?(s.unread>99?'99+':String(s.unread)):'';
    if(unread.textContent!==unreadText)unread.textContent=unreadText;
    const title=(s.path||'新会话')+' · '+statusText+(s.unread?' · '+s.unread+' 条未读':'');
    if(tb.title!==title)tb.title=title;
  }
}
function renderPorts(){const known=ports.map(p=>p.path);el('port').innerHTML='<option value="">'+(ports.length?'请选择串口':'未发现串口 · 可刷新或手动输入')+'</option>'+ports.map(p=>'<option value="'+esc(p.path)+'" '+(sessions.some(s=>s!==state&&s.path===p.path)?'disabled':'')+'>'+esc(p.path)+'</option>').join('')+(state.path&&!known.includes(state.path)?'<option value="'+esc(state.path)+'">'+esc(state.path)+' · 手动或未在列表中</option>':'');el('port').value=state.path;const meta=el('port-meta'),cur=ports.find(p=>p.path===state.path);if(meta)meta.textContent=cur?(cur.friendlyName||cur.manufacturer||''):(state.path?'未在列表中':'');if(meta)meta.title=meta.textContent;}
function mount(){const s=state;s.unread=0;renderTabs();renderPorts();const common=[...el('baud').options].some(o=>o.value===s.baud);el('baud').value=common?s.baud:'custom';el('custom-baud').value=common?s.customBaud:s.baud;el('custom-baud-field').hidden=common;for(const[k,n]of [['content','input'],['mode','send-mode'],['encoding','encoding'],['ending','ending']])el(n).value=s.draft[k];el('receive-encoding').value=s.receiveEncoding;el('receive-newline').value=s.receiveNewline;el('wrap-lines').checked=s.wrapLines;el('show-meta').checked=s.showMeta;el('log-font-size').value=s.logFontSize;displaySettings();el('interval').value=s.interval;el('command-group').value=commandView==='all'?'all':s.group;el('search').value=s.query;el('capture').checked=s.capture;for(const n of ['highlight','autoscroll'])el(n).checked=s[n];el('only-matches').checked=s.onlyMatches;root.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===s.mode)));el('params-summary').textContent=s.params.data+parity[s.params.parity]+s.params.stop+' · '+({none:'无流控',rtscts:'RTS/CTS',xonxoff:'XON/XOFF'})[s.params.flow];el('send-target').textContent=rttReadOnly(s)?'J-Link RTT（只读）':isRTT(s)?'RTT 下行通道 '+normalizeRTT(s.rtt).channel:s.path||'未选择';el('send-target').title=rttReadOnly(s)?'JLinkRTTLogger 后端只接收日志':isRTT(s)?'发送到 J-Link RTT 下行通道 '+normalizeRTT(s.rtt).channel+'（'+s.path+'）':s.path?'发送到 '+s.path:'未选择串口';el('command-hint').textContent=rttReadOnly(s)?'J-Link RTT 会话只读，快捷指令不会发送。':isRTT(s)?'指令发送到 J-Link RTT 下行通道 '+normalizeRTT(s.rtt).channel+'。':'指令仅发送到当前串口 '+(s.path||'（未选择）')+'。';renderCommands();renderHistory();renderLogs(true);updateUI();updatePreview();}
function switchTo(id){const next=sessions.find(s=>s.id===id);if(!next||next===state)return;saveFields();state=next;mount();autosave();}
function updateUI(){const s=state,remote=shell.block(s);el('connect').textContent=({opening:'连接中…',closing:'关闭中…',connected:'断开'})[s.status]||'连接';el('connect').disabled=['opening','closing'].includes(s.status)||(!busy(s)&&(!s.path||!validBaud(s)));el('connect').classList.toggle('su-primary',s.status!=='connected');el('connect').classList.toggle('su-danger',s.status==='connected');el('status').textContent=({disconnected:'未连接',opening:'正在连接',connected:'已连接 · '+(isRTT(s)&&s.rtt?rttSummary(normalizeRTT(s.rtt)):s.path),closing:'正在关闭',error:'设备已断开'})[s.status];el('status-dot').classList.toggle('connected',s.status==='connected');el('port').disabled=busy(s);for(const n of ['baud','custom-baud'])el(n).disabled=['opening','closing'].includes(s.status);el('reconnect').hidden=s.status!=='connected'||Number(s.baud)===s.connectedBaud;el('reconnect').disabled=!validBaud(s)||s.sending;root.querySelector('[data-action="manual-port"]').disabled=busy(s);el('baud-error').hidden=validBaud(s);el('baud-error').textContent='自定义波特率请输入 1–12000000 的整数，实际支持范围由驱动和硬件决定。';for(const n of ['input','send-mode','encoding','ending','interval','history'])el(n).disabled=!!s.periodic;el('input').readOnly=shell.waiting(s);el('send-mode').disabled=!!s.periodic||!!remote;el('history').disabled=!!s.periodic||!!remote;el('input').placeholder=s.draft.mode==='text'?'输入指令，Tab 补全 · Enter 发送 · Shift+Enter 换行 · ↑↓ 历史':'输入十六进制字节，Enter 发送 · Shift+Enter 换行';el('keyboard-hint').textContent=(s.draft.mode==='text'?'Tab 补全 · ':'')+'Enter 发送 · Shift+Enter 换行 · ↑↓ 历史';el('preview-label').textContent='最终字节';el('encoding').disabled=!!s.periodic||!!remote||s.draft.mode==='hex';el('send').disabled=s.status!=='connected'||!s.payloadValid||!!s.periodic||s.sending||!!(remote&&!shell.wire(s,s.draft));el('send').textContent=s.sending?'发送中…':remote?.phase==='ready'?'执行':'发送';el('periodic').classList.toggle('on',!!s.periodic);el('periodic').title=s.periodic?'停止周期发送':'开始周期发送';el('periodic').disabled=!s.periodic&&(s.status!=='connected'||!s.payloadValid||s.sending||s.periodicChanging||!!remote);el('periodic-note').hidden=!s.periodic;el('periodic-note').textContent=s.periodic?'已发送 '+s.periodic.count+' 次 · 跳过 '+s.periodic.skipped+' 次':'';root.querySelectorAll('[data-command-send]').forEach(b=>b.disabled=s.status!=='connected'||!!s.periodic||s.sending||!!remote);root.querySelectorAll('[data-command-fill]').forEach(b=>b.disabled=!!s.periodic||!!remote);el('receive-encoding').disabled=s.paused;el('receive-newline').disabled=s.paused;el('pause').title=s.paused?'恢复显示':'暂停显示';el('pause').setAttribute('aria-label',s.paused?'恢复显示':'暂停显示');el('pause').setAttribute('aria-pressed',String(s.paused));el('pause-banner').hidden=!s.paused;el('pause-text').textContent='显示已暂停，接收与保存继续。';el('rx').textContent=size(s.backend.rx);el('tx').textContent=size(s.backend.tx);{const o=el('overflow'),n=(s.backend.overruns||0),f=(s.backend.frameErrors||0)+(s.backend.parityErrors||0);o.hidden=!(n||f);o.textContent=n?'溢出 '+n:'线路错误 '+f;o.title='驱动/硬件接收溢出 '+n+' 次（可能丢失数据）；帧错误 '+(s.backend.frameErrors||0)+' 次；校验错误 '+(s.backend.parityErrors||0)+' 次'+(s.backend.rxQueue?'；驱动接收缓冲 '+Math.round(s.backend.rxQueue/1024)+' KiB，峰值占用 '+Math.round((s.backend.inQueueMax||0)/1024)+' KiB':'');}el('session-info').textContent=(s.path||'本地运行')+' · '+(s.backend.history??0)+' 条可保存'+(s.backend.recorded?' · '+s.backend.recorded+' 条已落盘':'');el('health').textContent=(s.backend.errors?'错误 '+s.backend.errors+' · ':'')+(s.backend.viewDropped?'显示丢弃 '+size(s.backend.viewDropped)+' · ':'')+(s.backend.captureDropped?'记录缺失 '+size(s.backend.captureDropped)+' · ':'')+(s.backend.trimmed?'缓存已裁剪 '+s.backend.trimmed+' 条':'');el('health').classList.toggle('su-error-state',s.backend.errors>0||s.backend.captureDropped>0);root.classList.toggle('su-recording',!!s.capture);for(const d of ['RX','TX','SYS']){const b=root.querySelector('[data-dir="'+d+'"]');if(!b)continue;const on=d==='RX'?state.filterRx!==false:d==='TX'?state.filterTx!==false:state.filterSys!==false;b.setAttribute('aria-pressed',String(on));}root.querySelectorAll('[data-send-mode]').forEach(b=>{b.disabled=el('send-mode').disabled;b.setAttribute('aria-pressed',String(b.dataset.sendMode===el('send-mode').value));});const card=el('status-card');if(card)card.title=['版本 '+(el('version')?.textContent||''),el('records')?.textContent,el('session-info')?.textContent,el('health')?.textContent,'缓存行数、日志目录、版本号和检查更新在使用说明中'].filter(Boolean).join(' · ');updateRTTUI(s);updateTabs();root.dispatchEvent(new Event('serial-chrome-state'));const hint=el('shell-status');
  const message=({query:'请求设备补全，等待 MSH 回显…',clear:'正在确认设备命令行已清空…',send:'正在提交设备命令…',
    ready:shell.wire(s,s.draft)?'设备已接收前缀 · Enter 执行 · Esc 清空设备命令行':'设备命令行与输入不同或缺少行尾 · 调整输入或按 Esc 清空',
    uncertain:'设备命令行未确认 · Esc 尝试清空；若无 MSH 回显，请在设备端清空或复位'})[remote?.phase]||'';
  hint.hidden=!message;if(hint.textContent!==message)hint.textContent=message;}
async function updatePreview(){const s=state,nonce=++previewNonce;s.payloadValid=false;updateUI();const remote=shell.block(s),wire=remote?shell.wire(s,s.draft):s.draft;if(!wire?.content.length){el('preview').textContent=remote?'设备命令行未确认':'等待输入';el('length').textContent='0 B';el('input-error').hidden=true;return;}try{const p=await api.preview(wire);if(nonce!==previewNonce||state!==s)return;s.payloadBytes=p.bytes;s.payloadValid=p.bytes.length>0;el('preview').textContent=toHex(p.bytes.slice(0,512));el('length').textContent=size(p.bytes.length);el('length').title='最终字节：'+toHex(p.bytes.slice(0,256))+(p.bytes.length>256?' …':'');el('input-error').hidden=true;}catch(e){if(nonce!==previewNonce||state!==s)return;el('input-error').textContent=e.message;el('input-error').hidden=false;}updateUI();}

function textFor(row){return state.mode==='hex'?toHex(state.model.prefix(row))+(row.length>512?' …（'+row.length+' B）':''):cleanText(row.text);}
// Cache only the match mask, not row text, HTML or the search history.
// Rows can still grow while streaming, including the final split CR/LF.
let search=compileSearch(''),searchMode,maskCache=new WeakMap();
function currentSearch(){
  if(search.source!==state.query||searchMode!==state.mode){
    search=compileSearch(state.query);
    searchMode=state.mode;
    maskCache=new WeakMap();
  }
  return search;
}
function searchMask(row){
  const query=currentSearch(),cached=maskCache.get(row);
  if(cached&&cached.bytes===row.length&&cached.chars===row.text.length&&cached.closed===row.closed)return cached.mask;
  const mask=query.match(textFor(row),state.mode==='mixed'?toHex(state.model.prefix(row)):'');
  maskCache.set(row,{bytes:row.length,chars:row.text.length,closed:row.closed,mask});
  return mask;
}
function isMatch(row){return !!state.query&&!!searchMask(row);}
function highlighted(raw,mask){
  raw=String(raw);
  if(!state.highlight)return esc(raw);
  const ranges=mask?currentSearch().ranges(raw,mask):[];
if(state.mode!=='hex'){const re=/\b(ERROR|FAIL|WARN|timeout|OK|SUCCESS)\b/gi;let m;while(ranges.length<MAX_DECORATIONS&&(m=re.exec(raw))){const start=m.index,end=start+m[0].length;if(!ranges.some(r=>start<r.end&&end>r.start))ranges.push({start,end,type:/error|fail/i.test(m[0])?'error':/warn|timeout/i.test(m[0])?'warn':'ok'});}const tag=/\[([VDIWE])\/[^\]]+\]|(?:^|[\s\]])([VDIWE])\/[\w.$-]+|<(err|wrn|inf|dbg)>/g;while(ranges.length<MAX_DECORATIONS&&(m=tag.exec(raw))){const lead=m[2]&&m[0][0]!==m[2]?1:0,start=m.index+lead,end=m.index+m[0].length;if(!ranges.some(r=>start<r.end&&end>r.start))ranges.push({start,end,type:'tag '+(m[1]||m[2]?(m[1]||m[2]).toLowerCase():{err:'e',wrn:'w',inf:'i',dbg:'d'}[m[3]])});}}
ranges.sort((a,b)=>a.start-b.start);let at=0,out='';for(const r of ranges){out+=esc(raw.slice(at,r.start));out+=r.type==='search'?'<mark>'+esc(raw.slice(r.start,r.end))+'</mark>':'<span class="su-token-'+r.type+'">'+esc(raw.slice(r.start,r.end))+'</span>';at=r.end;}return out+esc(raw.slice(at));}
function rows(){return state.paused?state.frozen||[]:state.model.rows;}
function dirOn(r){const d=r.direction;if(d==='RX')return state.filterRx!==false;if(d==='TX')return state.filterTx!==false;if(d==='SYS')return state.filterSys!==false;return true;}
function asciiOf(row){let s='';for(const b of state.model.prefix(row))s+=b>=32&&b<127?String.fromCharCode(b):'.';return s;}
// Log panel theme + level colours (user settings, persisted in config.ui).
function applyLogLook(){root.classList.toggle('su-log-dark',logTheme==='dark');for(const k of LEVELS)root.style.setProperty('--lv-'+k,levelColors[k]);const b=el('log-theme');if(b){b.setAttribute('aria-pressed',String(logTheme==='dark'));b.title=logTheme==='dark'?'日志：深色（点击切换为浅色）':'日志：浅色（点击切换为深色）';const t=b.querySelector('span');if(t)t.textContent=logTheme==='dark'?'深色':'浅色';}for(const x of root.querySelectorAll('[data-level-color]'))x.value=levelColors[x.dataset.levelColor];}
function renderLevelInputs(){const box=el('level-colors');if(!box)return;box.innerHTML=LEVELS.map(k=>'<label class="su-level-pick"><input type="color" data-level-color="'+k+'" value="'+levelColors[k]+'" aria-label="'+LEVEL_NAMES[k]+' 颜色"><span class="su-lvname lv-'+k+'">'+LEVEL_NAMES[k]+'</span></label>').join('')+'<button type="button" class="su-level-reset" data-action="reset-level-colors">恢复默认颜色</button>';}
// 自动滚动 off only means "don't move the viewport": new rows are still rendered
// (0.4.1 skipped rendering entirely, conflating it with 暂停). The row at the top
// of the viewport is anchored so appending/trimming never shifts what the user reads.
function logAnchor(){const scr=el('screen'),top=scr.getBoundingClientRect().top;for(const row of el('logs').children){const r=row.getBoundingClientRect();if(r.bottom>top+1&&row.dataset.record)return{id:row.dataset.record,off:r.top-top};}return null;}
function atLogBottom(){const scr=el('screen');return scr.scrollHeight-scr.scrollTop-scr.clientHeight<4;}
function renderNewPill(list){
  const pill=el('new-data');
  if(!list.length||(!state.hasNewer&&atLogBottom())){
    state.seenId=list.at(-1)?.id??null;
    pill.hidden=true;return;
  }
  const n=unreadCount(list,state.seenId);
  pill.hidden=!n&&!state.hasNewer;
  pill.textContent=n?'有 '+(n>9999?'9999+':n)+' 条新数据 ↓':'跳到最新 ↓';
}
// Keep the live nodes for unchanged rows. Never cache the expanded HTML on
// model rows: even a WeakMap retains it while those rows are in the session.
function logSig(){return [state.mode,state.query,state.onlyMatches,state.highlight,state.filterRx,state.filterTx,state.filterSys,state.currentHit].join('\u0001');}
function rowKey(r,prev){const cont=prev&&prev.direction===r.direction&&prev.closed&&prev.sources&&r.sources&&prev.sources[0]&&prev.sources[0]===r.sources[0];return r.id+'|'+String(r.text||'').length+'|'+r.length+'|'+(r.closed?1:0)+'|'+(cont?1:0);}
function rowHtml(r,prev){
  const mask=state.highlight&&state.query?searchMask(r):0;
  const dir=String(r.direction||'').toLowerCase(),text=String(r.text||''),lv=logLevel(cleanText(text)),severe=lv?' lv-'+lv+(lv==='e'?' err':lv==='w'?' warn':''):'',cont=prev&&prev.direction===r.direction&&prev.closed&&prev.sources&&r.sources&&prev.sources[0]&&prev.sources[0]===r.sources[0]?' su-log-cont':'',tx=r.direction==='TX'&&state.mode!=='hex'?' su-tx-cmd':'',ascii=state.mode==='hex'&&r.length?'<span class="su-hex-ascii">|'+esc(asciiOf(r))+'|</span>':'',mixed=state.mode==='mixed'&&r.length?'<span class="su-hex-line">'+highlighted(toHex(state.model.prefix(r)),mask)+(r.length>512?' …（'+r.length+' B）':'')+'</span>':'';const html='<div class="su-log-row '+dir+severe+cont+tx+(state.currentHit===r.id?' su-current-hit':'')+'" data-record="'+r.id+'"><span class="su-log-bar"></span><span class="su-log-time">'+stamp(r.time)+'</span><span class="su-log-direction '+dir+'">'+esc(r.direction)+'</span><span class="su-log-content">'+highlighted(textFor(r),mask)+ascii+mixed+'</span></div>';return html;}
function patchLogs(shown,filtered,start,emptyHtml){
  const box=el('logs'),sig=logSig(),dom=state.logDom,keys=shown.map((r,i)=>rowKey(r,start+i>0?filtered[start+i-1]:null));
  const full=()=>{box.innerHTML=shown.length?shown.map((r,i)=>rowHtml(r,start+i>0?filtered[start+i-1]:null)).join(''):emptyHtml();state.logDom=shown.length?{sig,ids:shown.map(r=>r.id),keys}:null;};
  if(!dom||dom.sig!==sig||!shown.length||box.children.length!==dom.ids.length)return full();
  const k=dom.ids.indexOf(shown[0].id);if(k<0)return full();
  const overlap=Math.min(dom.ids.length-k,shown.length);
  for(let i=0;i<overlap;i++)if(dom.ids[k+i]!==shown[i].id)return full();
  for(let i=0;i<k;i++)box.firstElementChild.remove();
  while(box.children.length>shown.length)box.lastElementChild.remove();
  const kids=box.children;
  for(let i=0;i<overlap;i++)if(dom.keys[k+i]!==keys[i]){const t=document.createElement('template');t.innerHTML=rowHtml(shown[i],start+i>0?filtered[start+i-1]:null);kids[i].replaceWith(t.content.firstElementChild);}
  if(overlap<shown.length){let h='';for(let i=overlap;i<shown.length;i++)h+=rowHtml(shown[i],start+i>0?filtered[start+i-1]:null);box.insertAdjacentHTML('beforeend',h);}
  state.logDom={sig,ids:shown.map(r=>r.id),keys};
}
let mountedLogId=null;
function emptyMessage(){
  if(state.query&&state.onlyMatches)return '没有匹配的日志。';
  if(rows().length)return '没有符合筛选条件的日志。';
  return state.status==='connected'?'已连接，等待设备返回数据。':'选择串口并连接，开始接收设备数据。';
}
function renderLogs(force=false,move=''){
  if(!force&&state.paused)return;
  const t0=performance.now(),scr=el('screen'),same=mountedLogId===state.id;
  const follow=state.autoscroll&&!state.paused&&!state.query&&!state.tailExpanded;
  const latest=follow||move==='latest',anchor=!latest&&same?logAnchor():null;
  const all=rows(),list=state.filterRx===false||state.filterTx===false||state.filterSys===false?all.filter(dirOn):all;
  const hits=state.query?list.filter(isMatch):[],filtered=state.query&&state.onlyMatches?hits:list;
  state.hit=hits.findIndex(r=>r.id===state.currentHit);
  if(state.hit<0)state.currentHit=null;
  el('search-count').textContent=state.query?(state.hit+1)+'/'+hits.length:'';

  const previous=state.logDom?.ids;
  let focus=filtered.length-1,before=LOG_PAGE/2,evicted=false;
  if(move==='hit')focus=filtered.findIndex(r=>r.id===state.currentHit);
  else if(!latest&&previous?.length){
    const id=anchor?Number(anchor.id):move==='newer'?previous.at(-1):previous[0];
    const index=filtered.findIndex(r=>r.id===id);
    if(index>=0){
      focus=index;
      const above=Math.max(0,previous.indexOf(id));
      if(!move)before=Math.min(before,above);
      if(move==='newer')before=Math.floor(above/2);
    }else if(id<filtered[0]?.id){focus=0;evicted=true;}
  }
  const {start,end}=logWindow(filtered,state.mode,focus,before,follow&&move!=='select'?LOG_TAIL:LOG_PAGE);
  const shown=filtered.slice(start,end);
  if(force||!same)state.logDom=null;
  patchLogs(shown,filtered,start,()=>'<div class="su-log-empty">'+emptyMessage()+'</div>');
  mountedLogId=state.id;
  state.hasOlder=start>0;
  state.hasNewer=end<filtered.length;
  el('records').textContent=shown.length+' 条显示 / '+all.length+' 条缓存';
  if(latest)scr.scrollTop=scr.scrollHeight;
  else if(move==='hit')el('logs').querySelector('.su-current-hit')?.scrollIntoView({block:'nearest'});
  else if(evicted)scr.scrollTop=0;
  else if(anchor){
    const a=el('logs').querySelector('[data-record="'+anchor.id+'"]');
    if(a)scr.scrollTop+=a.getBoundingClientRect().top-scr.getBoundingClientRect().top-anchor.off;
  }
  state.programmedTop=scr.scrollTop;
  renderNewPill(filtered);
  state.dirty=false;renderCost=performance.now()-t0;lastRender=performance.now();
}
function findHit(delta){
  const hits=rows().filter(r=>dirOn(r)&&isMatch(r));
  if(!hits.length){notify('没有匹配的日志。');return;}
  const current=hits.findIndex(r=>r.id===state.currentHit);
  state.hit=current<0?(delta<0?hits.length-1:0):(current+delta+hits.length)%hits.length;
  state.currentHit=hits[state.hit].id;
  renderLogs(true,'hit');
}
function pause(){state.paused=!state.paused;state.frozen=state.paused?state.model.rows.map(r=>({...r,parts:r.parts.slice(),sources:r.sources.slice()})):null;renderLogs(true);updateUI();}
// Sidebar view: 'all' groups, or only the current device's group.
let commandView='all';
function renderGroupOptions(){const sel=el('command-group'),keys=groupKeys(commands),sig=keys.join('\n');if(sel.dataset.sig!==sig){const v=sel.value;sel.innerHTML='<option value="all">全部</option>'+keys.map(k=>'<option value="'+esc(k)+'">'+esc(groupLabel(k))+'</option>').join('');sel.dataset.sig=sig;sel.value=keys.includes(v)||v==='all'?v:'all';}if(state&&!commands[state.group])state.group='custom';}
function renderCommands(){renderGroupOptions();const q=(el('command-filter')?.value||'').trim().toLowerCase(),groups=commandView==='all'||!state?.group?groupKeys(commands):[state.group];el('commands').innerHTML=groups.map(g=>{const list=(commands[g]||[]).filter(c=>!q||(c.name+' '+c.content+' '+(c.description||'')).toLowerCase().includes(q));if(!list.length)return '';return '<div class="su-group"><div class="su-gh">'+esc(groupLabel(g))+'<span class="n">'+list.length+'</span></div>'+list.map(c=>'<div class="su-command"><span class="su-ty'+(c.mode==='hex'?' h':'')+'">'+(c.mode==='hex'?'H':'T')+'</span><span class="su-command-name" title="'+esc(c.name+(c.description?' — '+c.description:''))+'">'+esc(c.name)+'</span><code class="su-command-content" title="'+esc(c.content)+' · '+esc(c.mode.toUpperCase())+' · '+esc(c.ending.toUpperCase())+'">'+esc(c.content)+'</code><div class="su-command-buttons"><button type="button" class="su-edit" data-command-edit="'+esc(c.id)+'" aria-label="编辑 '+esc(c.name)+'">编辑</button><button type="button" data-command-fill="'+esc(c.id)+'">填入</button><button type="button" class="su-command-send" data-command-send="'+esc(c.id)+'">发送</button></div></div>').join('')+'</div>';}).join('')||'<div class="su-log-empty">没有匹配的指令。</div>';updateUI();}
const lookup=id=>Object.values(commands).flat().find(c=>c.id===id);
function fill(c){if(state.periodic||shell.block(state))return;state.draftRevision++;state.draft={content:c.content,mode:c.mode,encoding:c.encoding||'utf-8',ending:c.ending};el('input').value=c.content;el('send-mode').value=c.mode;el('encoding').value=state.draft.encoding;el('ending').value=c.ending;updatePreview();autosave();el('input').focus();}
// Local fallback only. When a clean MSH prompt is confirmed, Tab may ask the device instead.
let completion=null;
function clearCompletion(){
  if(completion?.message&&el('notice').textContent===completion.message)el('notice').hidden=true;
  completion=null;
}
function completeKey(e){
  const x=el('input');
  if(completion&&(completion.session!==state||x.value!==completion.current||
     x.selectionStart!==completion.position||x.selectionEnd!==completion.position))clearCompletion();
  if(e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||x.disabled||x.readOnly||
     state.periodic||state.draft.mode!=='text'||x.selectionStart!==x.selectionEnd)return false;
  if(e.key==='Escape'&&completion){
    x.value=completion.original;
    x.setSelectionRange(completion.caret,completion.caret);
    clearCompletion();
  }else if(e.key==='Tab'){
    if(completion?.tails.length===1&&!e.repeat)return false;
    if(!completion){
      completion=startCompletion(x.value,x.selectionStart,state.history,commands);
      if(!completion)return false;
      completion.session=state;
    }
    if(e.repeat)return true;
    advanceCompletion(completion);
    x.value=completion.current;
    x.setSelectionRange(completion.position,completion.position);
    if(completion.message)notify(completion.message,4000);
  }else return false;
  state.histIndex=-1;state.histDraft=null;
  saveFields();updatePreview();autosave();
  return true;
}
for(const name of ['input','blur','pointerdown','compositionstart'])el('input').addEventListener(name,clearCompletion);

// Terminal-style recall in the send box over the session's send history
// (s.history, newest first, the same list as the 发送历史 menu). Up works when
// the caret is on the first line, Down when it is on the last line, so a
// multi-line draft keeps normal caret movement.
function caretOnFirstLine(x){return x.selectionStart===x.selectionEnd&&!x.value.slice(0,x.selectionStart).includes('\n');}
function caretOnLastLine(x){return x.selectionStart===x.selectionEnd&&!x.value.slice(x.selectionEnd).includes('\n');}
function historyKey(e){const s=state,x=el('input');if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||s.periodic||shell.block(s)||x.readOnly)return false;
  if(e.key==='ArrowUp'){if(!s.history.length||!caretOnFirstLine(x))return false;if(s.histIndex>=s.history.length-1)return true;if(s.histIndex<0){saveFields();s.histDraft={...s.draft};}s.histIndex=Math.min(s.histIndex+1,s.history.length-1);recall(s.history[s.histIndex]);return true;}
  if(e.key==='ArrowDown'){if(s.histIndex<0||!caretOnLastLine(x))return false;s.histIndex--;recall(s.histIndex<0?(s.histDraft||{content:'',mode:s.draft.mode,encoding:s.draft.encoding,ending:s.draft.ending}):s.history[s.histIndex]);if(s.histIndex<0)s.histDraft=null;return true;}
  return false;}
function recall(c){fill(c);const x=el('input');x.selectionStart=x.selectionEnd=x.value.length;}
function renderHistory(){el('history').innerHTML='<option value="">发送历史</option>'+state.history.map((h,i)=>'<option value="'+i+'">'+esc(h.content.slice(0,36).replace(/\n/g,' '))+'</option>').join('');}
async function send(data=null){
  const s=state,source=data||s.draft,c={content:source.content,mode:source.mode,encoding:source.encoding,ending:source.ending},revision=s.draftRevision;
  if(rttReadOnly(s)){notify('当前 RTT 后端为 JLinkRTTLogger（只读），不能发送。可在 RTT 设置中改为 J-Link Commander。');return;}
  if(s.status!=='connected'||s.periodic||s.periodicChanging||s.sending)return;
  if(!c.content.length)return;
  const remote=shell.block(s),wire=remote?(!data&&shell.wire(s,c)):c;
  if(!wire){notify('请等待设备补全，或按 Esc 清空设备命令行后再发送。');return;}
  let submitted=false;
  s.sending=true;shell.beginSend(s);updateUI();
  try{
    if(!remote)await api.preview(wire); // Native send also validates; do not defer an owned MSH line.
    if(s.status!=='connected')return;
    const result=await api.send(s.id,wire);
    submitted=result?.status==='submitted';
    {
      s.history=s.history.filter(h=>JSON.stringify({content:h.content,mode:h.mode,encoding:h.encoding,ending:h.ending})!==JSON.stringify(c));
      s.history.unshift({...c,time:new Date().toISOString()});s.history=s.history.slice(0,100);
      if(!data&&result.status==='submitted'&&s.draftRevision===revision&&JSON.stringify(s.draft)===JSON.stringify(c)){s.draft.content='';if(state===s){el('input').value='';updatePreview();}}
      if(state===s)renderHistory();
    }
    autosave();
    
  }catch(e){notify(s.path+'：'+e.message);}
  finally{s.sending=false;shell.finishSend(s,submitted);if(s===state)updateUI();}
}
function options(s){if(isRTT(s))return{kind:'rtt',path:s.path,baudRate:Number(s.baud)||115200,dataBits:8,parity:'none',stopBits:1,flow:'none',capture:s.capture,rtt:normalizeRTT(s.rtt)};return{path:s.path,baudRate:Number(s.baud),dataBits:s.params.data,parity:s.params.parity,stopBits:s.params.stop,flow:s.params.flow,capture:s.capture};}
function applyBackend(id,b){const s=sessions.find(x=>x.id===id);if(!s)return;const old=s.status;s.status=b.status;if(b.status!=='connected'||b.periodic)shell.reset(s);if(b.status==='connected')s.connectedBaud=b.baudRate||s.connectedBaud||Number(s.baud);s.backend=b;s.capture=b.capture;s.periodic=b.periodic;if(['opening','closing','disconnected','error'].includes(s.status)&&old!==s.status){s.model.breakStream();if(s===state)updatePreview();}if(s.status==='connected'){if(!s.connectedAt)s.connectedAt=Date.now();}else s.connectedAt=0;if(s===state){el('capture').checked=s.capture;if(old!==s.status&&!s.logDom)renderLogs(true);updateUI();}else updateTabs();}
function displaySettings(){root.classList.toggle('su-wrap-lines',!!state.wrapLines);root.classList.toggle('su-show-meta',!!state.showMeta);root.style.setProperty('--su-log-size',(state.logFontSize||13)+'px');root.querySelectorAll('[data-action="toggle-meta"]').forEach(b=>b.setAttribute('aria-pressed',String(!!state.showMeta)));}
async function reconnect(){const s=state;if(s.status!=='connected'||!validBaud(s)||s.sending)return;const target=options(s);s.status='closing';shell.reset(s);updateUI();try{await api.close(s.id);s.status='opening';if(s===state)updateUI();applyBackend(s.id,await api.open(s.id,target));s.connectedBaud=target.baudRate;s.model.breakStream();autosave();notify(s.path+' 已重连 · '+s.connectedBaud+' bps，周期发送已停止。');}catch(e){s.status='disconnected';s.periodic=null;notify(s.path+' 重连失败：'+e.message);}if(s===state)updateUI();}
async function connect(){const s=state;if(s.status==='connected'){s.status='closing';shell.reset(s);updateUI();try{applyBackend(s.id,await api.close(s.id));}catch(e){s.status='error';notify(e.message);}if(s===state)updateUI();return;}if(!s.path||!validBaud(s)||busy(s))return;s.status='opening';s.everOpened=true;updateUI();try{applyBackend(s.id,await api.open(s.id,options(s)));s.connectedBaud=Number(s.baud);autosave();}catch(e){s.status='disconnected';notify(s.path+' 连接失败：'+e.message,isRTT(s)?12000:5500);}if(s===state)updateUI();}
async function periodic(){const s=state;if(s.sending||s.periodicChanging||shell.block(s))return;s.periodicChanging=true;updateUI();try{if(s.periodic){await api.stopPeriodic(s.id);s.periodic=null;}else applyBackend(s.id,await api.startPeriodic(s.id,{...s.draft},Number(s.interval)));}catch(e){notify(e.message);}finally{s.periodicChanging=false;if(s===state)updateUI();}}
function openDialog(title,body){const focus=document.activeElement;dialogOrigin=focus?.closest('.su-more-pop')?(root.querySelector('[data-primary-kit=more] button')||el('more')):focus;dialogSession=state;el('dialog-title').textContent=title;const content=document.createElement('div');content.className='su-dialog-content';content.innerHTML=body;el('dialog-body').replaceChildren(content);el('overlay').hidden=false;root.querySelectorAll('.su-header,.su-session-bar,.su-workspace,.su-demo-footer').forEach(x=>x.inert=true);(el('dialog-body').querySelector('input:not(:disabled),select:not(:disabled),textarea,button:not(:disabled)')||root.querySelector('[data-action="close-dialog"]')).focus();}
function closeDialog(){el('overlay').hidden=true;root.querySelectorAll('.su-header,.su-session-bar,.su-workspace,.su-demo-footer').forEach(x=>x.inert=false);if(dialogOrigin?.isConnected)dialogOrigin.focus();}
function paramsDialog(){const disabled=busy(state)?' disabled':'';openDialog((state.path||'当前设备')+' · 串口参数','<div class="su-dialog-grid"><label>数据位<select data-param="data"'+disabled+'>'+[8,7,6,5].map(v=>'<option>'+v+'</option>').join('')+'</select></label><label>奇偶校验<select data-param="parity"'+disabled+'>'+Object.entries({none:'无 (None)',even:'偶 (Even)',odd:'奇 (Odd)',mark:'Mark',space:'Space'}).map(([v,n])=>'<option value="'+v+'">'+n+'</option>').join('')+'</select></label><label>停止位<select data-param="stop"'+disabled+'><option>1</option><option>1.5</option><option>2</option></select></label><label>流控<select data-param="flow"'+disabled+'><option value="none">无流控</option><option value="rtscts">RTS / CTS</option><option value="xonxoff">XON / XOFF</option></select></label></div><p class="su-detail">'+(disabled?'断开当前串口后可修改参数。':'实际支持的组合由串口适配器和驱动决定。')+'</p><div class="su-dialog-actions"><button type="button" data-action="close-dialog">取消</button><button type="button" class="su-primary" data-action="save-params"'+disabled+'>应用参数</button></div>');for(const[k,v]of Object.entries(state.params))root.querySelector('[data-param="'+k+'"]').value=v;}
async function refresh(){try{ports=await api.listPorts();renderPorts();notify('发现 '+ports.length+' 个系统串口。');}catch(e){notify('串口枚举失败：'+e.message);}}
async function addPortDialog(){if(sessions.length>=4)return;try{ports=await api.listPorts();}catch{}const available=ports.filter(p=>!sessions.some(s=>s.path===p.path));openDialog('添加设备','<div class="su-seg su-kind-seg" role="group" aria-label="连接类型"><button type="button" data-new-kind="serial" aria-pressed="true">串口</button><button type="button" data-new-kind="rtt" aria-pressed="false">J-Link RTT</button></div><div data-kind-panel="serial"><div class="su-dialog-grid"><label class="full">系统串口<select data-new-port><option value="">手动输入串口</option>'+available.map(p=>'<option value="'+esc(p.path)+'">'+esc(p.path+' · '+(p.manufacturer||'串口设备'))+'</option>').join('')+'</select></label><label class="full">端口名称<input data-new-path maxlength="256" placeholder="例如 COM5 或 /dev/ttyUSB0"></label></div></div><div data-kind-panel="rtt" hidden>'+rttFieldsHTML(jlinkDefaults,esc)+'</div><div class="su-dialog-grid su-kind-common"><label class="full">快捷指令分组<select data-new-group><option value="rtt">RT-Thread</option><option value="at">AT 指令</option><option value="binary">Modbus</option><option value="custom">常用</option></select></label></div><div class="su-inline-error" data-dialog-error role="alert" hidden></div><div class="su-dialog-actions"><button type="button" data-action="create-port">仅添加</button><button type="button" class="su-primary" data-action="create-connect-port">添加并连接</button></div>');setNewKind(newKind);if(available.length){root.querySelector('[data-new-port]').value=available[0].path;root.querySelector('[data-new-path]').value=available[0].path;}}
function setNewKind(kind){newKind=kind;root.querySelectorAll('[data-new-kind]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.newKind===kind)));root.querySelectorAll('[data-kind-panel]').forEach(p=>p.hidden=p.dataset.kindPanel!==kind);const err=root.querySelector('[data-dialog-error]');if(err)err.hidden=true;el('dialog-title').textContent=kind==='rtt'?'添加 J-Link RTT':'添加串口设备';}
function rttFieldsChanged(){const scope=el('dialog-body'),r=readRTTFields(scope);scope.querySelectorAll('[data-rtt-for]').forEach(x=>x.hidden=x.dataset.rttFor!==r.addrMode);scope.querySelectorAll('[data-rtt-backend]').forEach(x=>x.hidden=x.dataset.rttBackend!==r.backend);const cmd=scope.querySelector('[data-rtt-cmd]');if(cmd)cmd.textContent=rttCommand({...r,telnetPort:r.telnetPort||19021});const note=scope.querySelector('[data-rtt-note]');if(note)note.textContent=rttNote(r);}
function rttFromDialog(){const r=readRTTFields(el('dialog-body')),err=root.querySelector('[data-dialog-error]'),msg=validateRTT(r);if(msg){err.textContent=msg;err.hidden=false;return null;}if(r.addrMode!=='address')r.address='';if(r.addrMode!=='ranges')r.ranges='';return r;}
function rttSettingsDialog(){const s=state;if(!isRTT(s))return;const locked=busy(s);openDialog(s.path+' · J-Link RTT 设置',rttFieldsHTML(normalizeRTT(s.rtt),esc,locked)+'<div class="su-inline-error" data-dialog-error role="alert" hidden></div><div class="su-dialog-actions">'+(locked?'<span class="su-detail">断开当前 RTT 会话后可修改设置。</span>':'')+'<button type="button" data-action="close-dialog">取消</button><button type="button" class="su-primary" data-action="save-rtt"'+(locked?' disabled':'')+'>保存设置</button></div>');}
function saveRTTSettings(){const s=state;if(!isRTT(s)||busy(s))return;const r=rttFromDialog();if(!r)return;s.rtt=r;jlinkDefaults=normalizeRTT(r);s.path=rttLabel(r,sessions.filter(x=>x!==s).map(x=>x.path));closeDialog();mount();autosave();}
async function checkJLink(){const scope=el('dialog-body'),status=scope.querySelector('[data-jlink-status]'),dir=readRTTFields(scope).dir;if(!status)return;if(!api.checkJLink){status.textContent='J-Link RTT 仅 Windows 版支持。';return;}status.textContent='正在检测…';status.classList.remove('su-error-state');try{const t=await api.checkJLink(dir);const name=p=>p.split(/[\\/]/).pop();status.textContent='已找到 '+t.dir+'：'+[t.commander&&name(t.commander)+'（收发）',t.logger&&name(t.logger)+'（只读）',t.dll&&name(t.dll)].filter(Boolean).join(' · ')+(t.commander?'':'。缺少 JLink.exe，只能使用只读后端。');if(!t.commander)status.classList.add('su-error-state');}catch(e){status.textContent=e.message;status.classList.add('su-error-state');}}
async function pickJLink(){if(!api.pickJLink){notify('J-Link RTT 仅 Windows 版支持。');return;}const r=await api.pickJLink();if(r&&!r.canceled&&r.dir){const input=el('dialog-body').querySelector('[data-rtt="dir"]');if(input){input.value=r.dir;rttFieldsChanged();await checkJLink();}}}
function updateRTTUI(s){const rtt=isRTT(s);root.classList.toggle('su-kind-rtt',rtt);const sum=el('rtt-summary');if(sum){sum.textContent=rtt&&s.rtt?rttSummary(normalizeRTT(s.rtt)).replace(/^J-Link RTT · /,''):'';sum.title=rtt?'J-Link RTT 设置（'+(s.rtt?.dir||'')+'）':'';}if(!rtt)return;el('connect').disabled=['opening','closing'].includes(s.status);if(!rttReadOnly(s)){if(s.draft.mode==='text')el('input').placeholder='发送到 RTT 下行通道 '+normalizeRTT(s.rtt).channel+'；Enter 发送，Shift+Enter 换行';return;}el('send').disabled=true;el('periodic').disabled=!s.periodic;el('input').placeholder='JLinkRTTLogger 后端只读：只接收 RTT 日志，不能发送（可在 RTT 设置中改为 J-Link Commander）。';root.querySelectorAll('[data-command-send]').forEach(b=>b.disabled=true);}
function createPort(andConnect){if(newKind==='rtt'){const r=rttFromDialog();if(!r)return;jlinkDefaults=normalizeRTT(r);saveFields();const s=newSession({kind:'rtt',rtt:r,path:rttLabel(r,sessions.map(x=>x.path)),group:root.querySelector('[data-new-group]').value});sessions.push(s);state=s;closeDialog();mount();autosave();if(andConnect)connect();return;}const p=root.querySelector('[data-new-path]').value.trim(),err=root.querySelector('[data-dialog-error]');if(!p||sessions.some(s=>s.path===p)){err.textContent=!p?'请输入端口名称。':'该设备已有会话，请切换对应标签。';err.hidden=false;return;}saveFields();const s=newSession({path:p,group:root.querySelector('[data-new-group]').value});sessions.push(s);state=s;closeDialog();mount();autosave();if(andConnect)connect();}
function manualPort(){openDialog('手动输入串口','<div class="su-dialog-grid"><label class="full">端口名称<input data-manual-path maxlength="256" placeholder="COM5 或 /dev/ttyUSB0"></label></div><div class="su-inline-error" data-dialog-error role="alert" hidden></div><div class="su-dialog-actions"><button type="button" data-action="close-dialog">取消</button><button type="button" class="su-primary" data-action="save-manual-port">应用</button></div>');root.querySelector('[data-manual-path]').value=state.path;}
let closingSession=false;
async function closeSession(id,confirmed=false){
  const s=sessions.find(x=>x.id===id);
  if(!s||sessions.length<=1||closingSession)return;
  if(!confirmed&&(s.sending||s.periodic||s.periodicChanging||shell.waiting(s)||(s.capture&&busy(s)))){
    openDialog('关闭 '+(s.path||'当前')+' 会话？','<p class="su-detail">关闭会中止该会话正在进行的发送或记录。已落盘的日志文件不会删除。</p><div class="su-dialog-actions"><button type="button" data-action="close-dialog">取消</button><button type="button" data-confirm-close-session="'+esc(id)+'">关闭会话</button></div>');
    return;
  }
  closingSession=true;
  try{
    if(s.everOpened)await api.remove(id);
    const index=sessions.indexOf(s);
    if(index<0||sessions.length<=1)return;
    shell.reset(s);
    sessions=sessions.filter(x=>x!==s);
    if(state===s){
      state=sessions[Math.min(index,sessions.length-1)];
      mount();
    }else{
      // Don't remount the active composer, logs, or scroll position.
      renderTabs();renderPorts();
    }
    autosave();
  }catch(e){notify(e.message);}
  finally{closingSession=false;}
}
function editCommand(id=null){const c=id?lookup(id):{name:'',...state.draft};if(!c)return;openDialog(id?'编辑快捷指令':'新增快捷指令','<div class="su-dialog-grid"><label class="full">名称<input data-command-name maxlength="80"></label><label>发送格式<select data-command-mode><option value="text">文本</option><option value="hex">HEX</option></select></label><label>发送编码<select data-command-encoding><option value="utf-8">UTF-8</option><option value="ascii">ASCII</option><option value="gbk">GBK</option></select></label><label>结尾符<select data-command-ending><option value="none">无</option><option value="cr">CR</option><option value="lf">LF</option><option value="crlf">CRLF</option></select></label><label class="full">指令内容<textarea data-command-content rows="3"></textarea></label></div><div data-dialog-error class="su-inline-error" role="alert" hidden></div><div class="su-dialog-actions">'+(id?'<button type="button" data-action="delete-command">删除</button><button type="button" data-action="copy-command">复制</button>':'')+'<button type="button" data-action="close-dialog">取消</button><button type="button" class="su-primary" data-action="save-command">保存指令</button></div>');el('dialog-body').dataset.editId=id||'';root.querySelector('[data-command-name]').value=c.name;for(const k of ['mode','encoding','ending','content'])root.querySelector('[data-command-'+k+']').value=c[k];}
let pendingImport=null;
function railTitle(){const b=root.querySelector('[data-action="toggle-rail"]'),off=root.classList.contains('su-rail-off');if(b){b.title=off?'展开侧栏':'收起侧栏';b.setAttribute('aria-label',b.title);b.setAttribute('aria-expanded',String(!off));}}
function commandsIODialog(){pendingImport=null;openDialog('批量导入 / 导出快捷指令','<p class="su-detail">支持 <b>JSON</b> 或 <b>CSV</b>。CSV 第一行为表头：<code>group,name,command,hex,newline,encoding,description</code>（也可用中文：分组,名称,指令,十六进制,结尾符,编码,说明）。hex 填 true/false；newline 填 none/cr/lf/crlf；分组不存在时自动新建。可先下载模板照着改。</p><div class="su-io-row"><button type="button" class="su-primary" data-action="pick-commands-file">选择文件导入…</button><button type="button" data-action="export-commands-json">导出 JSON</button><button type="button" data-action="export-commands-csv">导出 CSV</button></div><div class="su-io-row"><span class="su-detail">下载模板：</span><button type="button" data-action="template-json">模板 JSON</button><button type="button" data-action="template-csv">模板 CSV</button></div><div class="su-import-preview" data-el="import-preview" hidden></div><div data-dialog-error class="su-inline-error" role="alert" hidden></div><div class="su-dialog-actions"><button type="button" data-action="close-dialog">关闭</button><button type="button" class="su-primary" data-action="apply-commands-import" data-el="apply-commands-import" disabled>应用导入</button></div>');}
function ioError(e){const err=root.querySelector('[data-dialog-error]');if(err){err.textContent=e?e.message||String(e):'';err.hidden=!e;}}
function showImport(name,text){ioError(null);let groups;try{groups=parseCommandsFile(name,text);}catch(e){pendingImport=null;el('import-preview').hidden=true;el('apply-commands-import').disabled=true;ioError(e);return false;}pendingImport=groups;const total=groups.reduce((n,g)=>n+g.commands.length,0),box=el('import-preview');box.innerHTML='<p><b>'+esc(name)+'</b> · '+groups.length+' 个分组 · '+total+' 条指令</p><ul>'+groups.map(g=>'<li>'+esc(g.name)+(g.key.startsWith('g:')&&!commands[g.key]?'（新分组）':'')+' · '+g.commands.length+' 条</li>').join('')+'</ul><div class="su-import-mode" role="radiogroup" aria-label="导入方式"><label><input type="radio" name="su-import-mode" value="merge" checked> 合并（同分组同名覆盖，其余追加）</label><label><input type="radio" name="su-import-mode" value="replace"> 替换（清空现有全部快捷指令）</label></div>';box.hidden=false;el('apply-commands-import').disabled=false;return true;}
async function saveText(name,text){const r=await api.saveTextFile(name,text);if(r&&!r.canceled)notify('已保存：'+r.path);}
async function applyCommandsImport(){if(!pendingImport)return;const mode=root.querySelector('input[name="su-import-mode"]:checked')?.value||'merge';try{const before=commands,r=applyImport(commands,pendingImport,mode,()=>'command-'+uuid());commands=r.commands;try{await save();}catch(e){commands=before;throw e;}pendingImport=null;renderCommands();closeDialog();notify((mode==='replace'?'已替换快捷指令：':'已导入快捷指令：')+'新增 '+r.added+' 条'+(r.updated?'，更新 '+r.updated+' 条':'')+'。');}catch(e){ioError(e);}}
async function saveCommand(){const s=state,id=el('dialog-body').dataset.editId,name=root.querySelector('[data-command-name]').value.trim(),c={id:id||'command-'+uuid(),name},old=id?lookup(id):null;if(old?.description)c.description=old.description;for(const k of ['mode','encoding','ending','content'])c[k]=root.querySelector('[data-command-'+k+']').value;try{if(!name)throw new Error('请输入指令名称。');await api.preview(c);if(!id&&commands[s.group].length>=200)throw new Error('每个分组最多 200 条指令。');if(id){const i=commands[s.group].findIndex(x=>x.id===id);if(i>=0)commands[s.group][i]=c;}else commands[s.group].push(c);await save();renderCommands();closeDialog();notify('指令已保存。');}catch(e){const err=root.querySelector('[data-dialog-error]');err.textContent=e.message;err.hidden=false;}}
// Visible = filtered rows in the display cache, not just the DOM page.
// Walk newest first and stop at the native export limit without flattening
// all source lists. A single source record can span several rows.
function visibleSourceIds(s){
  const available=new Set(s.model.records.map(r=>r.seq)),list=rows(),ids=new Set();
  for(let i=list.length-1;i>=0&&ids.size<10000;i--){
    const r=list[i];
    if(!dirOn(r)||(s.query&&s.onlyMatches&&!isMatch(r)))continue;
    for(let j=r.sources.length-1;j>=0&&ids.size<10000;j--){
      const id=r.sources[j];
      if(id>0&&available.has(id))ids.add(id);
    }
  }
  return [...ids].reverse();
}
function exportDialog(){openDialog((state.path||'当前设备')+' · 保存日志','<div class="su-dialog-grid"><label>导出范围<select data-export-scope><option value="all">完整会话（全部已接收数据）</option><option value="cache">当前缓存（含隐藏项）</option><option value="visible">当前可见来源记录</option></select></label><label>文件格式<select data-export-format><option value="txt">UTF-8 可读文本 (.txt)</option><option value="json">原始会话 (.json)</option><option value="jsonl">逐条原始记录 (.jsonl)</option></select></label></div><p class="su-detail">原始会话保存无损字节、方向与主机时间。可见范围按方向和“只看匹配”过滤缓存，最多导出最近 10000 条来源记录。同一记录可能含其他行。</p><p class="su-detail">'+(state.backend.history??state.model.records.length)+' 条可保存（本次会话全部数据）'+(state.backend.historyTrimmed?' · 最早 '+state.backend.historyTrimmed+' 条超出内存上限':'')+' · '+state.model.records.length+' 条缓存'+(state.backend.recorded?' · '+state.backend.recorded+' 条已落盘':'')+'</p><div class="su-dialog-actions"><button type="button" data-action="close-dialog">取消</button><button type="button" class="su-primary" data-action="download-log">选择位置并保存</button></div>');}
function profileDialog(){openDialog('配置方案','<p>保存设备参数和快捷指令。导出会排除草稿、历史；快捷指令仍可能含密码，请分享前检查。</p><p><label><input type="checkbox" data-privacy="remember" '+(rememberInput?'checked':'')+'> 将草稿与历史以明文保存到本机</label></p><p><label><input type="checkbox" data-privacy="update" '+(autoUpdate?'checked':'')+'> 自动检查更新（向 GitHub 发送 IP 和应用版本）</label></p><p class="su-detail">原始记录为明文，按需开启。日志总上限 1 GiB；清空显示不会删除磁盘文件。</p><p class="su-detail">'+sessions.map(s=>esc(s.path||'未选择串口')+' · '+esc(s.baud)+' · '+s.params.data+parity[s.params.parity]+s.params.stop).join('<br>')+'</p><div class="su-dialog-actions"><button type="button" data-action="import-profile">导入 JSON</button><button type="button" data-action="export-profile">导出 JSON</button><button type="button" class="su-primary" data-action="save-profile">保存到本机</button></div>');}
const ignoredReleaseKey='serial-assistant:ignored-release';
const ignoredRelease=()=>{try{return localStorage.getItem(ignoredReleaseKey)||'';}catch{return '';}};
function updateDialog(body){openDialog('检查更新','<p>'+body+'</p><div class="su-dialog-actions"><button type="button" data-action="close-dialog">关闭</button></div>');}
async function checkUpdate(manual=false){
  if(!api.checkUpdate){if(manual)updateDialog('当前版本不支持在线更新检查。');return;}
  if(manual)openDialog('检查更新','<p>正在从 GitHub 查询最新版本…</p>');
  try{
    const info=await api.checkUpdate(manual);
    if(!info||!info.checked){if(manual)updateDialog('24 小时内已检查过 GitHub，可在需要时再次检查。');return;}
    state.updateURL=info.url||'';state.updateTag=info.latest||'';
    if(!info.available){if(manual)updateDialog('当前 v'+esc(info.current)+' 已是最新版本（'+esc(info.latest)+'）。');return;}
    if(!manual&&ignoredRelease()===info.latest)return;
    const when=(info.published||'').slice(0,10)||'发布时间未知';
    openDialog('发现新版本','<p>最新版本：<strong>'+esc(info.name||info.latest)+'</strong></p><p class="su-detail">'+esc(when)+' · '+esc(info.assetName||'Windows x64 单文件 EXE')+(info.assetSize?' · '+size(info.assetSize):'')+'</p><p class="su-detail">当前版本 v'+esc(info.current)+'，请从 GitHub Releases 下载新文件替换旧版。</p><div class="su-dialog-actions"><button type="button" data-action="ignore-update">忽略此版本</button><button type="button" class="su-primary" data-action="open-release">打开下载页</button></div>');
    if(!manual)notify('发现新版本 '+info.latest+'。');
  }catch(error){if(manual)updateDialog(esc(error.message));}
}
const actions={'jump-latest':()=>{state.tailExpanded=false;renderLogs(true,'latest');},more:()=>{const p=el('more-pop');p.hidden=!p.hidden;if(!p.hidden){const anchor=root.querySelector('[data-primary-kit="more"] button')||el('more');const r=anchor.getBoundingClientRect(),o=root.getBoundingClientRect();p.style.top=(r.bottom-o.top+8)+'px';p.style.right=Math.max(8,o.right-r.right)+'px';}el('more').setAttribute('aria-expanded',String(!p.hidden));},licenses:async()=>{const text=api.licenses?await api.licenses():'参见源码中的 THIRD_PARTY_NOTICES.md';openDialog('第三方许可','<pre style="white-space:pre-wrap;max-height:60vh;overflow:auto;font:12px/1.5 Consolas,monospace">'+esc(text)+'</pre>');},connect,reconnect,refresh,params:paramsDialog,pause,prev:()=>findHit(-1),next:()=>findHit(1),send:()=>send(),periodic,'add-port':addPortDialog,'create-port':()=>createPort(false),'create-connect-port':()=>createPort(true),'rtt-settings':rttSettingsDialog,'save-rtt':saveRTTSettings,'check-jlink':checkJLink,'pick-jlink':pickJLink,'manual-port':manualPort,'close-dialog':closeDialog,'add-command':()=>editCommand(),'save-command':saveCommand,export:exportDialog,profile:profileDialog,'logs-directory':()=>api.showLogs(),'check-update':()=>checkUpdate(true),
'open-release':()=>{const target=state.updateURL;if(!target||!api.openExternal){notify('无法打开下载链接。');return;}api.openExternal(target).catch(e=>notify(e.message));},
'ignore-update':()=>{try{localStorage.setItem(ignoredReleaseKey,state.updateTag||'');}catch{}closeDialog();notify('已忽略 '+(state.updateTag||'该版本')+'，手动检查更新时仍会提示。');},
'save-manual-port':()=>{const p=root.querySelector('[data-manual-path]').value.trim(),err=root.querySelector('[data-dialog-error]');if(!p||sessions.some(s=>s!==state&&s.path===p)){err.hidden=false;err.textContent='请输入未被其他会话使用的串口名称。';return;}state.path=p;closeDialog();mount();autosave();},
'save-params':()=>{if(busy(state))return;for(const k of Object.keys(state.params)){const v=root.querySelector('[data-param="'+k+'"]').value;state.params[k]=['data','stop'].includes(k)?Number(v):v;}closeDialog();mount();autosave();},
clear:async()=>{const s=state;let cutoff=0;if(s.everOpened){const result=await api.clear(s.id);cutoff=result.cutoff||0;}s.clearCutoff=cutoff;s.model.clear();s.frozen=s.paused?[]:null;if(s===state)renderLogs(true);notify('显示缓存已清空，已记录会话和 RX/TX 统计保留。');},
'delete-command':async()=>{const id=el('dialog-body').dataset.editId;commands[state.group]=commands[state.group].filter(c=>c.id!==id);await save();renderCommands();closeDialog();},
'copy-command':()=>{const id=el('dialog-body').dataset.editId,c=lookup(id);if(c&&commands[state.group].length<200){commands[state.group].push({...c,id:'command-'+uuid(),name:c.name+' 副本'});autosave();renderCommands();closeDialog();}},
'download-log':async()=>{const s=dialogSession;if(!s.everOpened){notify('当前设备尚未连接，没有会话日志。');return;}const scope=root.querySelector('[data-export-scope]').value,format=root.querySelector('[data-export-format]').value,ids=scope==='visible'?visibleSourceIds(s):[];const result=await api.exportLog({id:s.id,scope,format,encoding:s.receiveEncoding,ids});if(!result.canceled){closeDialog();notify('日志已保存'+(typeof result.count==='number'?'（'+result.count+' 条）':'')+'：'+result.path);}},
'save-profile':async()=>{await save();closeDialog();notify('配置已保存到本机。');},'export-profile':async()=>{const result=await api.exportConfig(serialize());if(!result.canceled)notify('配置已导出。');},
'import-profile':async()=>{const config=await api.importConfig();if(!config)return;imported=config;openDialog('预览导入配置','<p>即将替换设备参数和快捷指令，并关闭当前打开的串口。已有会话文件保留。</p><p>'+config.devices.length+' 个设备 · '+Object.values(config.commands).flat().length+' 条快捷指令</p><div class="su-dialog-actions"><button type="button" data-action="close-dialog">取消</button><button type="button" class="su-primary" data-action="apply-import">应用并替换</button></div>');},
'apply-import':async()=>{clearTimeout(saveTimer);await Promise.all(sessions.filter(s=>s.everOpened).map(s=>api.remove(s.id)));rememberInput=false;autoUpdate=false;sessions=imported.devices.map(d=>newSession({...d,capture:false}));if(!sessions.length)sessions=[newSession()];commands=imported.commands;state=sessions.find(s=>s.id===imported.activeId)||sessions[0];closeDialog();mount();await save();notify('配置已导入，手动连接后开始收发。');},
help:()=>openDialog('串口助手 '+el('version').textContent,'<ol class="su-help-list"><li>选择系统串口，设置波特率与 8N1 等参数后连接。未被枚举的串口可手动输入。</li><li>J-Link RTT：点“+”选择“J-Link RTT”，填写 J-Link 软件路径（如 C:\\Program Files\\SEGGER\\JLink_V794i）、目标芯片（nRF54L15 为 nRF54L15_M33）、接口、速度和 RTT 通道后连接。默认通过 SEGGER J-Link Commander（JLink.exe）和 J-Link 的 RTT Telnet 服务（127.0.0.1:19021）收发：日志来自上行通道，发送区和快捷指令写入 RTT 下行通道（默认 0）；也可改用只读的 JLinkRTTLogger。数据与串口一样显示、搜索和保存。</li><li>最多 4 个设备独立收发。快捷指令和发送数据只发往当前标签标出的设备。</li><li>文本支持 UTF-8、ASCII、GBK，HEX 按实际字节发送。发送前查看最终字节和结尾符。</li><li>周期发送由串口后端运行，关闭或拔出设备时停止；忙时跳过过期轮次。</li><li>暂停显示仍继续接收和记录。清空显示不影响“保存日志”：本次会话收到的全部数据都会保存。自动滚动关闭时视图保持当前位置。</li><li>接收换行规则与发送结尾符独立，切换规则只改变显示，原始日志字节保留。会话文件按 100 MiB 切分。默认显示最近的日志，向上滚动可加载较早日志；搜索覆盖缓存，完整数据可从已记录会话导出。</li><li>HEX 每行预览最多 512 字节，完整字节保存在原始会话中。RX 接收批次不等于协议帧。</li><li>发送框内 Enter 发送，Shift+Enter 换行（兼容 Ctrl+Enter）；↑/↓ 调出发送历史（光标在首行按 ↑、在末行按 ↓，像终端一样，翻过最新一条恢复正在输入的内容）；Ctrl+F 搜索。中文输入法确认候选字不会发送。</li><li>Tab 在同一发送框补全，Shift+Tab 切换焦点。识别到空 MSH 提示符时，Tab 发送单词前缀与 0x09，不执行；设备回显及候选见接收区。确认回显后可按 Enter，已提交的前缀不会重发；Esc 尝试清空设备端命令。其他连接或离线时，Tab 从发送历史和快捷指令本地补全。</li><li>日志检索：空格表示同一行都包含，英文双引号保留短语，| 表示或。例如 uart timeout | "read failed"。Enter / Shift+Enter 定位下一行 / 上一行。</li><li>使用说明中的“检查更新”读取 GitHub Releases 判断是否有新版本，可在配置方案中开启自动检查（24 小时内不重复），也可手动检查。仅向 GitHub 请求版本信息，会发送网络 IP 与应用版本，不上传串口日志或配置。版本号、缓存行数和日志目录也从这里进入，不再常驻状态栏。</li></ol><p class="su-detail">版本 '+esc(el('version')?.textContent||'')+' · '+esc(el('records')?.textContent||'')+' · '+esc(el('session-info')?.textContent||'')+(logsDirectory?' · 日志目录 '+esc(logsDirectory):'')+'</p><div class="su-dialog-actions"><button type="button" data-action="check-update">检查更新</button><button type="button" data-action="logs-directory">日志目录</button><button type="button" data-action="licenses">第三方许可</button><button type="button" class="su-primary" data-action="close-dialog">关闭</button></div>'),'toggle-search':()=>{el('search').focus();},'log-theme':()=>{logTheme=logTheme==='dark'?'light':'dark';applyLogLook();autosave();},'reset-level-colors':()=>{levelColors=normalizeLevelColors();applyLogLook();renderLogs(true);autosave();},'commands-io':commandsIODialog,'pick-commands-file':async()=>{try{const f=await api.openTextFile();if(f)showImport(f.name,f.text);}catch(e){ioError(e);}},'apply-commands-import':applyCommandsImport,'export-commands-json':()=>saveText('快捷指令.json',exportJSON(commands)).catch(ioError),'export-commands-csv':()=>saveText('快捷指令.csv',exportCSV(commands)).catch(ioError),'template-json':()=>saveText('快捷指令导入模板.json',exportJSON(templateCommands())).catch(ioError),'template-csv':()=>saveText('快捷指令导入模板.csv',exportCSV(templateCommands())).catch(ioError),'toggle-display':()=>{el('display-pop').hidden=!el('display-pop').hidden;},'toggle-meta':()=>{const box=el('show-meta');box.checked=!box.checked;box.dispatchEvent(new Event('change',{bubbles:true}));},'toggle-rail':()=>{root.classList.toggle('su-rail-off');railTitle();try{localStorage.setItem('sa-rail',root.classList.contains('su-rail-off')?'off':'on');}catch{}},'expand-input':()=>{root.classList.toggle('su-input-open');el('input').focus();},'win-min':()=>api&&api.windowCommand&&api.windowCommand('minimize'),'win-max':()=>api&&api.windowCommand&&api.windowCommand('maximize'),'win-close':()=>api&&api.windowCommand&&api.windowCommand('close')};
root.addEventListener('click',e=>{const p=el('more-pop');if(p.hidden)return;const inMore=e.target.closest('.su-more,.su-more-pop');if(!inMore||e.target.closest('.su-more-pop button:not([role=switch])')){p.hidden=true;el('more').setAttribute('aria-expanded','false');}});
root.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b||b.disabled||(!el('overlay').hidden&&!el('overlay').contains(b)))return;try{if(b.dataset.newKind){setNewKind(b.dataset.newKind);return;}if(b.dataset.session){switchTo(b.dataset.session);return;}if(b.dataset.closeSession){await closeSession(b.dataset.closeSession);return;}if(b.dataset.confirmCloseSession){const id=b.dataset.confirmCloseSession;closeDialog();await closeSession(id,true);return;}if(b.dataset.sendMode){const sel=el('send-mode');if(!sel.disabled){sel.value=b.dataset.sendMode;sel.dispatchEvent(new Event('change',{bubbles:true}));}return;}if(b.dataset.dir){const key=b.dataset.dir==='RX'?'filterRx':b.dataset.dir==='TX'?'filterTx':'filterSys';state[key]=state[key]===false;renderLogs(true);updateUI();return;}if(b.dataset.action){await actions[b.dataset.action]?.();return;}if(b.dataset.mode){state.mode=b.dataset.mode;root.querySelectorAll('[data-mode]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));renderLogs(true);autosave();return;}if(b.dataset.commandFill){const c=lookup(b.dataset.commandFill);if(c)fill(c);}if(b.dataset.commandSend){const c=lookup(b.dataset.commandSend);if(c)await send(c);}if(b.dataset.commandEdit)editCommand(b.dataset.commandEdit);}catch(error){notify(error.message);}});
root.addEventListener('click',e=>{if(!el('display-pop').hidden&&!e.target.closest('.su-display-box'))el('display-pop').hidden=true;});
const windowChromeControl='button,a,input,select,textarea,label,[data-dropdown],[data-slot=select-content]';
function chromeMove(cmd){if(api&&api.windowCommand)api.windowCommand(cmd).catch(()=>{});}
function edgeHit(e){
  const b=6,w=window.innerWidth,h=window.innerHeight;
  const l=e.clientX<=b,r=e.clientX>=w-b,t=e.clientY<=b,bo=e.clientY>=h-b;
  if(!(l||r||t||bo))return '';
  if(e.target.closest&&e.target.closest(windowChromeControl+',.su-wctl'))return '';
  if(t&&l)return 'resize-topleft';
  if(t&&r)return 'resize-topright';
  if(bo&&l)return 'resize-bottomleft';
  if(bo&&r)return 'resize-bottomright';
  if(l)return 'resize-left';
  if(r)return 'resize-right';
  if(t)return 'resize-top';
  return 'resize-bottom';
}
const edgeCursor={'resize-topleft':'nwse-resize','resize-bottomright':'nwse-resize','resize-topright':'nesw-resize','resize-bottomleft':'nesw-resize','resize-left':'ew-resize','resize-right':'ew-resize','resize-top':'ns-resize','resize-bottom':'ns-resize'};
window.addEventListener('mousemove',e=>{const hit=edgeHit(e);document.documentElement.style.cursor=hit?(edgeCursor[hit]||''):'';});
window.addEventListener('mousedown',e=>{if(e.button!==0)return;const hit=edgeHit(e);if(!hit)return;e.preventDefault();e.stopPropagation();chromeMove(hit);},true);
const header=root.querySelector('.su-header');
if(header){
  header.addEventListener('mousedown',e=>{if(e.button!==0||e.detail>1)return;if(e.target.closest(windowChromeControl))return;chromeMove('drag');});
  header.addEventListener('dblclick',e=>{if(e.target.closest(windowChromeControl))return;chromeMove('maximize');});
}
root.addEventListener('input',e=>{if(e.target.matches?.('[data-level-color]')){const k=e.target.dataset.levelColor,v=String(e.target.value).toLowerCase();if(/^#[0-9a-f]{6}$/.test(v)){levelColors={...levelColors,[k]:v};applyLogLook();autosave();}return;}if(e.target.matches?.('[data-rtt]'))rttFieldsChanged();if(e.target===el('input')){state.histIndex=-1;state.histDraft=null;saveFields();updatePreview();autosave();}if(e.target===el('search')){state.query=e.target.value.trim();const {error}=currentSearch();if(error)notify(error);state.currentHit=null;state.hit=-1;renderLogs(true);}if(e.target===el('command-filter'))renderCommands();if(e.target===el('custom-baud')&&!['opening','closing'].includes(state.status)){state.baud=e.target.value;state.customBaud=e.target.value;if(validBaud(state))state.lastGoodBaud=state.baud;updateUI();autosave();}});
root.addEventListener('change',async e=>{const x=e.target;try{if(x.matches('[data-rtt-device-picker]')){const input=el('dialog-body').querySelector('[data-rtt="device"]');if(x.value&&input&&!input.disabled){input.value=x.value;rttFieldsChanged();}x.value='';return;}if(x.matches('[data-rtt]'))rttFieldsChanged();if(x.matches('[data-privacy]')){if(x.dataset.privacy==='remember')rememberInput=x.checked;else autoUpdate=x.checked;autosave();}if([el('send-mode'),el('encoding'),el('ending'),el('interval')].includes(x)){saveFields();updatePreview();autosave();}if([el('highlight'),el('only-matches'),el('autoscroll')].includes(x)){saveFields();if(x===el('autoscroll')&&x.checked)state.tailExpanded=false;renderLogs(true);autosave();}if(x===el('port')&&!busy(state)){state.path=x.value;mount();autosave();}if(x===el('baud')&&!['opening','closing'].includes(state.status)){el('custom-baud-field').hidden=x.value!=='custom';state.baud=x.value==='custom'?el('custom-baud').value:x.value;if(validBaud(state))state.lastGoodBaud=state.baud;updateUI();autosave();if(x.value==='custom')el('custom-baud').focus();}if(x===el('receive-newline')&&!state.paused){state.receiveNewline=x.value;state.model.setNewline(x.value);renderLogs(true);autosave();}if([el('wrap-lines'),el('show-meta'),el('log-font-size')].includes(x)){state.wrapLines=el('wrap-lines').checked;state.showMeta=el('show-meta').checked;state.logFontSize=el('log-font-size').value;displaySettings();autosave();}if(x===el('receive-encoding')&&!state.paused){state.receiveEncoding=x.value;state.model.setEncoding(x.value);if(state.paused)state.frozen=state.model.rows.map(r=>({...r,parts:r.parts.slice(),sources:r.sources.slice()}));renderLogs(true);autosave();}if(x===el('command-group')){if(x.value==='all')commandView='all';else{commandView='group';state.group=x.value;}renderCommands();autosave();}if(x===el('history')&&x.value!==''){const c=state.history[Number(x.value)];if(c)fill(c);x.value='';}if(x===el('capture')){const s=state,on=x.checked;try{if(s.everOpened)applyBackend(s.id,await api.setCapture(s.id,on));else s.capture=on;}catch(error){x.checked=s.capture;throw error;}autosave();}if(x===el('always-top')){alwaysTop=x.checked;await api.setAlwaysOnTop(alwaysTop);autosave();}if(x.matches('[data-new-port]'))root.querySelector('[data-new-path]').value=x.value;}catch(error){notify(error.message);}finally{root.dispatchEvent(new Event('serial-chrome-state'));}});
root.addEventListener('compositionstart',e=>{if(e.target===el('input'))inputComposing=true;});
root.addEventListener('compositionend',e=>{if(e.target===el('input'))inputComposing=false;});
// Select-all and copy are scoped to the log. Inputs keep their native behaviour.
function editableTarget(t){return !!(t&&t.closest&&t.closest('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]),textarea,select,[contenteditable=""],[contenteditable="true"]'));}
function hasLogSelection(){const sel=window.getSelection();return !!(sel&&!sel.isCollapsed&&el('logs').contains(sel.anchorNode));}
function selectLog(){if(!state.tailExpanded&&state.autoscroll&&!state.paused&&!state.query&&state.hasOlder)renderLogs(true,'select');const logs=el('logs'),sel=window.getSelection();if(!sel)return;sel.removeAllRanges();if(!logs.querySelector('.su-log-row'))return;const range=document.createRange();range.selectNodeContents(logs);sel.addRange(range);}
function rowLine(row){const part=c=>(row.querySelector(c)?.textContent||'');return [part('.su-log-time'),part('.su-log-direction'),part('.su-log-content')].filter(Boolean).join(' ');}
function logSelectionText(sel){if(!sel||sel.isCollapsed||!sel.rangeCount)return null;const logs=el('logs'),range=sel.getRangeAt(0);const c=range.commonAncestorContainer;if(!(logs.contains(c)||(c.contains&&c.contains(logs))))return null;const rowsIn=[...logs.querySelectorAll('.su-log-row')].filter(r=>sel.containsNode(r,true));if(!rowsIn.length)return null;if(rowsIn.length===1&&!sel.containsNode(rowsIn[0],false))return sel.toString();return rowsIn.map(rowLine).join('\r\n');}
document.addEventListener('keydown',e=>{if(!(e.ctrlKey||e.metaKey)||e.altKey||e.shiftKey||String(e.key).toLowerCase()!=='a')return;if(editableTarget(e.target))return;e.preventDefault();if(el('overlay').hidden)selectLog();});
document.addEventListener('copy',e=>{if(editableTarget(e.target)&&editableTarget(document.activeElement))return;const text=logSelectionText(window.getSelection());if(text===null)return;e.preventDefault();e.clipboardData?.setData('text/plain',text);});
root.addEventListener('keydown',e=>{
  if(!el('overlay').hidden){
    // A kit select owns Escape before the enclosing dialog. Ignore SDK events
    // already handled by its popup keyboard controller.
    if(e.defaultPrevented)return;
    if(e.key==='Escape'&&!el('overlay').querySelector('[data-glass-popup][data-open]')){closeDialog();e.preventDefault();}
    if(e.key==='Tab'){
      const all=[...el('overlay').querySelectorAll('button:not(:disabled),input:not(:disabled):not([type=hidden]),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]')]
        .filter(n=>n.tabIndex>=0&&!n.closest('[hidden],[inert],.su-glass-source')&&!n.disabled);
      const first=all[0],last=all.at(-1);
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
    }
    return;
  }
  if(e.defaultPrevented)return;
  if(e.key==='Escape'&&!el('more-pop').hidden){el('more-pop').hidden=true;e.preventDefault();return;}if(e.key==='Escape'&&!el('display-pop').hidden){el('display-pop').hidden=true;e.preventDefault();return;}
  if(e.target===el('search')&&e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&state.query){
    e.preventDefault();findHit(e.shiftKey?-1:1);return;
  }
  if(e.target===el('input')&&!e.isComposing&&e.keyCode!==229&&!inputComposing){
    if(e.key==='Tab'&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey){
      e.preventDefault();
      if(e.repeat||shell.block(state))return;
      const x=el('input');
      if(!completion&&!x.readOnly&&!x.disabled&&state.draft.mode==='text'&&!state.sending&&
         !state.periodic&&!state.periodicChanging&&!rttReadOnly(state)&&
         x.selectionStart===x.value.length&&x.selectionEnd===x.value.length&&shell.request(state,x.value,state.draftRevision))return;
      completeKey(e);return;
    }
    if(e.key==='Escape'&&(shell.cancel(state)||completeKey(e))){e.preventDefault();return;}
    if(e.key!=='Shift')clearCompletion();
    if(e.key==='Enter'&&!e.shiftKey&&!e.altKey&&!e.metaKey){
      e.preventDefault();if(!e.repeat){state.histIndex=-1;state.histDraft=null;saveFields();send();}return;
    }
    if((e.key==='ArrowUp'||e.key==='ArrowDown')&&historyKey(e)){e.preventDefault();return;}
  }
  if(e.ctrlKey&&e.key.toLowerCase()==='f'){e.preventDefault();el('search').focus();el('search').select();}
  if(e.target.matches('[data-session]')&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){
    e.preventDefault();const i=sessions.indexOf(state),n=e.key==='Home'?0:e.key==='End'?sessions.length-1:(i+(e.key==='ArrowRight'?1:-1)+sessions.length)%sessions.length;
    switchTo(sessions[n].id);root.querySelector('[data-session="'+state.id+'"]').focus();
  }
});
el('overlay').addEventListener('click',e=>{if(e.target===el('overlay'))closeDialog();});
el('screen').addEventListener('scroll',()=>{
  if(!state||hasLogSelection())return;
  const scr=el('screen');
  if(scr.scrollHeight&&scr.scrollTop===state.programmedTop)return;
  state.programmedTop=null;
  if(scr.scrollTop<20&&state.hasOlder){
    if(!state.query&&!state.paused)state.tailExpanded=true;
    renderLogs(true,'older');
  }else if(atLogBottom()){
    if(state.hasNewer){renderLogs(true,'newer');return;}
    state.tailExpanded=false;
    state.seenId=state.logDom?.ids.at(-1)??null;
    el('new-data').hidden=true;
  }
});
function diag(text){if(api&&api.diag)api.diag(String(text).slice(0,300)).catch(()=>{});}
// Numeric, local-only heartbeat. No port names, payloads or search strings.
// Chromium's optional heap estimate excludes native and GPU allocations.
setInterval(()=>{
  if(!api?.diag||!state||!sessions.some(s=>s.status==='connected'))return;
  const sum=f=>sessions.reduce((total,s)=>total+f(s),0);
  diag('memory renderer heapB='+(performance.memory?.usedJSHeapSize??-1)+
    ' rows='+sum(s=>s.model.rowCount)+' parts='+sum(s=>s.model.partCount)+
    ' rowB='+sum(s=>s.model.rowBytes)+' recordB='+sum(s=>s.model.recordBytes)+
    ' trimmed='+sum(s=>s.model.trimmed)+' frozenRows='+sum(s=>s.frozen?.length||0)+
    ' domRows='+el('logs').childElementCount);
},15000);
async function boot(){if(!api){el('logs').textContent='请通过桌面程序启动串口助手。';return;}const results=await Promise.allSettled([api.initialize(),api.listPorts()]);if(results[0].status==='rejected'){notify('初始化失败：'+results[0].reason.message);return;}const data=results[0].value;commands=data.config.commands;rememberInput=data.config.ui?.privacyVersion===1&&data.config.ui?.rememberInput===true;autoUpdate=data.config.ui?.autoUpdate===true;jlinkDefaults=normalizeRTT(data.config.ui?.jlink||data.rttDefaults);logTheme=normalizeLogTheme(data.config.ui?.logTheme);levelColors=normalizeLevelColors(data.config.ui?.levelColors);renderLevelInputs();applyLogLook();try{if(localStorage.getItem('sa-rail')==='off')root.classList.add('su-rail-off');}catch{}railTitle();sessions=data.config.devices.map(d=>newSession({...d,privacyVersion:data.config.ui?.privacyVersion}));if(!sessions.length)sessions=[newSession()];state=sessions.find(s=>s.id===data.config.activeId)||sessions[0];if(results[1].status==='fulfilled')ports=results[1].value;else notify('串口枚举失败，可手动输入。');el('version').textContent='v'+data.version;logsDirectory=data.logsDirectory||'';diag('theme=white size='+window.innerWidth+'x'+window.innerHeight+' dpr='+window.devicePixelRatio);alwaysTop=!!data.config.ui?.alwaysTop;el('always-top').checked=alwaysTop;api.setAlwaysOnTop(alwaysTop).catch(()=>{});mount();if(autoUpdate&&api.checkUpdate)setTimeout(()=>checkUpdate(false),2500);if(data.warning)notify(data.warning);if(api.ready){document.fonts.ready.then(()=>{const screen=el('screen').getBoundingClientRect(),card=el('status-card'),footer=card.getBoundingClientRect();const inside=r=>r.left>=-2&&r.top>=-2&&r.right<=window.innerWidth+2&&r.bottom<=window.innerHeight+2;api.ready({version:data.version,fontReady:document.fonts.check('14px "OPPO Sans UI"'),layoutOK:screen.width>=200&&screen.height>=100&&inside(screen)&&(!card.getClientRects().length||inside(footer)),screenHeight:Math.round(screen.height),windowHeight:window.innerHeight,font:getComputedStyle(el('screen')).fontFamily,receiveNewline:state.receiveNewline}).catch(e=>notify(e.message));});}
api.onBatch(batch=>{try{for(const event of batch.events){const s=sessions.find(x=>x.id===event.id);if(!s)continue;if(event.type==='record'&&event.record.seq>s.clearCutoff){s.model.append(event.record);if(event.record.direction==='RX'&&!s.periodic&&!rttReadOnly(s))shell.receive(s,event.record.dataBytes??event.record.dataBase64);s.dirty=true;if(s!==state&&event.record.direction==='RX')s.unread++;}if(event.type==='warning')notify((s.path||'串口')+'：'+event.text);if(event.type==='state')applyBackend(s.id,event.state);}for(const b of batch.states)applyBackend(b.id,b);}finally{api.ack().catch(()=>{});}});
api.onClosing(()=>save().catch(()=>{}).finally(()=>api.quit()));
setInterval(()=>{if(!state?.dirty)return;if(performance.now()-lastRender<Math.min(1000,renderCost*4))return;const selection=window.getSelection();if(selection&&!selection.isCollapsed&&el('screen').contains(selection.anchorNode))return;renderLogs();},100);
setInterval(async()=>{try{const next=await api.listPorts();if(JSON.stringify(next)!==JSON.stringify(ports)){ports=next;if(el('overlay').hidden)renderPorts();}}catch{}},3000);
}
boot().catch(e=>notify(e.message));
