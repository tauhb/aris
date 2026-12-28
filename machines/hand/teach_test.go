package main

import (
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestTeachRejectedOnExternalMachine(t *testing.T) {
	for _, m := range []string{"teach.start", "teach.drain", "teach.stop"} {
		_, err := dispatch(context.Background(), t.TempDir(), &Policy{Unrestricted: true, AllowBrowser: true}, m, json.RawMessage(`{"botId":"b"}`))
		if e := toRPC(err); e.Code != "BAD_PARAMS" {
			t.Fatalf("%s trên máy ngoài phải BAD_PARAMS: %v", m, err)
		}
	}
}

func TestTeachQueue(t *testing.T) {
	r := &teachRec{}
	r.onBinding(`{"t":1,"kind":"input","url":"u","target":{"selector":"#a"},"value":"a"}`)
	r.onBinding(`{"t":2,"kind":"input","url":"u","target":{"selector":"#a"},"value":"ab"}`)
	r.onBinding(`{"t":3,"kind":"input","url":"u","target":{"selector":"#p"},"value":"lộ","secret":true}`)
	r.onBinding(`{"t":4,"kind":"key","url":"u","key":"a"}`)
	r.onBinding(`{"t":5,"kind":"eval","url":"u"}`)
	r.onBinding(`không phải json`)
	steps, _ := r.take()
	if len(steps) != 2 || *steps[0].Value != "ab" || steps[1].Value != nil || !steps[1].Secret {
		t.Fatalf("gom ô giống nhau, che bí mật, bỏ bước lạ: %+v", steps)
	}
	// Form có ô bí mật gửi kiểu GET: bỏ query của lần chuyển trang ngay sau.
	r.onBinding(`{"t":6,"kind":"submit","url":"u","secret":true}`)
	r.onNavigated(json.RawMessage(`{"frame":{"id":"f","url":"https://x.vn/dang-nhap?pw=lo-roi"}}`))
	r.onNavigated(json.RawMessage(`{"frame":{"id":"f","url":"https://x.vn/tim?q=ao"}}`))
	r.onNavigated(json.RawMessage(`{"frame":{"id":"g","parentId":"f","url":"https://iframe"}}`))
	steps, _ = r.take()
	if len(steps) != 3 || steps[1].URL != "https://x.vn/dang-nhap" || !steps[1].Secret || steps[2].URL != "https://x.vn/tim?q=ao" {
		t.Fatalf("chuyển trang: %+v", steps)
	}
	for i := 0; i < maxTeachSteps+5; i++ {
		r.onBinding(`{"t":1,"kind":"click","url":"u"}`)
	}
	steps, dropped := r.take()
	if len(steps) != maxTeachSteps-5 || dropped != 10 {
		t.Fatalf("tối đa %d bước mỗi phiên: %d bước, bỏ %d", maxTeachSteps, len(steps), dropped)
	}
}

// teachScreens mở màn thật: Xvnc + Chromium trong image Docker, hoặc Chrome headless trên máy có Chrome.
func teachScreens(t *testing.T) *Screens {
	_, xerr := exec.LookPath("Xvnc")
	if xerr != nil && findChrome() == "" {
		t.Skip("không có Xvnc lẫn Chrome")
	}
	if _, err := exec.LookPath("chromium"); xerr == nil && err != nil {
		t.Skip("có Xvnc nhưng không có chromium")
	}
	root := t.TempDir()
	s := NewScreens(root)
	t.Cleanup(func() {
		s.CloseAll()
		time.Sleep(300 * time.Millisecond)
		_ = exec.Command("pkill", "-9", "-f", filepath.Join(root, ".aris-browser")).Run()
	})
	return s
}

func pageEval(t *testing.T, ctx context.Context, s *Screens, expr string, out any) {
	t.Helper()
	if _, err := withPage(ctx, s, "b", func(_ *Screen, c *CDP) (any, error) { return nil, eval(ctx, c, expr, out) }); err != nil {
		t.Fatal(err)
	}
}

func TestTeachRecordsElements(t *testing.T) {
	s := teachScreens(t)
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	const pw, otp, card = "Bi-mat-123", "482913", "4111111111111111"
	var mu sync.Mutex
	var payloads []string
	teachTap = func(p string) { mu.Lock(); payloads = append(payloads, p); mu.Unlock() }
	defer func() { teachTap = nil }()

	page := "data:text/html;charset=utf-8,<form onsubmit='return false'>" +
		"<label>Email <input id=email name=email></label>" +
		"<label>Mật khẩu <input type=password name=pw></label>" +
		"<label>MÃ XÁC NHẬN <input name=code></label>" +
		"<input aria-label='Số thẻ' autocomplete='cc-number'>" +
		"<label>Tháng <select name=thang><option value=9>Chín</option><option value=10>Mười</option><option value=11>Mười một</option></select></label>" +
		"<button type=button onclick=\"document.title='đã tra'\">Tra cứu</button></form>"
	if _, err := Navigate(ctx, s, NavParams{BotID: "b", URL: page}); err != nil {
		t.Fatal(err)
	}
	if _, err := TeachStart(ctx, s, BotParams{BotID: "b"}); err != nil {
		t.Fatal(err)
	}
	// Bấm vào chỗ trống của trang cho cửa sổ nhận phím (trên Xvnc), rồi đặt con trỏ vào ô email.
	x, y := 512, 400
	if _, err := Input(ctx, s, InputParams{BotID: "b", Actions: []InputAction{{Type: "click", X: &x, Y: &y}}}); err != nil {
		t.Fatal(err)
	}
	pageEval(t, ctx, s, "document.getElementById('email').focus()", nil)
	acts := []InputAction{
		{Type: "type", Text: "minh@x.vn"}, {Type: "key", Key: "Tab"},
		{Type: "type", Text: pw}, {Type: "key", Key: "Tab"},
		{Type: "type", Text: otp}, {Type: "key", Key: "Tab"},
		{Type: "type", Text: card}, {Type: "key", Key: "Tab"},
		{Type: "key", Key: "m"}, {Type: "key", Key: "Tab"},
		{Type: "key", Key: "space"},
	}
	if _, err := Input(ctx, s, InputParams{BotID: "b", Actions: acts}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	d, err := TeachDrain(ctx, s, BotParams{BotID: "b"})
	if err != nil {
		t.Fatal(err)
	}
	var main []Step
	for _, st := range d.Steps {
		if st.Kind != "key" {
			main = append(main, st)
		} else if st.Key != "Tab" {
			t.Fatalf("chỉ ghi phím Tab đã bấm: %+v", st)
		}
	}
	dump, _ := json.Marshal(d.Steps)
	if len(main) != 6 {
		t.Fatalf("cần 6 bước (4 ô, chọn, bấm): %s", dump)
	}
	if main[0].Kind != "input" || main[0].Value == nil || *main[0].Value != "minh@x.vn" || main[0].Target.Name != "Email" {
		t.Fatalf("bước email: %s", dump)
	}
	for i, name := range []string{"Mật khẩu", "MÃ XÁC NHẬN", "Số thẻ"} {
		st := main[1+i]
		if st.Kind != "input" || !st.Secret || st.Value != nil || st.Target.Name != name {
			t.Fatalf("ô bí mật %q phải che giá trị: %s", name, dump)
		}
	}
	if main[4].Kind != "select" || main[4].Value == nil || *main[4].Value != "10" {
		t.Fatalf("bước chọn tháng: %s", dump)
	}
	if main[5].Kind != "click" || main[5].Target.Role != "button" || main[5].Target.Name != "Tra cứu" {
		t.Fatalf("bước bấm nút: %s", dump)
	}
	mu.Lock()
	for _, p := range payloads {
		for _, secret := range []string{pw, otp, card, "Bi-mat", "4111"} {
			if strings.Contains(p, secret) {
				t.Fatalf("giá trị bí mật rời trang: %s", p)
			}
		}
	}
	mu.Unlock()

	// Chuyển trang khi đang dạy: script được cài lại, trang mới vẫn ghi được.
	page2 := "data:text/html;charset=utf-8,<button onclick=\"document.title='tiếp'\">Tiếp tục</button>"
	if _, err := Navigate(ctx, s, NavParams{BotID: "b", URL: page2}); err != nil {
		t.Fatal(err)
	}
	snap, err := Snapshot(ctx, s, BotParams{BotID: "b"})
	if err != nil || len(snap.Elements) != 1 {
		t.Fatalf("%v %+v", err, snap)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: snap.Elements[0].Ref, Action: "click"}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond)
	end, err := TeachStop(ctx, s, BotParams{BotID: "b"})
	if err != nil {
		t.Fatal(err)
	}
	dump, _ = json.Marshal(end.Steps)
	if len(end.Steps) != 2 || end.Steps[0].Kind != "navigate" || !strings.HasPrefix(end.Steps[0].URL, "data:text/html") ||
		end.Steps[1].Kind != "click" || end.Steps[1].Target.Name != "Tiếp tục" {
		t.Fatalf("trang mới phải ghi chuyển trang và bấm: %s", dump)
	}

	// Sau teach.stop: không còn script trên trang, trang mới không được cài, không còn phiên để lấy bước.
	var on bool
	pageEval(t, ctx, s, "'__arisTeachOn' in window", &on)
	if on {
		t.Fatal("teach.stop phải gỡ script khỏi trang đang mở")
	}
	if _, err := Navigate(ctx, s, NavParams{BotID: "b", URL: page2}); err != nil {
		t.Fatal(err)
	}
	pageEval(t, ctx, s, "'__arisTeachOn' in window", &on)
	if on {
		t.Fatal("teach.stop phải gỡ script khỏi trang mới")
	}
	mu.Lock()
	n := len(payloads)
	mu.Unlock()
	if snap, err := Snapshot(ctx, s, BotParams{BotID: "b"}); err != nil || len(snap.Elements) != 1 {
		t.Fatal(err)
	} else if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: snap.Elements[0].Ref, Action: "click"}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond)
	mu.Lock()
	if len(payloads) != n {
		t.Fatalf("sau teach.stop không được ghi gì: %v", payloads[n:])
	}
	mu.Unlock()
	if _, err := TeachDrain(ctx, s, BotParams{BotID: "b"}); toRPC(err).Code != "NOT_FOUND" {
		t.Fatal("teach.drain sau stop phải NOT_FOUND:", err)
	}
}
