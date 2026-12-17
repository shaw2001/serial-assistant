// A separate, opt-in key stream. The remote shell owns the line and completion;
// never derive edits from asynchronous logs or replay the local send draft.
const endings = {none: '\r', cr: '\r', lf: '\n', crlf: '\r\n'};
const MAX_PENDING = 64, MAX_COMMIT = 512;
const controls = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/u;

export function bindTerminal({root, el, current, readOnly, send, refresh, notify}) {
  const button = el('terminal-toggle'), input = el('terminal-input');
  const bar = input.closest('.su-send');
  let stream = null, pending = null, composing = false;
  const eligible = s => s && s.status === 'connected' && !readOnly(s) && !s.periodic &&
    !s.periodicChanging && !s.sending && s.draft.mode === 'text' && !s.inputUncertain;
  const live = () => stream && stream.session === current() && eligible(current());
  const busy = () => !!stream || pending === current();

  function discard() {
    if (stream) stream.queue.length = 0;
    stream = null;
    composing = false;
    input.value = '';
  }

  function stop(reason) {
    if (!stream) return;
    discard();
    refresh();
    if (reason) notify(reason + '已退出终端，请确认设备端是否留有未完成的命令。');
  }

  // Called after normal send/RTT controls refresh, including state snapshots.
  function sync() {
    if (stream && !live()) discard();
    const active = !!stream;
    button.disabled = !active && (!eligible(current()) || !!pending);
    button.setAttribute('aria-pressed', String(active));
    bar.classList.toggle('su-terminal-active', active);
    input.hidden = !active;
    el('input').hidden = active;
    if (active) {
      bar.querySelectorAll('[data-send-mode]').forEach(b => b.setAttribute('aria-pressed', 'false'));
      el('history').disabled = true;
      root.querySelectorAll('[data-command-fill]').forEach(b => b.disabled = true);
    }
    if (busy()) {
      el('send').disabled = true;
      el('periodic').disabled = true;
      root.querySelectorAll('[data-command-send]').forEach(b => b.disabled = true);
    }
  }

  button.addEventListener('click', () => {
    if (!el('overlay').hidden) return;
    if (stream) {
      stop();
      el('input').focus();
    } else if (eligible(current()) && !pending) {
      stream = {session: current(), queue: []};
      refresh();
      input.focus();
    }
  });
  el('send-mode').addEventListener('change', () => stop());

  // Native Send validates text/encoding and drains before resolving. Only one
  // write can be in flight. A stale resolution must never drain a new queue.
  async function drain(run) {
    pending = run.session;
    try {
      while (stream === run && live() && run.queue.length) {
        const result = await send(run.session.id, run.queue.shift());
        if (result?.status !== 'submitted') throw new Error('设备未确认写入');
      }
    } catch (err) {
      if (stream === run) stop('写入失败：' + err.message + '。');
    } finally {
      pending = null;
      if (stream !== run) refresh();
    }
  }

  function enqueue(content) {
    if (!live() || !el('overlay').hidden || document.activeElement !== input) return;
    if (stream.queue.length >= MAX_PENDING) {
      stop('待发送按键过多，已丢弃未提交的输入。');
      return;
    }
    stream.queue.push({content, mode: 'text', encoding: current().draft.encoding, ending: 'none'});
    if (!pending) void drain(stream);
  }

  function commit(text) {
    input.value = '';
    if (!text) return;
    if (text.length > MAX_COMMIT || controls.test(text)) {
      notify('终端仅接收不含控制字符的单行文本，每次最多 512 个字符。');
      return;
    }
    enqueue(text);
  }

  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', e => {
    if (!composing) return;
    composing = false;
    commit(e.data);
  });
  input.addEventListener('input', e => {
    if (composing || e.isComposing) return;
    if (e.inputType && e.inputType !== 'insertText') {
      input.value = ''; // no IME replay, drag/drop, undo or automatic edits
      return;
    }
    commit(input.value);
  });
  input.addEventListener('paste', e => {
    e.preventDefault();
    if (!composing) commit(e.clipboardData?.getData('text/plain'));
  });
  input.addEventListener('drop', e => e.preventDefault());
  input.addEventListener('keydown', e => {
    if (!live() || composing || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      stop();
      el('input').focus();
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const control = e.key === 'Tab' ? '\t' : e.key === 'Backspace' ? '\b' :
      e.key === 'Enter' ? endings[current().draft.ending] : '';
    if (!control) return;
    e.preventDefault();
    if (!e.repeat || e.key === 'Backspace') enqueue(control);
  });
  return {busy, sync, stop};
}
