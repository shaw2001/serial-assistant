package core

import (
	"os"
	"testing"
	"time"
)

func TestJournalRotationOnSameClockTick(t *testing.T) {
	dir := t.TempDir()
	tick := time.Unix(123456789, 0)
	names := make([]string, 0, journalNameAttempts)
	for i := 0; i < journalNameAttempts; i++ {
		f, err := createJournalPart(dir, "session-one", 1, tick)
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, f.Name())
		if _, err = f.Write([]byte{byte(i)}); err != nil {
			f.Close()
			t.Fatal(err)
		}
		if err = f.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if f, err := createJournalPart(dir, "session-one", 1, tick); !os.IsExist(err) {
		if f != nil {
			f.Close()
		}
		t.Fatalf("expected bounded collision error, got %v", err)
	}
	for i, name := range names {
		if data, err := os.ReadFile(name); err != nil || len(data) != 1 || data[0] != byte(i) {
			t.Fatalf("segment %d was overwritten: %v %v", i, data, err)
		}
	}
}
