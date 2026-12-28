package main

import (
	"context"
	"encoding/json"
	"sync"
	"time"
)

// frameCtx là một frame của tab. Frame cùng tiến trình nằm trong phiên của frame chứa nó; OOPIF có phiên riêng.
type frameCtx struct {
	Session string // phiên CDP chứa frame; rỗng là phiên trang chính
	FrameID string
	Origin  string
	Index   int    // 0 là frame chính; 1.. theo thứ tự tìm thấy
	Loader  string // loaderId của tài liệu đang hiện; đổi khi frame chuyển trang
}

// pageFrames là mọi frame của tab, kể cả iframe khác tiến trình lồng nhau.
type pageFrames struct {
	Frames []*frameCtx
	Parent map[string]string // phiên OOPIF → phiên chứa thẻ iframe của nó
	Target map[string]string // phiên OOPIF → targetId (cũng là frameId gốc của phiên)
	// Truncated báo đã dừng vì chạm trần (maxOOPIF, maxFrames, maxFrameDepth); kết quả chỉ là một phần.
	Truncated bool
}

const (
	maxOOPIF      = 32
	maxFrames     = 64
	maxFrameDepth = 8
	discoverQuiet = 100 * time.Millisecond
)

type frameNode struct {
	Frame struct {
		ID             string `json:"id"`
		SecurityOrigin string `json:"securityOrigin"`
		LoaderID       string `json:"loaderId"`
	} `json:"frame"`
	ChildFrames []frameNode `json:"childFrames"`
}

type boxModel struct {
	Model struct {
		Content []float64 `json:"content"`
		Width   float64   `json:"width"`
		Height  float64   `json:"height"`
	} `json:"model"`
}

