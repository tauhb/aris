package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"strings"
	"sync"
	"time"
)

//go:embed teach.js
var teachJS string

const (
	teachBinding  = "__arisTeach"
	maxTeachSteps = 200 // mỗi phiên dạy
)

// TeachTarget mô tả phần tử theo vai trò và tên truy cập như browser.snapshot.
type TeachTarget struct {
	Role        string `json:"role"`
	Name        string `json:"name"`
	Label       string `json:"label,omitempty"`
	Placeholder string `json:"placeholder,omitempty"`
	Text        string `json:"text,omitempty"`
	Tag         string `json:"tag"`
	Selector    string `json:"selector"`
	Index       int    `json:"index"` // thứ tự trong các phần tử cùng vai trò và tên
}

// Step là một thao tác của người dạy.
type Step struct {
	T      int64        `json:"t"`
	Kind   string       `json:"kind"` // click | input | select | submit | key | navigate
	URL    string       `json:"url"`
	Title  string       `json:"title,omitempty"`
	Target *TeachTarget `json:"target"`
	Value  *string      `json:"value,omitempty"` // nil khi bí mật
	Secret bool         `json:"secret"`
	Key    string       `json:"key,omitempty"` // chỉ Enter, Tab, Escape
	X      int          `json:"x,omitempty"`   // bấm theo toạ độ khi không nhận ra phần tử (canvas…)
	Y      int          `json:"y,omitempty"`
}

type TeachResult struct {
	Steps   []Step `json:"steps"`
	Dropped int    `json:"dropped"`
}

// teachTap cho test xem mọi payload thô rời trang.
var teachTap func(payload string)

// teachRec là phiên dạy của một bot: kết nối CDP giữ suốt phiên và hàng đợi bước.
type teachRec struct {
	cmu      sync.Mutex // giữ c và scriptID
	mu       sync.Mutex // giữ hàng đợi
	c        *CDP
	scriptID string
	steps    []Step
	total    int
	dropped  int
	maskNav  bool // form có ô bí mật vừa gửi: bỏ query của lần chuyển trang kế tiếp
}

func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "") // không để lại nửa ký tự UTF-8
}

func (r *teachRec) push(st Step) {
	r.mu.Lock()
	defer r.mu.Unlock()
	// Gõ lại hay chọn lại cùng một ô liền nhau: chỉ giữ giá trị cuối.
	if n := len(r.steps); n > 0 && (st.Kind == "input" || st.Kind == "select") {
		prev := r.steps[n-1]
		if prev.Kind == st.Kind && prev.URL == st.URL && prev.Target != nil && st.Target != nil && prev.Target.Selector == st.Target.Selector {
			r.steps[n-1] = st
			return
		}
	}
	if r.total >= maxTeachSteps {
		r.dropped++
		return
	}
	r.total++
	r.steps = append(r.steps, st)
}

// onBinding nhận một bước từ teach.js; không tin trang: kiểm loại, cắt độ dài, ép che bí mật.
func (r *teachRec) onBinding(payload string) {
	if teachTap != nil {
		teachTap(payload)
	}
	var st Step
	if json.Unmarshal([]byte(payload), &st) != nil {
		return
	}
	switch st.Kind {
	case "click", "input", "select", "submit":
		st.Key = ""
	case "key":
		if st.Key != "Enter" && st.Key != "Tab" && st.Key != "Escape" {
			return
		}
	default:
		return
	}
	if st.Secret {
		st.Value = nil
	} else if st.Value != nil {
		v := trunc(*st.Value, 4000)
		st.Value = &v
	}
	if st.T <= 0 {
		st.T = time.Now().UnixMilli()
	}
	st.URL, st.Title = trunc(st.URL, 2048), trunc(st.Title, 200)
	if t := st.Target; t != nil {
		t.Role, t.Name, t.Label, t.Placeholder, t.Text, t.Tag = trunc(t.Role, 40), trunc(t.Name, 200), trunc(t.Label, 200), trunc(t.Placeholder, 200), trunc(t.Text, 200), trunc(t.Tag, 40)
		t.Selector = trunc(t.Selector, 300)
	}
	if st.Kind == "submit" {
		r.mu.Lock()
		r.maskNav = st.Secret
		r.mu.Unlock()
	}
	r.push(st)
}

// onNavigated ghi chuyển trang của khung chính.
func (r *teachRec) onNavigated(params json.RawMessage) {
	var p struct {
		Frame struct {
			ParentID string `json:"parentId"`
			URL      string `json:"url"`
		} `json:"frame"`
	}
	if json.Unmarshal(params, &p) != nil || p.Frame.ParentID != "" {
		return
	}
	st := Step{T: time.Now().UnixMilli(), Kind: "navigate", URL: p.Frame.URL}
	r.mu.Lock()
	if r.maskNav {
		if i := strings.IndexAny(st.URL, "?#"); i >= 0 {
			st.URL = st.URL[:i]
		}
		st.Secret = true
		r.maskNav = false
	}
	r.mu.Unlock()
	st.URL = trunc(st.URL, 2048)
	r.push(st)
}

func (r *teachRec) take() ([]Step, int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	out, d := r.steps, r.dropped
	if out == nil {
		out = []Step{}
	}
	r.steps, r.dropped = nil, 0
	return out, d
}

