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
