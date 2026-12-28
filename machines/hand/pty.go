package main

import (
	"context"
	"os"
	"os/exec"
	"syscall"

	"github.com/creack/pty"
)

// ptyConn là file PTY kèm tiến trình bash, đóng thì giết cả nhóm tiến trình.
type ptyConn struct {
	*os.File
	cmd *exec.Cmd
}

func (p *ptyConn) Close() error {
	_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
	go func() { _ = p.cmd.Wait() }()
	return p.File.Close()
}

// OpenPTY mở bash -l trong root và gắn vào bảng luồng.
func OpenPTY(ctx context.Context, s *Streams, root string, cols, rows int) (uint32, error) {
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 32
	}
	cmd := exec.Command("bash", "-l")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	f, err := pty.StartWithAttrs(cmd, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)}, &syscall.SysProcAttr{Setsid: true, Setctty: true})
	if err != nil {
		return 0, rpcErr("INTERNAL", "mở terminal: "+err.Error())
	}
	return s.Open(ctx, "pty", &ptyConn{File: f, cmd: cmd}), nil
}

func resizePTY(s *Streams, id uint32, cols, rows int) error {
	c, err := s.get(id)
	if err != nil {
		return err
	}
	p, ok := c.(*ptyConn)
	if !ok {
		return rpcErr("BAD_PARAMS", "luồng không phải terminal")
	}
	return pty.Setsize(p.File, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
}
