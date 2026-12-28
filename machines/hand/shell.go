package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

const outCap = 64 * 1024

type ShellParams struct {
	Command   string            `json:"command"`
	Cwd       string            `json:"cwd"`
	TimeoutMs int               `json:"timeoutMs"`
	Env       map[string]string `json:"env"`
}

type ShellResult struct {
	ExitCode   int    `json:"exitCode"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	Truncated  bool   `json:"truncated"`
	DurationMs int64  `json:"durationMs"`
	TimedOut   bool   `json:"timedOut"`
}

// tailBuf giữ outCap byte cuối cùng: phần cuối của output thường là phần có ích (lỗi, kết quả).
type tailBuf struct {
	b       []byte
	dropped bool
}

func (t *tailBuf) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if len(t.b) > outCap {
		t.b = t.b[len(t.b)-outCap:]
		t.dropped = true
	}
	return len(p), nil
}

func (t *tailBuf) String() string { return strings.ToValidUTF8(string(t.b), "") }

func Exec(ctx context.Context, root string, p ShellParams) (ShellResult, error) {
	if strings.TrimSpace(p.Command) == "" {
		return ShellResult{}, rpcErr("BAD_PARAMS", "command trống")
	}
	cwd, err := Resolve(root, p.Cwd)
	if err != nil {
		return ShellResult{}, toRPC(err)
	}
	timeout := time.Duration(p.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = 5 * time.Minute
	}
	if timeout > time.Hour {
		timeout = time.Hour
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.Command("bash", "-lc", p.Command)
	cmd.Dir = cwd
	cmd.Env = append(os.Environ(), "HOME="+root)
	for k, v := range p.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	// Nhóm tiến trình riêng để hết giờ thì giết được cả các tiến trình con.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	// Tiến trình tách session (setsid, daemon) có thể còn giữ stdout sau khi nhóm đã bị giết; không có
	// WaitDelay thì Wait treo mãi. Hết hạn thì Go tự đóng pipe, giữ nguyên ExitCode và phần output đã đọc.
	// Hệ quả: lệnh thoát bình thường mà để lại tiến trình nền giữ stdout giờ trả sau tối đa 5 giây (trước đây treo tới hết giờ).
	cmd.WaitDelay = 5 * time.Second
	var out, errb tailBuf
	cmd.Stdout, cmd.Stderr = &out, &errb
	start := time.Now()
	if err := cmd.Start(); err != nil {
		return ShellResult{}, rpcErr("INTERNAL", err.Error())
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	timedOut := false
	select {
	case <-done:
	case <-ctx.Done():
		timedOut = errors.Is(ctx.Err(), context.DeadlineExceeded)
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		<-done
	}
	code := -1
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	}
	return ShellResult{
		ExitCode: code, Stdout: out.String(), Stderr: errb.String(),
		Truncated: out.dropped || errb.dropped, DurationMs: time.Since(start).Milliseconds(), TimedOut: timedOut,
	}, nil
}