var autoAttach = map[string]any{"autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true}

// discoverFrames gắn vào mọi OOPIF bằng Target.setAutoAttach (flatten), bật auto-attach cả trong phiên con để thấy iframe lồng,
// rồi liệt kê frame của từng phiên. Không tải gì mới: chỉ đọc frame Chrome đã mở qua egress của máy.
func discoverFrames(ctx context.Context, c *CDP) (*pageFrames, error) {
	pf := &pageFrames{Parent: map[string]string{}, Target: map[string]string{}}
	var mu sync.Mutex
	closed := false           // sau khi discoverFrames xong, handler không được ghi vào pf nữa
	seen := map[string]bool{} // targetId đã gặp
	var order []string        // phiên OOPIF theo thứ tự gắn
	handler := func(parent string, p json.RawMessage) {
		var a struct {
			SessionID  string `json:"sessionId"`
			TargetInfo struct {
				TargetID string `json:"targetId"`
				Type     string `json:"type"`
			} `json:"targetInfo"`
		}
		if json.Unmarshal(p, &a) != nil || a.TargetInfo.Type != "iframe" {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if closed || seen[a.TargetInfo.TargetID] {
			return
		}
		if len(order) >= maxOOPIF {
			pf.Truncated = true
			return
		}
		seen[a.TargetInfo.TargetID] = true
		pf.Parent[a.SessionID] = parent
		pf.Target[a.SessionID] = a.TargetInfo.TargetID
		order = append(order, a.SessionID)
	}
	c.OnSession("Target.attachedToTarget", handler)
	// Gỡ handler và đóng pf trước khi trả về: pf bất biến sau đó, đọc không cần khoá.
	finish := func() {
		c.OnSession("Target.attachedToTarget", nil)
		mu.Lock()
		closed = true
		mu.Unlock()
	}
	defer finish()
	if err := c.Call(ctx, "Target.setAutoAttach", autoAttach, nil); err != nil {
		return nil, err
	}
	// Chrome báo các frame đã có quanh lúc trả lời setAutoAttach. Phiên mới cũng bật auto-attach; dừng khi hai nhịp liền không có phiên mới.
	done, quiet := 0, 0
	for quiet < 2 {
		if err := ctx.Err(); err != nil {
			return nil, rpcErr("TIMEOUT", "tìm frame quá giờ")
		}
		mu.Lock()
		batch := append([]string(nil), order[done:]...)
		mu.Unlock()
		if len(batch) == 0 {
			quiet++
			select {
			case <-time.After(discoverQuiet):
			case <-ctx.Done():
				return nil, rpcErr("TIMEOUT", "tìm frame quá giờ")
			}
			continue
		}
		quiet = 0
		done += len(batch)
		for _, s := range batch {
			if err := c.CallIn(ctx, s, "Target.setAutoAttach", autoAttach, nil); err != nil && ctx.Err() != nil {
				return nil, err
			}
		}
	}
	// Đóng trước khi đọc để các map không bị ghi nữa.
	finish()
	mu.Lock()
	sessions := append([]string{""}, order...)
	oopif := map[string]bool{}
	for _, t := range pf.Target {
		oopif[t] = true
	}
	mu.Unlock()
	for _, s := range sessions {
		// DOM.getFrameOwner và DOM.* theo backendNodeId cần tài liệu đã được yêu cầu trong phiên.
		_ = c.CallIn(ctx, s, "DOM.getDocument", map[string]any{"depth": 0}, nil)
		var r struct {
			FrameTree frameNode `json:"frameTree"`
		}
		if len(pf.Frames) >= maxFrames {
			pf.Truncated = true
			break
		}
		if err := c.CallIn(ctx, s, "Page.getFrameTree", nil, &r); err != nil {
			if s == "" {
				return nil, err
			}
			continue
		}
		var walk func(n frameNode, root bool, depth int)
		walk = func(n frameNode, root bool, depth int) {
			// Frame có phiên riêng được liệt kê ở phiên đó (cả cây con của nó), không ở phiên cha.
			if !root && oopif[n.Frame.ID] {
				return
			}
			if len(pf.Frames) >= maxFrames || depth > maxFrameDepth {
				pf.Truncated = true
				return
			}
			pf.Frames = append(pf.Frames, &frameCtx{Session: s, FrameID: n.Frame.ID, Origin: n.Frame.SecurityOrigin, Index: len(pf.Frames), Loader: n.Frame.LoaderID})
			for _, ch := range n.ChildFrames {
				walk(ch, false, depth+1)
			}
		}
		walk(r.FrameTree, true, 0)
	}
	return pf, nil
}

// owner trả backendNodeId của thẻ iframe chứa phiên OOPIF, tính trong phiên cha.
func (pf *pageFrames) owner(ctx context.Context, c *CDP, session string) (int, error) {
	var o struct {
		BackendNodeID int `json:"backendNodeId"`
	}
	if err := c.CallIn(ctx, pf.Parent[session], "DOM.getFrameOwner", map[string]any{"frameId": pf.Target[session]}, &o); err != nil {
		return 0, err
	}
	return o.BackendNodeID, nil
}

// offset là gốc khung nhìn của phiên trong toạ độ trang chính: cộng content box của thẻ iframe ở từng phiên cha (cách Puppeteer).
// Frame cùng tiến trình đã nằm trong toạ độ của phiên chứa nó.
func (pf *pageFrames) offset(ctx context.Context, c *CDP, session string) (float64, float64, error) {
	if session == "" {
		return 0, 0, nil
	}
	parent, ok := pf.Parent[session]
	if !ok {
		return 0, 0, rpcErr("NOT_FOUND", "không thấy khung chứa")
	}
	px, py, err := pf.offset(ctx, c, parent)
	if err != nil {
		return 0, 0, err
	}
	owner, err := pf.owner(ctx, c, session)
	if err != nil {
		return 0, 0, rpcErr("NOT_FOUND", "không thấy thẻ iframe của khung")
	}
	var b boxModel
	if err := c.CallIn(ctx, parent, "DOM.getBoxModel", map[string]any{"backendNodeId": owner}, &b); err != nil || len(b.Model.Content) < 2 {
		return 0, 0, rpcErr("NOT_FOUND", "khung không hiện trên trang")
	}
	return px + b.Model.Content[0], py + b.Model.Content[1], nil
}

// sessionOf tìm phiên hiện tại của một OOPIF theo targetId (phiên đổi mỗi lần nối CDP, targetId thì không).
func (pf *pageFrames) sessionOf(target string) (string, bool) {
	for s, t := range pf.Target {
		if t == target {
			return s, true
		}
	}
	return "", false
}