// attach nối CDP vào tab đang mở, cài binding và script cho trang hiện tại lẫn mọi trang mới. Gọi khi giữ r.cmu.
func (r *teachRec) attach(ctx context.Context, sc *Screen) error {
	c, err := DialCDP(ctx, sc.CDPPort)
	if err != nil {
		return err
	}
	c.On("Runtime.bindingCalled", func(p json.RawMessage) {
		var b struct {
			Name    string `json:"name"`
			Payload string `json:"payload"`
		}
		if json.Unmarshal(p, &b) == nil && b.Name == teachBinding {
			r.onBinding(b.Payload)
		}
	})
	c.On("Page.frameNavigated", r.onNavigated)
	var s struct {
		Identifier string `json:"identifier"`
	}
	err = c.Call(ctx, "Page.enable", nil, nil)
	if err == nil { // binding chỉ được cài lại vào trang mới khi Runtime đang bật
		err = c.Call(ctx, "Runtime.enable", nil, nil)
	}
	if err == nil {
		err = c.Call(ctx, "Runtime.addBinding", map[string]string{"name": teachBinding}, nil)
	}
	if err == nil {
		err = c.Call(ctx, "Page.addScriptToEvaluateOnNewDocument", map[string]string{"source": teachJS}, &s)
	}
	if err == nil {
		err = eval(ctx, c, teachJS, nil)
	}
	if err != nil {
		c.Close()
		return err
	}
	r.c, r.scriptID = c, s.Identifier
	return nil
}

// detach gỡ script, tắt binding và đóng kết nối; lỗi bỏ qua vì tab có thể đã đóng. Gọi khi giữ r.cmu.
func (r *teachRec) detach(ctx context.Context) {
	c := r.c
	if c == nil {
		return
	}
	r.c = nil
	if c.Alive() {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if r.scriptID != "" {
			_ = c.Call(ctx, "Page.removeScriptToEvaluateOnNewDocument", map[string]string{"identifier": r.scriptID}, nil)
		}
		_ = c.Call(ctx, "Runtime.removeBinding", map[string]string{"name": teachBinding}, nil)
		_ = eval(ctx, c, "window.__arisTeachOn && window.__arisTeachOn()", nil)
	}
	c.Close()
}

func (s *Screens) teachOf(botID string) *teachRec {
	s.teachMu.Lock()
	defer s.teachMu.Unlock()
	return s.teach[botID]
}

// TeachStart bật ghi thao tác trên màn của bot; gọi lại khi đang ghi thì bắt đầu phiên mới.
func TeachStart(ctx context.Context, s *Screens, p BotParams) (map[string]bool, error) {
	sc, err := s.Open(ctx, p.BotID)
	if err != nil {
		return nil, err
	}
	sc.mu.Lock()
	defer sc.mu.Unlock()
	s.teachMu.Lock()
	defer s.teachMu.Unlock()
	if old := s.teach[p.BotID]; old != nil {
		old.cmu.Lock()
		old.detach(ctx)
		old.cmu.Unlock()
		delete(s.teach, p.BotID)
	}
	r := &teachRec{}
	r.cmu.Lock()
	err = r.attach(ctx, sc)
	r.cmu.Unlock()
	if err != nil {
		return nil, err
	}
	if s.teach == nil {
		s.teach = map[string]*teachRec{}
	}
	s.teach[p.BotID] = r
	return map[string]bool{"ok": true}, nil
}

// TeachDrain lấy hết bước đang chờ; tab đã đổi hoặc đóng thì cài lại vào tab đang mở.
func TeachDrain(ctx context.Context, s *Screens, p BotParams) (TeachResult, error) {
	r := s.teachOf(p.BotID)
	if r == nil {
		return TeachResult{}, rpcErr("NOT_FOUND", "chưa bật chế độ dạy việc")
	}
	if sc, err := s.Get(p.BotID); err == nil {
		r.cmu.Lock()
		pages, perr := Pages(ctx, sc.CDPPort)
		if perr == nil && len(pages) > 0 && (r.c == nil || !r.c.Alive() || pages[0].ID != r.c.PageID) {
			r.detach(ctx)
			_ = r.attach(ctx, sc)
		}
		r.cmu.Unlock()
	}
	steps, d := r.take()
	return TeachResult{Steps: steps, Dropped: d}, nil
}

// TeachStop gỡ script, tắt binding và trả các bước còn lại.
func TeachStop(ctx context.Context, s *Screens, p BotParams) (TeachResult, error) {
	s.teachMu.Lock()
	r := s.teach[p.BotID]
	delete(s.teach, p.BotID)
	s.teachMu.Unlock()
	if r == nil {
		return TeachResult{}, rpcErr("NOT_FOUND", "chưa bật chế độ dạy việc")
	}
	r.cmu.Lock()
	r.detach(ctx)
	r.cmu.Unlock()
	steps, d := r.take()
	return TeachResult{Steps: steps, Dropped: d}, nil
}

// endTeach bỏ phiên dạy khi màn đóng.
func (s *Screens) endTeach(botID string) {
	s.teachMu.Lock()
	r := s.teach[botID]
	delete(s.teach, botID)
	s.teachMu.Unlock()
	if r != nil {
		r.cmu.Lock()
		if r.c != nil {
			r.c.Close()
			r.c = nil
		}
		r.cmu.Unlock()
	}
}
