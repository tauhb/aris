package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestHeadlessBrowser(t *testing.T) {
	if findChrome() == "" {
		t.Skip("không có Chrome/Chromium")
	}
	if _, err := exec.LookPath("Xvnc"); err == nil {
		t.Skip("máy có Xvnc: dùng đường màn hình thật")
	}
	root := t.TempDir()
	s := NewScreens(root)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	sc, err := s.Open(ctx, "b")
	if err != nil {
		t.Fatal(err)
	}
	profile := filepath.Join(root, ".aris-browser", "b")
	if !sc.Headless || sc.Display != 0 {
		t.Fatalf("phải mở headless: %+v", sc)
	}
	if _, err := os.Stat(profile); err != nil {
		t.Fatal("profile phải nằm trong <root>/.aris-browser/<botId>", err)
	}
	defer func() {
		s.CloseAll()
		time.Sleep(500 * time.Millisecond)
		if out, _ := exec.Command("pgrep", "-f", profile).Output(); len(strings.TrimSpace(string(out))) > 0 {
			_ = exec.Command("pkill", "-9", "-f", profile).Run()
			t.Fatal("Chrome headless còn chạy sau CloseAll:", string(out))
		}
	}()

	page := `data:text/html,<button id=b style="position:fixed;left:0;top:0;width:200px;height:100px" onclick="document.title='ok'+(document.title.length)">x</button>`
	if _, err := Navigate(ctx, s, NavParams{BotID: "b", URL: page}); err != nil {
		t.Fatal(err)
	}
	snap, err := Snapshot(ctx, s, BotParams{BotID: "b"})
	if err != nil || len(snap.Elements) != 1 {
		t.Fatalf("%v %+v", err, snap)
	}
	r, err := Act(ctx, s, ActParams{BotID: "b", Ref: snap.Elements[0].Ref, Action: "click"})
	if err != nil || r.Title != "ok0" {
		t.Fatalf("browser.act click: %v %+v", err, r)
	}
	// input.act bằng CDP thay cho xdotool.
	x, y := 50, 50
	if _, err := Input(ctx, s, InputParams{BotID: "b", Actions: []InputAction{{Type: "click", X: &x, Y: &y}}}); err != nil {
		t.Fatal(err)
	}
	if info, _ := Snapshot(ctx, s, BotParams{BotID: "b"}); info.Title != "ok3" {
		t.Fatal("input.act click phải bấm nút:", info.Title)
	}
	cap, err := Capture(ctx, s, CaptureParams{BotID: "b", Force: true})
	if err != nil {
		t.Fatal(err)
	}
	j, _ := base64.StdEncoding.DecodeString(cap.JPEG)
	if len(j) < 100 || j[0] != 0xFF || j[1] != 0xD8 || cap.Width == 0 {
		t.Fatalf("screen.capture phải trả JPEG: %d byte, %dx%d", len(j), cap.Width, cap.Height)
	}
	if again, _ := Capture(ctx, s, CaptureParams{BotID: "b"}); !again.Same {
		t.Fatal("khung không đổi phải trả same")
	}
	if _, err := Launch(ctx, s, root, LaunchParams{BotID: "b", App: "xterm"}); toRPC(err).Code != "BAD_PARAMS" {
		t.Fatal("headless không mở được app", err)
	}
}

func TestHeadlessNoVNC(t *testing.T) {
	if _, err := exec.LookPath("Xvnc"); err == nil {
		t.Skip("máy có Xvnc")
	}
	root := t.TempDir()
	st := NewStreams(func(uint32, []byte) error { return nil }, func(uint32) {})
	_, err := dispatchStream(context.Background(), root, nil, st, "stream.open", json.RawMessage(`{"kind":"vnc","botId":"b"}`))
	if e := toRPC(err); e.Code != "BAD_PARAMS" || !strings.Contains(e.Message, "không có màn hình") {
		t.Fatal(err)
	}
}
