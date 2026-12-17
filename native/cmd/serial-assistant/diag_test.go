package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"io.github.shaw2001/serialassistant/internal/core"
)

func TestDiagLogAppendsSanitizedLines(t *testing.T) {
	path := filepath.Join(t.TempDir(), "diag.log")
	d := openDiagLog(path)
	d.Printf("build=%d\nhr=%#x", 22631, 0x80070057)
	d.Printf("%s", strings.Repeat("x", 2000))
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\r\n")
	if len(lines) != 2 || !strings.Contains(lines[0], "build=22631 hr=0x80070057") || len(lines[1]) > 700 {
		t.Fatalf("unexpected log: %q", b)
	}
	var nilLog *diagLog
	nilLog.Printf("ignored")
}

func TestMemoryLogRotatesDuringUseAndSkipsIdle(t *testing.T) {
	path := filepath.Join(t.TempDir(), "memory.log")
	d := openDiagLog(path)
	d.writeMemory(core.MemoryStats{})
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("unexpected idle sample")
	}
	for i := 0; i < 2; i++ {
		if err := os.WriteFile(path, bytes.Repeat([]byte{'a' + byte(i)}, diagLogLimit), 0600); err != nil {
			t.Fatal(err)
		}
		d.writeMemory(core.MemoryStats{Connected: 2, QueueCharge: 8192, HistoryBytes: 200000, ViewDropped: 123})
		archived, err := os.ReadFile(path + ".1")
		if err != nil || len(archived) != diagLogLimit || archived[0] != 'a'+byte(i) {
			t.Fatalf("bad rotation: %v", err)
		}
		current, err := os.ReadFile(path)
		if err != nil || len(current) > 700 || !strings.Contains(string(current), "memory host ports=2") ||
			!strings.Contains(string(current), "queueChargeB=8192") || !strings.Contains(string(current), "viewDroppedB=123") {
			t.Fatalf("bad memory sample: %q %v", current, err)
		}
	}
}
