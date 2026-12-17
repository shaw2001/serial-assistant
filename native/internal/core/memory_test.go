package core

import (
	"bytes"
	"encoding/base64"
	"testing"
	"time"
)

func TestRXBudgetAccountsForLargeAndTinyReads(t *testing.T) {
	b := make(rxBudget, rxQueueBytes/rxCharge)
	if cap(b) < rxQueueChunks || rxQueueBytes > 16<<20 {
		t.Fatal("unexpected receive limits")
	}
	for i := 0; i < rxQueueBytes/rxReadSize; i++ {
		b.reserve(rxReadSize)
	}
	if len(b) != cap(b) {
		t.Fatalf("full reads charge %d of %d", len(b), cap(b))
	}
	b.release(rxReadSize)
	b.reserve(1)
	b.reserve(rxCharge + 1)
	if len(b) != cap(b)-rxReadSize/rxCharge+3 {
		t.Fatal("fractional charges not rounded up")
	}
}

func TestCacheSharesRawDataAndTrimRespectsFrozenExport(t *testing.T) {
	old := historyMaxBytes
	historyMaxBytes = 16 * 1024
	defer func() { historyMaxBytes = old }()
	s := NewService(t.TempDir(), nil)
	x := &session{id: "session-memory", started: time.Now(), history: make([]historyEntry, 0, 8)}
	s.sessions[x.id] = x
	add := func(value byte) { s.recordLocked(x, "RX", bytes.Repeat([]byte{value}, 8192), "") }
	add('a')
	if x.records[0].rec.DataBase64 != "" || &x.history[0].data[0] != &x.records[0].data[0] {
		t.Fatal("cache duplicated payload")
	}
	backing := x.history
	add('b')
	if backing[0].data != nil || x.historyTrimmed != 1 {
		t.Fatal("evicted data still referenced")
	}
	frozen, _, _, err := s.snapshotAll(x.id)
	if err != nil {
		t.Fatal(err)
	}
	add('c')
	if frozen[0].data[0] != 'b' || x.history[0].data[0] != 'c' {
		t.Fatal("frozen export mutated on trim")
	}
	view, _, err := s.Records(x.id, "visible", []uint64{1, 3})
	if err != nil || len(view) != 2 || view[0].DataBase64 != base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{'a'}, 8192)) || view[1].Seq != 3 {
		t.Fatal("cache export altered")
	}
}

func TestIdleCaptureRotationsKeepOnlyRealSegments(t *testing.T) {
	p := newMock()
	s := NewService(t.TempDir(), func(Options) (Port, error) { return p, nil })
	defer s.Shutdown()
	const id = "session-rotate"
	if _, err := s.Open(id, opts("COM1")); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 32; i++ {
		_, files, _, err := s.snapshotAll(id)
		if err != nil || len(files) != 1 {
			t.Fatalf("rotation %d files=%v err=%v", i, files, err)
		}
	}
	state, err := s.Snapshot(id)
	if err != nil || state.(map[string]any)["recorded"].(uint64) != 1 {
		t.Fatalf("lost or double counted original segment: %v %v", state, err)
	}
}
