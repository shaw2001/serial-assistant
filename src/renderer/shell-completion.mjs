// FinSH/MSH writes a newline, candidates, then redraws the entire line after Tab.
// Track a bounded ASCII tail of raw RX, independently of the displayed log.
const MAX_RX = 2048, MAX_PREFIX = 48, MAX_LINE = 96;
const QUIET_MS = 120, TIMEOUT_MS = 1800;
const promptRE = /^(msh(?: \/[A-Za-z0-9._/-]{0,80}| ?)>) ?(.*)$/;
const prefixRE = /^[A-Za-z0-9_.-]+$/;
const headRE = /^([^\r\n]*)(?:\r?\n|\r)/;
const lineRE = /^[A-Za-z0-9_.-]+ ?$/;
const endings = {cr:'\r',lf:'\n',crlf:'\r\n'};
const strip = text => text.replace(/\x1b\[[0-9;]*m/g,'');
function recentPrompt(text, first = true) {
  // Skip ordinary logs without splitting the whole RX tail into lines.
  // SGR can decorate the prompt and (on some firmware) individual letters.
  const styled = /m\x1b\[|ms\x1b\[/.test(text)
    ? [...text.matchAll(/m(?:\x1b\[[0-9;]*m)*s(?:\x1b\[[0-9;]*m)*h/g)] : null;
  let at = styled ? (styled.pop()?.index ?? -1) : text.lastIndexOf('msh');
  while (at >= 0) {
    const start = Math.max(text.lastIndexOf('\r', at), text.lastIndexOf('\n', at)) + 1;
    const cr = text.indexOf('\r', at), lf = text.indexOf('\n', at);
    const end = Math.min(cr < 0 ? text.length : cr, lf < 0 ? text.length : lf);
    if (start > 0 || first) {
      const m = promptRE.exec(strip(text.slice(start,end)));
      if (m) return {prompt:m[1], line:m[2], boundary:start > 0};
    }
    if (!start) break;
    if (styled) {
      do { at = styled.pop()?.index ?? -1; } while (at >= start);
    } else at = text.lastIndexOf('msh', start - 1);
  }
  return null;
}

export function createShellCompletion({send, changed, notice, adopt}) {
  const sessions = new WeakMap();
  function get(s) {
    if (!sessions.has(s)) sessions.set(s, {rx:'', first:true, run:null, pending:false, idlePrompt:null});
    return sessions.get(s);
  }
  const connected = s => s.status === 'connected';
  const block = s => get(s).run;
  const waiting = s => ['query','clear','send'].includes(block(s)?.phase);
  function say(s, text) { if (text) notice(s, text); }
  function stopTimers(run) {clearTimeout(run.quiet);clearTimeout(run.timeout);}
  function settle(s,run,phase,message) {
    const x = get(s);
    if (x.run !== run) return;
    stopTimers(run);
    run.phase = phase;
    changed(s);
    say(s, message);
  }

  function inspect(s,run) {
    const x = get(s);
    if (x.run !== run || !run.written || !['query','clear'].includes(run.phase)) return;
    const m = run.observed;
    if (!m || !m.boundary || m.prompt !== run.prompt) return;
    if (run.phase === 'clear' && m.line === '') {
      stopTimers(run);
      x.run = null;
      x.idlePrompt = run.prompt;
      changed(s);
      say(s,'设备命令行已清空，当前输入未发送。');
    } else if (run.phase === 'query' && run.echo && m.line.length <= MAX_LINE &&
               lineRE.test(m.line) && m.line.startsWith(run.prefix)) {
      run.line = m.line;
      settle(s,run,'ready');
      adopt(s,run.prefix,run.line,run.revision);
      say(s,run.line === run.prefix?'设备未扩展前缀；候选见接收区。Enter 发送，Esc 清空设备命令行。':
        '已收到设备补全；Enter 发送，Esc 清空设备命令行。');
    }
  }
  function schedule(s,run) {
    clearTimeout(run.quiet);
    run.quiet = setTimeout(() => inspect(s,run), QUIET_MS);
  }
  function checkIdle(s,run) {
    const x = get(s);
    if (run.phase !== 'uncertain' || x.pending || run.observed?.line !== '') return;
    clearTimeout(run.quiet);
    run.quiet = setTimeout(() => {
      if (connected(s) && x.run === run && run.phase === 'uncertain' && run.observed?.line === '') {
        x.run = null;
        x.idlePrompt = run.prompt;
        changed(s);
        say(s,'收到空 MSH 提示符，可以重新发送。');
      }
    }, QUIET_MS);
  }
  function receive(s, base64) {
    if (!connected(s) || !base64) return;
    const x = get(s);
    // The suffix is sufficient to recognize an idle prompt. If one RX packet
    // crosses the bound, only keep trailing raw bytes (base64 alignment by 4).
    const raw=base64 instanceof Uint8Array;
    const offset = Math.max(0, base64.length - (raw?MAX_RX+3:Math.ceil(MAX_RX/3)*4));
    const text = (offset ? '' : x.rx) + (raw ? String.fromCharCode(...base64.subarray(offset)) : atob(base64.slice(offset)));
    if (offset) x.first = false;
    const drop = Math.max(0,text.length-MAX_RX);
    if (drop) x.first = text[drop-1] === '\r' || text[drop-1] === '\n';
    x.rx = text.slice(drop);
    const m = recentPrompt(x.rx,x.first), run = x.run;
    if (!run) {
      // Asynchronous log lines do not change the last recognized idle shell.
      if (m) x.idlePrompt = m.line === '' ? m.prompt : null;
      return;
    }
    if (run.phase === 'query' && !run.echo) {
      const head = headRE.exec(x.rx)?.[1];
      const bs = '\b'.repeat(run.prefix.length);
      run.echo = head === run.prefix || head === run.prefix+bs || head === bs;
    }
    if (!m || m.prompt !== run.prompt) return;
    const old = run.observed;
    if (old?.line === m.line && old.boundary === m.boundary) return;
    run.observed = m;
    if (run.phase === 'uncertain') {
      checkIdle(s,run);
    } else if (run.phase === 'ready' && m.line !== run.line) {
      settle(s,run,'uncertain','设备重绘的命令行已变化，请按 Esc 重新确认。');
    } else if (['query','clear'].includes(run.phase)) schedule(s,run);
  }
  function reset(s) {
    const x = get(s);
    x.rx = '';
    x.first = true;
    x.idlePrompt = null;
    if (x.run) {
      stopTimers(x.run);
      x.run.written = false;
      x.run.sameConnection = false;
      x.run.observed = null;
      x.run.phase = 'uncertain';
    }
  }
  function canRequest(s,prefix) {
    const x = get(s);
    return connected(s) && !x.pending && !x.run && !!x.idlePrompt &&
      prefix.length <= MAX_PREFIX && prefixRE.test(prefix);
  }
  async function exchange(s,run,content) {
    const x = get(s);
    x.pending = true;
    x.rx = '';
    x.first = true;
    run.observed = null;
    changed(s);
    let ok = false;
    const timeout = run.timeout = setTimeout(() => {
      settle(s,run,'uncertain','没有确认设备回显。请按 Esc 尝试清空设备命令行。');
    }, TIMEOUT_MS);
    try {
      const result = await send(s.id,{mode:'text',encoding:'ascii',ending:'none',content});
      if (result?.status !== 'submitted') throw new Error('写入未确认');
      ok = true;
    } catch {
      settle(s,run,'uncertain','设备写入未确认。请按 Esc 尝试清空设备命令行。');
    } finally {
      x.pending = false;
      if (ok && x.run === run && run.timeout === timeout && connected(s) &&
          ['query','clear'].includes(run.phase)) {
        run.written = true;
        schedule(s,run);
      } else if (x.run === run) checkIdle(s,run);
      changed(s);
    }
  }
  function request(s,prefix,revision) {
    if (!canRequest(s,prefix)) return false;
    const x = get(s);
    x.run = {phase:'query',prefix,prompt:x.idlePrompt,revision,sameConnection:true};
    void exchange(s,x.run,prefix+'\t');
    return true;
  }
  function cancel(s) {
    const x = get(s), run = x.run;
    if (!run) return false;
    if (x.pending || !connected(s)) {
      say(s,'等待写入结束或重新连接，再用 Esc 清空设备命令行。');
      return true;
    }
    if (run.phase === 'clear') return true;
    // Verified by upstream FinSH: Backspace at the start is ignored, while Tab
    // redraws the prompt without executing a command. Never send a newline here.
    // After disconnect only clear on a freshly observed same MSH prompt.
    if (!run.sameConnection && run.observed?.prompt !== run.prompt) {
      say(s,'未确认设备仍在 MSH 命令行；请在设备端清空或复位，等待空提示符。');
      return true;
    }
    stopTimers(run);
    const count = run.phase === 'ready' ? run.line.length : MAX_LINE;
    run.phase = 'clear';
    run.written = false;
    void exchange(s,run,'\b'.repeat(count)+'\t');
    return true;
  }
  function wire(s,draft) {
    const x = get(s), run = x.run, ending = endings[draft.ending];
    if (run?.phase !== 'ready' || x.pending || !ending || draft.mode !== 'text' ||
        !draft.content.startsWith(run.line) || draft.content.length > MAX_LINE ||
        !/^[ -~]+$/.test(draft.content)) return null;
    return {mode:'text',encoding:'ascii',ending:'none',content:draft.content.slice(run.line.length)+ending};
  }
  function beginSend(s) {
    const x = get(s);
    x.rx = '';
    x.first = true;
    x.idlePrompt = null;
    if (x.run) {x.run.observed = null; x.run.phase = 'send';}
  }
  function finishSend(s,ok) {
    const x = get(s);
    if (!x.run) return;
    if (ok && x.run.phase === 'send' && connected(s)) {
      const m = recentPrompt(x.rx,x.first);
      if (m?.line === '') x.idlePrompt = m.prompt;
      x.run = null;
    }
    else {
      x.run.phase = 'uncertain';
      checkIdle(s,x.run);
      say(s,'未确认设备命令行状态。请按 Esc 恢复后再发送。');
    }
  }
  return {block,waiting,receive,reset,canRequest,request,cancel,wire,beginSend,finishSend};
}
