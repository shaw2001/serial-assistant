package core

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

func TestCompareRust(t *testing.T) {
	k := os.Getenv("CASE")
	if k == "" {
		return
	}
	x := &session{id: "session-a", started: time.Now(), status: "connected", options: Options{Path: "COM1", BaudRate: 115200, DataBits: 8, Parity: "none", StopBits: 1, Flow: "none"}}
	s := NewService("", nil)
	s.sessions[x.id] = x
	n := 64
	if k == "rx4096" {
		n = 4096
	}
	b := bytes.Repeat([]byte{0xa5}, n)
	p := Payload{Content: strings.Repeat("A5 5A 00 FF ", 1024), Mode: "hex", Encoding: "utf-8", Ending: "none"}
	if k == "gbk" {
		p.Mode = "text"
		p.Encoding = "gbk"
		p.Content = strings.Repeat("串口测试", 512)
	}
	if k == "defaults" {
		json.NewEncoder(os.Stdout).Encode(DefaultConfig())
		return
	}
	total := 0
	start := time.Now()
	if strings.HasPrefix(k, "rx") {
		for i := 0; i < 65536; i++ {
			s.recordLocked(x, "RX", b, "")
			if i%64 == 63 {
				z, e := json.Marshal(s.Batch())
				if e != nil {
					t.Fatal(e)
				}
				total += len(z)
			}
		}
	} else {
		for i := 0; i < 4096; i++ {
			z, e := p.Bytes()
			if e != nil {
				t.Fatal(e)
			}
			total += len(z)
		}
	}
	fmt.Println("RESULT", time.Since(start).Nanoseconds(), total)
}

func TestThroughput(t *testing.T) {
	path := os.Getenv("BENCH_PTY")
	if path == "" {
		return
	}
	s := NewService(t.TempDir(), OpenSerial)
	defer s.Shutdown()
	if _, e := s.Open("session-a", Options{Path: path, BaudRate: 115200, DataBits: 8, Parity: "none", StopBits: 1, Flow: "none"}); e != nil {
		t.Fatal(e)
	}
	fmt.Println("READY")
	for {
		b := s.Batch().(map[string]any)
		_, e := json.Marshal(b)
		if e != nil {
			t.Fatal(e)
		}
		x := b["states"].([]any)[0].(map[string]any)
		if x["rx"].(uint64) >= uint64(os.Getenv("SIZE")[0]-48)<<20 {
			fmt.Println("DONE", x["viewDropped"])
			break
		}
		time.Sleep(time.Millisecond)
	}
	_, e := s.Export(os.Getenv("OUT"), ExportOptions{ID: "session-a", Scope: "all", Format: "jsonl", Encoding: "utf-8"})
	if e != nil {
		t.Fatal(e)
	}
}
