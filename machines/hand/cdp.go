package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"

	"github.com/coder/websocket"
)

// CDP là client Chrome DevTools Protocol tối thiểu, nối vào một trang. Lệnh tới frame khác tiến trình đi qua phiên con
// (Target.setAutoAttach với flatten): cùng kết nối, khác `sessionId`.
type CDP struct {
	ws      *websocket.Conn
	next    atomic.Int64
	mu      sync.Mutex
	pending map[int64]chan cdpMsg
	waiters map[string][]chan json.RawMessage
	on      map[string]func(json.RawMessage) // nghe sự kiện lâu dài của trang chính (chế độ dạy)
	onSess  map[string]func(session string, params json.RawMessage)
	done    chan struct{}
	PageID  string       // id của tab đang nối
	calls   atomic.Int64 // số lệnh đã gửi (test đo chi phí)
}

type cdpMsg struct {
	ID        int64           `json:"id"`
	Method    string          `json:"method"`
	SessionID string          `json:"sessionId"`
	Params    json.RawMessage `json:"params"`
	Result    json.RawMessage `json:"result"`
	Error     *struct {
		Message string `json:"message"`
	} `json:"error"`
}

type Target struct {
	ID    string `json:"id"`
	Type  string `json:"type"`
	Title string `json:"title"`
	URL   string `json:"url"`
	WS    string `json:"webSocketDebuggerUrl"`
}

func getJSON(ctx context.Context, url string, out any) error {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		return rpcErr("INTERNAL", "CDP: "+err.Error())
	}
	defer r.Body.Close()
	if out == nil {
		return nil
	}
	return json.NewDecoder(r.Body).Decode(out)
}

// Pages trả các tab, tab đang hoạt động đứng đầu (thứ tự của /json/list).
func Pages(ctx context.Context, port int) ([]Target, error) {
	var all []Target
	if err := getJSON(ctx, fmt.Sprintf("http://127.0.0.1:%d/json/list", port), &all); err != nil {
		return nil, err
	}
	pages := all[:0]
	for _, t := range all {
		if t.Type == "page" {
			pages = append(pages, t)
		}
	}
	return pages, nil
}

// DialCDP nối vào tab đang hoạt động; không có tab thì mở tab trống.
func DialCDP(ctx context.Context, port int) (*CDP, error) {
	pages, err := Pages(ctx, port)
	if err != nil {
		return nil, err
	}
	if len(pages) == 0 {
		var t Target
		req, _ := http.NewRequestWithContext(ctx, http.MethodPut, fmt.Sprintf("http://127.0.0.1:%d/json/new?about:blank", port), nil)
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			return nil, rpcErr("INTERNAL", "CDP: "+err.Error())
		}
		_ = json.NewDecoder(r.Body).Decode(&t)
		r.Body.Close()
		pages = []Target{t}
	}
	ws, _, err := websocket.Dial(ctx, pages[0].WS, nil)
	if err != nil {
		return nil, rpcErr("INTERNAL", "CDP: "+err.Error())
	}
	ws.SetReadLimit(64 << 20)
	c := &CDP{ws: ws, pending: map[int64]chan cdpMsg{}, waiters: map[string][]chan json.RawMessage{}, on: map[string]func(json.RawMessage){},
		onSess: map[string]func(string, json.RawMessage){}, done: make(chan struct{}), PageID: pages[0].ID}
	go c.read()
	return c, nil
}

func (c *CDP) read() {
	defer close(c.done)
	for {
		_, data, err := c.ws.Read(context.Background())
		if err != nil {
			return
		}
		var m cdpMsg
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		c.mu.Lock()
		fn := c.on[m.Method]
		fs := c.onSess[m.Method]
		if m.ID != 0 {
			if ch, ok := c.pending[m.ID]; ok {
				ch <- m
				delete(c.pending, m.ID)
			}
		} else if ws := c.waiters[m.Method]; len(ws) > 0 && m.SessionID == "" {
			// Expect chỉ đợi sự kiện của trang chính: sự kiện cùng tên từ frame con không được đánh thức nhầm.
			for _, ch := range ws {
				ch <- m.Params
			}
			delete(c.waiters, m.Method)
		}
		c.mu.Unlock()
		if m.ID == 0 && fn != nil && m.SessionID == "" {
			fn(m.Params)
		}
		if m.ID == 0 && fs != nil {
			fs(m.SessionID, m.Params)
		}
	}
}

// Call gửi một lệnh CDP tới trang chính và đợi kết quả.
func (c *CDP) Call(ctx context.Context, method string, params any, out any) error {
	return c.CallIn(ctx, "", method, params, out)
}

// CallIn gửi một lệnh tới phiên `session` (rỗng là trang chính) và đợi kết quả.
func (c *CDP) CallIn(ctx context.Context, session, method string, params any, out any) error {
	id := c.next.Add(1)
	c.calls.Add(1)
	ch := make(chan cdpMsg, 1)
	c.mu.Lock()
	c.pending[id] = ch
	c.mu.Unlock()
	if params == nil {
		params = struct{}{}
	}
	msg := map[string]any{"id": id, "method": method, "params": params}
	if session != "" {
		msg["sessionId"] = session
	}
	b, _ := json.Marshal(msg)
	if err := c.ws.Write(ctx, websocket.MessageText, b); err != nil {
		return rpcErr("INTERNAL", "CDP: "+err.Error())
	}
	select {
	case m := <-ch:
		if m.Error != nil {
			return rpcErr("INTERNAL", method+": "+m.Error.Message)
		}
		if out != nil {
			return json.Unmarshal(m.Result, out)
		}
		return nil
	case <-c.done:
		return rpcErr("INTERNAL", "CDP: mất kết nối với Chromium")
	case <-ctx.Done():
		return rpcErr("TIMEOUT", method+" quá giờ")
	}
}

// Expect đăng ký đợi một sự kiện của trang chính; gọi trước khi gửi lệnh gây ra sự kiện đó.
func (c *CDP) Expect(event string) <-chan json.RawMessage {
	ch := make(chan json.RawMessage, 1)
	c.mu.Lock()
	c.waiters[event] = append(c.waiters[event], ch)
	c.mu.Unlock()
	return ch
}

// On gọi fn với mọi sự kiện event của trang chính cho tới khi đóng kết nối; fn chạy trên goroutine đọc nên phải nhanh.
func (c *CDP) On(event string, fn func(json.RawMessage)) {
	c.mu.Lock()
	c.on[event] = fn
	c.mu.Unlock()
}

// OnSession như On nhưng nhận cả sự kiện của phiên con, kèm id phiên phát ra sự kiện (rỗng là trang chính).
func (c *CDP) OnSession(event string, fn func(session string, params json.RawMessage)) {
	c.mu.Lock()
	c.onSess[event] = fn
	c.mu.Unlock()
}

// Alive báo kết nối còn mở.
func (c *CDP) Alive() bool {
	select {
	case <-c.done:
		return false
	default:
		return true
	}
}

func (c *CDP) Close() { _ = c.ws.Close(websocket.StatusNormalClosure, "") }
