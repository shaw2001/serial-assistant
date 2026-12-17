package main

import "time"

// Wait for the native NavigationStarting guard to count a new canceled
// navigation. A stale count does not pass. The caller is not the UI thread.
func waitForSmokeNavigationBlock(before uint64, count func() uint64, timeout time.Duration) (uint64, bool) {
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	for {
		if n := count(); n > before {
			return n, true
		}
		select {
		case <-tick.C:
		case <-deadline.C:
			n := count()
			return n, n > before
		}
	}
}

// Only evaluated by --smoke-test, using the real offline-bundled renderer.
const smokeDropdownProbe = `
async function checkDropdowns() {
  async function waitFor(test, message) {
    const end = performance.now() + 2500;
    for (;;) {
      const value = test();
      if (value) return value;
      if (performance.now() >= end) throw new Error(message);
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  }
  const get = selector => document.querySelector(selector);
  const visible = el => el && el.getBoundingClientRect().width > 0 &&
    el.getBoundingClientRect().height > 0;
  const openMenu = () => get('[data-slot=select-content][data-open]');
  async function open(trigger, expected) {
    trigger.click();
    return waitFor(() => {
      const menu = openMenu();
      const options = menu && [...menu.querySelectorAll('[role=option]')];
      if (!options || options.length !== expected || !visible(menu)) return null;
      const canRead = option => {
        if (option.hasAttribute('data-disabled')) return false;
        for (let part = option; part; part = part.parentElement) {
          if (Number(getComputedStyle(part).opacity) < .85) return false;
          if (part === menu) break;
        }
        const r = option.getBoundingClientRect();
        return option.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
      };
      return options.some(canRead) ? menu : null;
    }, 'Menu did not expose readable options: ' + expected);
  }
  const port = await waitFor(() => get('[data-dropdown=port] [role=combobox]'), 'COM menu uses native select');
  const baud = await waitFor(() => get('[data-dropdown=baud] [role=combobox]'), 'Baud menu uses native select');
  if (!visible(port) || visible(get('[data-el=port]')) || visible(get('[data-el=baud]'))) {
    throw new Error('Original serial settings select is still exposed');
  }
  const baudMenu = await open(baud, get('[data-el=baud]').options.length);
  const chosen = baudMenu.querySelector('[aria-selected=true]') ||
    [...baudMenu.querySelectorAll('[role=option]')].find(option => option.textContent.trim() === get('[data-el=baud]').value);
  if (!chosen) throw new Error('No selected baud rate in glass menu');
  chosen.click();
  await waitFor(() => !openMenu(), 'Baud menu did not close');
  get('[data-el=params-summary]').click();
  const data = await waitFor(() => get('[data-param=data]'), 'Serial parameter dialog did not open');
  const modal = data.closest('.su-dialog');
  const dataTrigger = await waitFor(() => modal.querySelector('[data-glass-select] [role=combobox]'), 'Data bits field did not mount');
  const menu = await open(dataTrigger, data.options.length);
  if (parseFloat(getComputedStyle(menu).borderTopWidth) > 1) throw new Error('Native popover frame is visible');
  const box = menu.getBoundingClientRect();
  if (box.left < -2 || box.right > innerWidth + 2 || box.top < -2 || box.bottom > innerHeight + 2) {
    throw new Error('Data bits menu overflows WebView');
  }
  const body = get('[data-el=dialog-body]');
  if (body.scrollWidth > body.clientWidth + 1) throw new Error('Dialog horizontal overflow: ' + body.scrollWidth + '/' + body.clientWidth + ' viewport=' + innerWidth + 'x' + innerHeight + ' DPR=' + devicePixelRatio);
  const alternate = [...menu.querySelectorAll('[role=option]')].find(option => option.textContent.trim() !== data.value);
  alternate.click();
  await waitFor(() => !openMenu() && data.value === alternate.textContent.trim(), 'Dialog choice did not update the form');
  return 'passed';
}
`
