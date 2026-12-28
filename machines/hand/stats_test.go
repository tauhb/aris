package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReadCgroup(t *testing.T) {
	dir := t.TempDir()
	for name, v := range map[string]string{"memory.current": "123\n", "memory.max": "max\n", "pids.current": "7\n"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(v), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	got := readCgroup(dir)
	if got != (MachineStats{MemCurrent: 123, MemMax: 0, Pids: 7}) {
		t.Fatalf("sai số: %+v", got)
	}
}
