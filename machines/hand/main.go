package main

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
)

var version = "0.1.0" // build ghi đè bằng -X main.version

func main() {
	if code, ok := runCLI(os.Args[1:]); ok {
		os.Exit(code)
	}
	root := os.Getenv("ARIS_ROOT")
	if root == "" {
		root, _ = os.UserHomeDir()
	}
	cfg := Config{
		URL: os.Getenv("ARIS_HUB_URL"), MachineID: os.Getenv("ARIS_MACHINE_ID"), Token: os.Getenv("ARIS_MACHINE_TOKEN"),
		Root: root, Version: version, Caps: []string{"shell", "fs", "fs.chunk", "stream"},
	}
	if _, err := exec.LookPath("Xvnc"); err == nil {
		cfg.Caps = append(cfg.Caps, "screen", "browser")
		if SandboxUsable() {
			cfg.Caps = append(cfg.Caps, "chromium-sandbox")
		}
	}
	if cfg.URL == "" || cfg.MachineID == "" || cfg.Token == "" {
		slog.Error("thiếu ARIS_HUB_URL, ARIS_MACHINE_ID hoặc ARIS_MACHINE_TOKEN")
		os.Exit(2)
	}
	// Token chỉ cần lúc kết nối: xoá khỏi môi trường để lệnh của bot không đọc được.
	_ = os.Unsetenv("ARIS_MACHINE_TOKEN")
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := Run(ctx, cfg); err != nil {
		os.Exit(1)
	}
}
