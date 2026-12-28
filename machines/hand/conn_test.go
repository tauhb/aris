package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type frame struct {
	T         string          `json:"t"`
	MachineID string          `json:"machineId"`
	Token     string          `json:"token"`
	Caps      []string        `json:"caps"`
	ID        string          `json:"id"`
	OK        bool            `json:"ok"`
	Result    json.RawMessage `json:"result"`
	Error     *RPCError       `json:"error"`
}

// fakeHub nhận hello, gửi một lệnh shell.exec, đọc kết quả; lần kết nối đầu bị đóng để thử kết nối lại.
func TestHelloCallAndReconnect(t *testing.T) {
	var conns atomic.Int32
	results := make(chan frame, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		n := conns.Add(1)
		ctx := r.Context()
		_, data, err := c.Read(ctx)
		if err != nil {
			return
		}
		var hello frame
		_ = json.Unmarshal(data, &hello)
		if hello.T != "hello" || hello.MachineID != "m1" || hello.Token != "bi-mat" || len(hello.Caps) == 0 {
			c.Close(4401, "unauthorized")
			return
		}
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"welcome","heartbeatMs":10000}`))
		if n == 1 {
			c.Close(websocket.StatusGoingAway, "thử kết nối lại")
			return
		}
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"call","id":"c1","method":"shell.exec","params":{"command":"echo chao"},"timeoutMs":5000}`))
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"call","id":"c2","method":"fs.read","params":{"path":"../ngoai","encoding":"utf8"}}`))
		for i := 0; i < 2; i++ {
			_, data, err := c.Read(ctx)
			if err != nil {
				return
			}
			var f frame
			_ = json.Unmarshal(data, &f)
			results <- f
		}
		<-ctx.Done()
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cfg := Config{URL: "ws" + strings.TrimPrefix(srv.URL, "http"), MachineID: "m1", Token: "bi-mat", Root: t.TempDir(), Version: "test", Caps: []string{"shell", "fs"}}
	go func() { _ = Run(ctx, cfg) }()

	got := map[string]frame{}
	for i := 0; i < 2; i++ {
		select {
		case f := <-results:
			got[f.ID] = f
		case <-ctx.Done():
			t.Fatal("không nhận được kết quả")
		}
	}
	var r ShellResult
	_ = json.Unmarshal(got["c1"].Result, &r)
	if !got["c1"].OK || strings.TrimSpace(r.Stdout) != "chao" {
		t.Fatalf("c1 sai: %+v", got["c1"])
	}
	if got["c2"].OK || got["c2"].Error == nil || got["c2"].Error.Code != "PATH_OUTSIDE_ROOT" {
		t.Fatalf("c2 phải lỗi PATH_OUTSIDE_ROOT: %+v", got["c2"])
	}
	if conns.Load() < 2 {
		t.Fatal("phải kết nối lại sau khi bị đóng")
	}
}

// hubTest dựng hub giả: nhận hello, gửi welcome, rồi giao cho script điều khiển qua c.
func hubTest(t *testing.T, script func(ctx context.Context, c *websocket.Conn)) (cfg Config, cancel func()) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		ctx := r.Context()
		if _, _, err := c.Read(ctx); err != nil {
			return
		}
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"welcome","heartbeatMs":10000}`))
		script(ctx, c)
	}))
	ctx, cancelRun := context.WithTimeout(context.Background(), 30*time.Second)
	cfg = Config{URL: "ws" + strings.TrimPrefix(srv.URL, "http"), MachineID: "m1", Token: "bi-mat", Root: t.TempDir(), Version: "test", Caps: []string{"shell"}}
	done := make(chan struct{})
	go func() { _ = Run(ctx, cfg); close(done) }()
	return cfg, func() { cancelRun(); <-done; srv.Close() }
}

func readPid(t *testing.T, path string) int {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(path); err == nil {
			if n, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil && n > 0 {
				return n
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("lệnh chưa ghi pid")
	return 0
}

func waitDead(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if syscall.Kill(pid, 0) != nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("tiến trình %d vẫn sống", pid)
}

// Frame cancel giết nhóm tiến trình của lệnh đang chạy (cả tiến trình con) và call trả về ngay, không đợi hết giờ.
func TestCancelFrameKillsRunningShell(t *testing.T) {
	dir := t.TempDir()
	shellPid, childPid := filepath.Join(dir, "shell"), filepath.Join(dir, "child")
	results := make(chan frame, 2)
	_, stop := hubTest(t, func(ctx context.Context, c *websocket.Conn) {
		cmd := "echo $$ > " + shellPid + "; sleep 61 & echo $! > " + childPid + "; wait"
		call, _ := json.Marshal(map[string]any{"t": "call", "id": "c1", "method": "shell.exec", "params": map[string]any{"command": cmd}, "timeoutMs": 60000})
		_ = c.Write(ctx, websocket.MessageText, call)
		for i := 0; i < 250; i++ { // đợi lệnh sinh tiến trình con rồi mới huỷ
			if b, err := os.ReadFile(childPid); err == nil && len(strings.TrimSpace(string(b))) > 0 {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"cancel","id":"c1"}`))
		_, data, err := c.Read(ctx)
		if err != nil {
			return
		}
		var f frame
		_ = json.Unmarshal(data, &f)
		results <- f
		<-ctx.Done()
	})
	defer stop()
	pid, child := readPid(t, shellPid), readPid(t, childPid)
	start := time.Now()
	select {
	case f := <-results:
		if f.ID != "c1" || f.T != "result" {
			t.Fatalf("frame lạ: %+v", f)
		}
		if time.Since(start) > 5*time.Second {
			t.Fatalf("call phải trả ngay sau cancel, mất %v", time.Since(start))
		}
	case <-time.After(10 * time.Second):
		t.Fatal("call không trả về sau cancel")
	}
	waitDead(t, pid)
	waitDead(t, child)
}

// cancel đến trước khi lời gọi kịp chạy (cùng một lượt đọc) vẫn huỷ được, id lạ thì bỏ qua.
func TestCancelUnknownIDIgnoredAndEarlyCancelWins(t *testing.T) {
	results := make(chan frame, 4)
	_, stop := hubTest(t, func(ctx context.Context, c *websocket.Conn) {
		// id lạ: không ảnh hưởng gì, lời gọi kế tiếp vẫn chạy bình thường.
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"cancel","id":"khong-co"}`))
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"call","id":"ok","method":"shell.exec","params":{"command":"echo xong"},"timeoutMs":5000}`))
		// call rồi cancel liền tay: không được lọt qua khe.
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"call","id":"sat","method":"shell.exec","params":{"command":"sleep 60"},"timeoutMs":60000}`))
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"t":"cancel","id":"sat"}`))
		for i := 0; i < 2; i++ {
			_, data, err := c.Read(ctx)
			if err != nil {
				return
			}
			var f frame
			_ = json.Unmarshal(data, &f)
			results <- f
		}
		<-ctx.Done()
	})
	defer stop()
	got := map[string]frame{}
	deadline := time.After(10 * time.Second)
	for len(got) < 2 {
		select {
		case f := <-results:
			got[f.ID] = f
		case <-deadline:
			t.Fatalf("thiếu kết quả, có %v", got)
		}
	}
	var r ShellResult
	_ = json.Unmarshal(got["ok"].Result, &r)
	if !got["ok"].OK || strings.TrimSpace(r.Stdout) != "xong" {
		t.Fatalf("lời gọi sau cancel id lạ phải chạy bình thường: %+v", got["ok"])
	}
	if got["sat"].T != "result" {
		t.Fatalf("sat phải có kết quả: %+v", got["sat"])
	}
}
