package main

import (
	"fmt"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"io.github.shaw2001/serialassistant/internal/core"
)

// diagLog is a small append-only text log the user can send back when the
// window misbehaves. It never holds serial data, only runtime diagnostics.
type diagLog struct {
	mu   sync.Mutex
	path string
}

const diagLogLimit = 256 * 1024

func openDiagLog(path string) *diagLog {
	return &diagLog{path: path}
}

func (d *diagLog) Printf(format string, args ...any) {
	if d == nil || d.path == "" {
		return
	}
	line := time.Now().Format("2006-01-02 15:04:05.000 -0700 ") + sanitizeDiag(fmt.Sprintf(format, args...)) + "\r\n"
	d.mu.Lock()
	defer d.mu.Unlock()
	// Bound long-running sessions too. Keep the preceding sample window
	// across a restart so that a crash near rotation remains diagnosable.
	if info, err := os.Stat(d.path); err == nil && info.Size()+int64(len(line)) > diagLogLimit {
		if os.Rename(d.path, d.path+".1") != nil {
			return
		}
	}
	f, err := os.OpenFile(d.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		return
	}
	_, _ = f.WriteString(line)
	_ = f.Close()
}

// sanitizeDiag keeps one printable line of bounded length.
func sanitizeDiag(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	if len(s) > 600 {
		s = s[:600] + "…"
	}
	return s
}

// Sample independently of the page event loop: a blocked renderer cannot
// submit its own heartbeat. Never include serial contents or user inputs.
func (d *diagLog) watchMemory(s *core.Service) func() {
	if d == nil {
		return func() {}
	}
	stop := make(chan struct{})
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				d.writeMemory(s.MemoryStats())
			}
		}
	}()
	return func() { close(stop) }
}

func (d *diagLog) writeMemory(m core.MemoryStats) {
	if m.Connected == 0 {
		return
	}
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	d.Printf("memory host ports=%d heapB=%d gc=%d queueChargeB=%d eventsB=%d cacheB=%d historyB=%d historyTrimmed=%d viewDroppedB=%d",
		m.Connected, mem.HeapAlloc, mem.NumGC, m.QueueCharge, m.EventBytes, m.CacheBytes, m.HistoryBytes, m.HistoryTrimmed, m.ViewDropped)
}
