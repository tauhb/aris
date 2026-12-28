package main

import (
	"context"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestOpenTwoScreens(t *testing.T) {
	if _, err := exec.LookPath("Xvnc"); err != nil {
		t.Skip("không có Xvnc")
	}
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	a, err := s.Open(ctx, "bot-a")
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Open(ctx, "bot-b")
	if err != nil {
		t.Fatal(err)
	}
	if a.Display == b.Display || a.CDPPort == b.CDPPort {
		t.Fatal("hai bot phải có display và cổng CDP riêng")
	}
	again, _ := s.Open(ctx, "bot-a")
	if again != a {
		t.Fatal("mở lại phải trả màn cũ")
	}
	if _, err := s.Open(ctx, "../x"); err == nil {
		t.Fatal("botId có dấu / phải bị từ chối")
	}
}

// fakeScreen gắn một màn giả (tiến trình sleep) để thử danh sách màn mà không cần Xvnc.
func fakeScreen(t *testing.T, s *Screens, botID string, display int) {
	c := exec.Command("sleep", "30")
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	sc := &Screen{BotID: botID, Display: display, procs: []*exec.Cmd{c}}
	sc.touch()
	s.mu.Lock()
	s.by[botID] = sc
	s.mu.Unlock()
}

func TestScreenList(t *testing.T) {
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	fakeScreen(t, s, "bot-a", 1)
	time.Sleep(50 * time.Millisecond)
	l := s.List()
	if len(l) != 1 || l[0].BotID != "bot-a" || l[0].Display != 1 || l[0].LastActiveMs < 50 {
		t.Fatalf("danh sách sai: %+v", l)
	}
	s.Touch("bot-a")
	if l := s.List(); l[0].LastActiveMs >= 50 {
		t.Fatalf("touch phải làm mới: %+v", l)
	}
	s.Close("bot-a")
	s.Close("bot-a")
	if l := s.List(); len(l) != 0 {
		t.Fatalf("đóng rồi danh sách phải rỗng: %+v", l)
	}
}

func TestChromiumProxyFlag(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://egress:3128")
	args := strings.Join(chromiumArgs(9223, "/p", true), " ")
	if !strings.Contains(args, "--proxy-server=http://egress:3128") {
		t.Fatalf("thiếu --proxy-server: %s", args)
	}
	t.Setenv("HTTPS_PROXY", "")
	if strings.Contains(strings.Join(chromiumArgs(9223, "/p", true), " "), "--proxy-server") {
		t.Fatal("không có proxy thì không được thêm cờ")
	}
}

func TestChromiumSandboxFlag(t *testing.T) {
	if strings.Contains(strings.Join(chromiumArgs(9223, "/p", true), " "), "--no-sandbox") {
		t.Fatal("có sandbox thì không được --no-sandbox")
	}
	if !strings.Contains(strings.Join(chromiumArgs(9223, "/p", false), " "), "--no-sandbox") {
		t.Fatal("dự phòng phải có --no-sandbox")
	}
	if !needsNoSandbox("FATAL:zygote_host_impl_linux.cc No usable sandbox!") || !needsNoSandbox("Failed to move to new namespace: PID namespaces supported") || needsNoSandbox("Lỗi khác") {
		t.Fatal("nhận dạng stderr sai")
	}
}
