package main

import (
	"sync"
	"sync/atomic"
)

var (
	sandboxOnce sync.Once
	sandboxOK   bool
	sandboxOff  atomic.Bool
)

// SandboxUsable: kernel cho tạo user namespace và Chromium chưa phải dùng dự phòng.
func SandboxUsable() bool {
	sandboxOnce.Do(func() { sandboxOK = probeUserNS() })
	return sandboxOK && !sandboxOff.Load()
}

func disableSandbox() { sandboxOff.Store(true) }
