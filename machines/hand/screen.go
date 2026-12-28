package main

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// Screen là màn của một bot: Xvnc, fluxbox và Chromium với profile riêng.
type Screen struct {
	BotID     string
	Display   int
	CDPPort   int
	Headless  bool // Chrome headless trên máy ngoài, không có Xvnc
	procs     []*exec.Cmd
	chrome    *exec.Cmd // Chromium: có goroutine Wait riêng, báo thoát qua chromeEnd
	chromeEnd chan struct{}
	mu        sync.Mutex // một thao tác trên màn tại một thời điểm
	lastGrid  []byte
	lastUse   atomic.Int64 // UnixNano của thao tác cuối (lệnh hoặc VNC)
	refs      *refTable    // bảng ref của lần browser_snapshot gần nhất; đọc/ghi khi giữ mu
}

func (sc *Screen) touch() { sc.lastUse.Store(time.Now().UnixNano()) }

// ScreenInfo là một dòng của screen.list.
type ScreenInfo struct {
	BotID        string `json:"botId"`
	Display      int    `json:"display"`
	LastActiveMs int64  `json:"lastActiveMs"`
}

func (sc *Screen) alive() bool {
	for _, c := range sc.procs {
		if c.ProcessState != nil || syscall.Kill(c.Process.Pid, 0) != nil {
			return false
		}
	}
	if sc.chromeEnd != nil {
		select {
		case <-sc.chromeEnd:
			return false
		default:
		}
	}
	return len(sc.procs) > 0 || (sc.Headless && sc.chrome != nil)
}

func (sc *Screen) kill() {
	for _, c := range sc.procs {
		_ = syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
		go func() { _ = c.Wait() }()
	}
	sc.procs = nil
	if sc.chrome != nil {
		_ = syscall.Kill(-sc.chrome.Process.Pid, syscall.SIGKILL)
		sc.chrome = nil
	}
}

func (sc *Screen) env() []string { return append(os.Environ(), fmt.Sprintf("DISPLAY=:%d", sc.Display)) }

type Screens struct {
	root     string
	headless bool // không có Xvnc: mở Chrome headless thay cho màn hình
	mu       sync.Mutex
	by       map[string]*Screen
	teachMu  sync.Mutex
	teach    map[string]*teachRec // phiên dạy việc theo bot
}

func NewScreens(root string) *Screens {
	_, err := exec.LookPath("Xvnc")
	return &Screens{root: root, headless: err != nil, by: map[string]*Screen{}}
}

var (
	screensOnce sync.Once
	screens     *Screens
)

// screensFor trả bộ quản lý màn dùng chung của tiến trình.
func screensFor(root string) *Screens {
	screensOnce.Do(func() { screens = NewScreens(root) })
	return screens
}

func (s *Screens) free() int {
	used := map[int]bool{}
	for _, sc := range s.by {
		used[sc.Display] = true
	}
	for n := 1; ; n++ {
		if !used[n] {
			return n
		}
	}
}

// Get trả màn đang mở của bot, không mở mới.
func (s *Screens) Get(botID string) (*Screen, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sc, ok := s.by[botID]; ok && sc.alive() {
		return sc, nil
	}
	return nil, rpcErr("NOT_FOUND", "màn hình chưa mở")
}

// Open mở màn cho bot, hoặc trả màn cũ nếu còn sống. Profile nằm trong home nên còn sau khi máy ngủ.
func (s *Screens) Open(ctx context.Context, botID string) (*Screen, error) {
	if botID == "" || filepath.Base(botID) != botID {
		return nil, rpcErr("BAD_PARAMS", "botId không hợp lệ")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if sc, ok := s.by[botID]; ok {
		if sc.alive() {
			return sc, nil
		}
		sc.kill()
		delete(s.by, botID)
	}
	if s.headless {
		sc, err := s.openHeadless(ctx, botID)
		if err != nil {
			return nil, err
		}
		s.by[botID] = sc
		return sc, nil
	}
	n := s.free()
	sc := &Screen{BotID: botID, Display: n, CDPPort: 9222 + n}
	disp := fmt.Sprintf(":%d", n)
	start := func(name string, args ...string) error {
		c := exec.Command(name, args...)
		c.Env = sc.env()
		c.Dir = s.root
		c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		if err := c.Start(); err != nil {
			return rpcErr("INTERNAL", name+": "+err.Error())
		}
		sc.procs = append(sc.procs, c)
		return nil
	}
	_ = os.Remove(fmt.Sprintf("/tmp/.X11-unix/X%d", n))
	_ = os.Remove(fmt.Sprintf("/tmp/.X%d-lock", n))
	if err := start("Xvnc", disp, "-geometry", "1024x640", "-depth", "24", "-SecurityTypes", "None",
		"-localhost", "-rfbport", strconv.Itoa(5900+n), "-AlwaysShared"); err != nil {
		return nil, err
	}
	if err := waitFile(ctx, fmt.Sprintf("/tmp/.X11-unix/X%d", n), 5*time.Second); err != nil {
		sc.kill()
		return nil, err
	}
	_ = start("fluxbox", "-rc", "/etc/aris/fluxbox/init")
	profile := filepath.Join(s.root, ".screens", botID, "chrome")
	_ = os.MkdirAll(profile, 0o700)
	_ = os.Remove(filepath.Join(profile, "SingletonLock")) // khoá cũ còn lại sau lần máy bị giết
	markCleanExit(profile)
	if err := s.startChromium(sc, "chromium", profile, SandboxUsable(), nil); err != nil {
		sc.kill()
		return nil, err
	}
	if err := waitHTTP(ctx, fmt.Sprintf("http://127.0.0.1:%d/json/version", sc.CDPPort), 15*time.Second); err != nil {
		sc.kill()
		return nil, err
	}
	sc.touch()
	s.by[botID] = sc
	return sc, nil
}

// Touch ghi nhận thao tác trên màn của bot (nếu màn đang mở).
func (s *Screens) Touch(botID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sc, ok := s.by[botID]; ok {
		sc.touch()
	}
}

// List trả các màn còn sống cùng thời gian rảnh.
func (s *Screens) List() []ScreenInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UnixNano()
	out := []ScreenInfo{}
	for _, sc := range s.by {
		if sc.alive() {
			out = append(out, ScreenInfo{BotID: sc.BotID, Display: sc.Display, LastActiveMs: (now - sc.lastUse.Load()) / int64(time.Millisecond)})
		}
	}
	return out
}

