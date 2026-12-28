package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestExecOutputAndExitCode(t *testing.T) {
	root := t.TempDir()
	r, err := Exec(context.Background(), root, ShellParams{Command: "echo xin chào; echo lỗi >&2; exit 3"})
	if err != nil {
		t.Fatal(err)
	}
	if r.ExitCode != 3 || strings.TrimSpace(r.Stdout) != "xin chào" || strings.TrimSpace(r.Stderr) != "lỗi" {
		t.Fatalf("kết quả sai: %+v", r)
	}
}

func TestExecTimeoutKillsProcessGroup(t *testing.T) {
	root := t.TempDir()
	start := time.Now()
	r, err := Exec(context.Background(), root, ShellParams{Command: "sleep 30 & sleep 30", TimeoutMs: 300})
	if err != nil {
		t.Fatal(err)
	}
	if !r.TimedOut || time.Since(start) > 5*time.Second {
		t.Fatalf("phải hết giờ nhanh: %+v sau %v", r, time.Since(start))
	}
}

func TestExecTruncatesKeepingTail(t *testing.T) {
	root := t.TempDir()
	r, err := Exec(context.Background(), root, ShellParams{Command: "seq 1 50000; echo CUOI"})
	if err != nil {
		t.Fatal(err)
	}
	if !r.Truncated || len(r.Stdout) > 64*1024 || !strings.HasSuffix(strings.TrimSpace(r.Stdout), "CUOI") {
		t.Fatalf("phải cắt và giữ phần cuối: truncated=%v len=%d", r.Truncated, len(r.Stdout))
	}
}

func TestExecCwdOutsideRoot(t *testing.T) {
	_, err := Exec(context.Background(), t.TempDir(), ShellParams{Command: "pwd", Cwd: "../"})
	var e *RPCError
	if !asRPC(err, &e) || e.Code != "PATH_OUTSIDE_ROOT" {
		t.Fatalf("phải lỗi PATH_OUTSIDE_ROOT, được %v", err)
	}
}

// Tiến trình tách session (setsid) vẫn giữ stdout sau khi nhóm bị giết: Exec không được treo mãi.
func TestExecCancelReturnsDespiteDetachedHolder(t *testing.T) {
	root := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(300 * time.Millisecond); cancel() }()
	start := time.Now()
	// set -m cho tiến trình nền nhóm riêng, giống tiến trình tách session: giết nhóm lệnh không chạm tới nó.
	r, err := Exec(ctx, root, ShellParams{Command: "set -m; (sleep 20) & sleep 30", TimeoutMs: 60000})
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 10*time.Second {
		t.Fatalf("Exec phải trả trong vài giây sau khi huỷ, mất %v (%+v)", time.Since(start), r)
	}
}

// Lệnh thoát bình thường nhưng để lại tiến trình nền giữ stdout: trả sau WaitDelay, giữ nguyên exit code và phần output đã có.
func TestExecNormalExitWithBackgroundHolderReturns(t *testing.T) {
	root := t.TempDir()
	start := time.Now()
	r, err := Exec(context.Background(), root, ShellParams{Command: "echo som; set -m; (sleep 30) & exit 4", TimeoutMs: 60000})
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 15*time.Second {
		t.Fatalf("phải trả sau WaitDelay, mất %v", time.Since(start))
	}
	if r.ExitCode != 4 || !strings.Contains(r.Stdout, "som") {
		t.Fatalf("exit code và output phải giữ: %+v", r)
	}
}
