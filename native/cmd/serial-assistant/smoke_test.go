package main

import (
	"testing"
	"time"
)

func TestSmokeProbeWaitsForNativeNavigationCancellation(t *testing.T) {
	const previous = 3
	polls := 0
	count := func() uint64 {
		polls++
		if polls == 1 {
			return previous // The JS acknowledgement arrived before cancellation.
		}
		return previous + 1
	}
	if got, observed := waitForSmokeNavigationBlock(previous, count, time.Second); !observed || got != previous+1 {
		t.Fatalf("late cancellation was not observed: count=%d, observed=%t", got, observed)
	}
}

func TestSmokeProbeRejectsStaleCounter(t *testing.T) {
	const previous = 3
	if got, observed := waitForSmokeNavigationBlock(previous, func() uint64 { return previous }, 5*time.Millisecond); observed || got != previous {
		t.Fatalf("stale cancellation counted: count=%d, observed=%t", got, observed)
	}
}