func (s *Screens) Close(botID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sc, ok := s.by[botID]; ok {
		sc.kill()
		delete(s.by, botID)
	}
	s.endTeach(botID)
}

func (s *Screens) CloseAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, sc := range s.by {
		sc.kill()
		delete(s.by, id)
		s.endTeach(id)
	}
}

func waitFile(ctx context.Context, path string, max time.Duration) error {
	end := time.Now().Add(max)
	for time.Now().Before(end) {
		if _, err := os.Stat(path); err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
	return rpcErr("TIMEOUT", "màn hình không lên: "+path)
}

func waitHTTP(ctx context.Context, url string, max time.Duration) error {
	end := time.Now().Add(max)
	for time.Now().Before(end) {
		if r, err := http.Get(url); err == nil {
			r.Body.Close()
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
	return rpcErr("TIMEOUT", "Chromium không mở cổng CDP")
}

// markCleanExit sửa Preferences để Chromium không hiện "didn't shut down correctly" sau khi máy ngủ hoặc bị giết.
func markCleanExit(profile string) {
	p := filepath.Join(profile, "Default", "Preferences")
	b, err := os.ReadFile(p)
	if err != nil {
		return
	}
	b = bytes.ReplaceAll(b, []byte(`"exit_type":"Crashed"`), []byte(`"exit_type":"Normal"`))
	b = bytes.ReplaceAll(b, []byte(`"exited_cleanly":false`), []byte(`"exited_cleanly":true`))
	_ = os.WriteFile(p, b, 0o600)
}

// startChromium chạy Chromium có sandbox; nếu nó thoát sớm vì không dùng được sandbox
// thì chạy lại với --no-sandbox và tắt sandbox cho cả máy.
func (s *Screens) startChromium(sc *Screen, bin, profile string, sandbox bool, extra []string) error {
	for {
		c := exec.Command(bin, append(extra, chromiumArgs(sc.CDPPort, profile, sandbox)...)...)
		c.Env = sc.env()
		c.Dir = s.root
		c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		var errBuf syncBuffer
		c.Stderr = &errBuf
		if err := c.Start(); err != nil {
			return rpcErr("INTERNAL", "chromium: "+err.Error())
		}
		end := make(chan struct{})
		go func() { _ = c.Wait(); close(end) }()
		sc.chrome, sc.chromeEnd = c, end
		if !sandbox {
			return nil
		}
		select {
		case <-end:
			if needsNoSandbox(errBuf.String()) {
				slog.Warn("chromium không dùng được sandbox, chạy lại với --no-sandbox", "stderr", tail(errBuf.String(), 300))
				disableSandbox()
				sandbox = false
				continue
			}
			return rpcErr("INTERNAL", "chromium thoát: "+tail(errBuf.String(), 300))
		case <-time.After(3 * time.Second):
			return nil
		}
	}
}

func needsNoSandbox(stderr string) bool {
	return strings.Contains(stderr, "No usable sandbox") || strings.Contains(stderr, "Failed to move to new namespace")
}

func tail(s string, n int) string {
	if len(s) > n {
		return s[len(s)-n:]
	}
	return s
}

// syncBuffer giữ tối đa 64 KB stderr đầu, an toàn khi ghi và đọc đồng thời.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (w *syncBuffer) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.b.Len() < 64<<10 {
		w.b.Write(p)
	}
	return len(p), nil
}

func (w *syncBuffer) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.String()
}

// chromiumArgs: Chromium bỏ qua HTTPS_PROXY nên truyền --proxy-server.
func chromiumArgs(cdpPort int, profile string, sandbox bool) []string {
	args := []string{"--test-type", "--no-first-run", "--disable-gpu",
		"--renderer-process-limit=2", "--disable-features=Translate,MediaRouter", "--start-maximized",
		"--window-size=1024,640", "--window-position=0,0",
		"--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + strconv.Itoa(cdpPort),
		"--user-data-dir=" + profile}
	if !sandbox {
		args = append([]string{"--no-sandbox"}, args...)
	}
	if p := os.Getenv("HTTPS_PROXY"); p != "" {
		args = append(args, "--proxy-server="+p)
	}
	return append(args, "about:blank")
}
