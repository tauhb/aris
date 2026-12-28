package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// MachineStats là RAM và số tiến trình của máy, đọc từ cgroup v2 của container.
type MachineStats struct {
	MemCurrent int64 `json:"memCurrent"`
	MemMax     int64 `json:"memMax"`
	Pids       int64 `json:"pids"`
	// Chromium chạy có sandbox (không phải dự phòng --no-sandbox).
	ChromiumSandbox bool `json:"chromiumSandbox"`
}

func cgroupDir() string {
	if d := os.Getenv("ARIS_CGROUP_DIR"); d != "" {
		return d
	}
	return "/sys/fs/cgroup"
}

// readCgroup đọc số từ cgroup; "max" hoặc tệp không có thì trả 0.
func readCgroup(dir string) MachineStats {
	num := func(name string) int64 {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return 0
		}
		n, _ := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
		return n
	}
	return MachineStats{MemCurrent: num("memory.current"), MemMax: num("memory.max"), Pids: num("pids.current")}
}
