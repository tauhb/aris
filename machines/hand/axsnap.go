package main

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxElements   = 120
	maxCandidates = 400
	maxPageText   = 6000
	maxField      = 80
)

// Vai trò tương tác giữ lại từ cây accessibility (spec GĐ 5F Phần 3).
var interactiveRoles = map[string]bool{"link": true, "button": true, "textbox": true, "searchbox": true, "combobox": true, "checkbox": true,
	"radio": true, "tab": true, "menuitem": true, "option": true, "switch": true, "slider": true, "listbox": true}

type axValue struct {
	Type  string `json:"type"`
	Value any    `json:"value"`
}
type axProp struct {
	Name  string  `json:"name"`
	Value axValue `json:"value"`
}
type axNode struct {
	Ignored          bool     `json:"ignored"`
	Role             *axValue `json:"role"`
	Name             *axValue `json:"name"`
	Value            *axValue `json:"value"`
	Properties       []axProp `json:"properties"`
	BackendDOMNodeID int      `json:"backendDOMNodeId"`
}

// refTarget là phần tử của lần snapshot gần nhất: targetId của phiên frame (rỗng là phiên trang chính, gồm iframe cùng tiến trình)
// và backendDOMNodeId. Không giữ sessionId: mỗi lời gọi nối CDP mới, phiên con được gắn lại và tìm theo targetId.
// FrameID và Loader ghi tài liệu lúc chụp: frame chuyển trang (click link, history.back, chuyển hướng bằng JS) thì loaderId đổi và ref hết hạn,
// vì backendNodeId của tài liệu mới (nhất là sau khi đổi tiến trình) có thể trùng số với nút khác.
type refTarget struct {
	TargetID string
	Backend  int
	FrameID  string
	Loader   string
	Origin   string // origin của frame lúc chụp; fill chỉ điền khi tài liệu của nút còn đúng origin này
}

type refTable struct {
	PageID string
	Legacy bool
	Refs   map[string]refTarget
	OOPIF  int // số khung khác tiến trình lúc chụp
	// Frame chính lúc chụp, dùng cho bảng của đường cũ (ref nằm trong DOM của frame chính).
	MainFrame, MainLoader string
}

var legacyRef = regexp.MustCompile(`^e[0-9]+$`)

// frameLoader đọc loaderId hiện tại của frameID trong phiên; frame không còn thì trả rỗng.
// frameID rỗng là frame gốc của phiên.
func frameLoader(ctx context.Context, c *CDP, session, frameID string) (id, loader string, err error) {
	var r struct {
		FrameTree frameNode `json:"frameTree"`
	}
	if err := c.CallIn(ctx, session, "Page.getFrameTree", nil, &r); err != nil {
		return "", "", err
	}
	var find func(n frameNode) string
	find = func(n frameNode) string {
		if n.Frame.ID == frameID {
			return n.Frame.LoaderID
		}
		for _, ch := range n.ChildFrames {
			if l := find(ch); l != "" {
				return l
			}
		}
		return ""
	}
	if frameID == "" {
		return r.FrameTree.Frame.ID, r.FrameTree.Frame.LoaderID, nil
	}
	return frameID, find(r.FrameTree), nil
}

func axString(v *axValue) string {
	if v == nil {
		return ""
	}
	switch x := v.Value.(type) {
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	}
	return ""
}

// clip gộp khoảng trắng và cắt theo ký tự.
func clip(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// cutRunes cắt theo ký tự, giữ xuống dòng.
func cutRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

func hiddenNode(n axNode) bool {
	for _, p := range n.Properties {
		if p.Name == "hidden" && axString(&p.Value) == "true" {
			return true
		}
	}
	return false
}

// fieldValue: ô chọn hiện "đã chọn"/"chưa chọn"; ô nhập hiện giá trị trừ ô mật khẩu ("•••"). Không biết có phải ô mật khẩu không thì không hiện.
func fieldValue(ctx context.Context, c *CDP, session string, n axNode, role string) string {
	switch role {
	case "checkbox", "radio", "switch":
		for _, p := range n.Properties {
			if p.Name == "checked" {
				if v := axString(&p.Value); v == "true" || v == "mixed" {
					return "đã chọn"
				}
			}
		}
		return "chưa chọn"
	case "textbox", "searchbox", "combobox":
		v := axString(n.Value)
		var d struct {
			Node struct {
				Attributes []string `json:"attributes"`
			} `json:"node"`
		}
		if err := c.CallIn(ctx, session, "DOM.describeNode", map[string]any{"backendNodeId": n.BackendDOMNodeID}, &d); err != nil {
			return ""
		}
		for i := 0; i+1 < len(d.Node.Attributes); i += 2 {
			if strings.EqualFold(d.Node.Attributes[i], "type") && strings.EqualFold(d.Node.Attributes[i+1], "password") {
				if v != "" {
					return "•••"
				}
				return ""
			}
		}
		return clip(v, maxField)
	}
	return ""
}

// pageTextJS lấy innerText của tài liệu và chữ trong mọi shadow root mở (lồng nhau). Chạy trong isolated world nên trang không chen được.
const pageTextJS = `(() => {
  const skip = new Set(['STYLE', 'SCRIPT', 'TEMPLATE', 'NOSCRIPT'])
  const out = [document.body ? document.body.innerText : '']
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      const sr = el.shadowRoot
      if (!sr) continue
      const t = [...sr.children].filter((c) => !skip.has(c.tagName)).map((c) => c.innerText || '').join('\n').trim()
      if (t) out.push(t)
      walk(sr)
    }
  }
  walk(document)
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
})()`

func frameText(ctx context.Context, c *CDP, fr *frameCtx) string {
	var w struct {
		ExecutionContextID int `json:"executionContextId"`
	}
	if err := c.CallIn(ctx, fr.Session, "Page.createIsolatedWorld", map[string]any{"frameId": fr.FrameID, "worldName": "aris-snapshot"}, &w); err != nil {
		return ""
	}
	var r struct {
		Result struct {
			Value string `json:"value"`
		} `json:"result"`
	}
	if err := c.CallIn(ctx, fr.Session, "Runtime.evaluate", map[string]any{"expression": pageTextJS, "contextId": w.ExecutionContextID, "returnByValue": true}, &r); err != nil {
		return ""
	}
	return r.Result.Value
}

// axSnapshot đọc phần tử tương tác từ Accessibility.getFullAXTree của mọi frame (xuyên shadow DOM mở và đóng), ưu tiên phần tử trong khung nhìn.
// Lỗi ở frame chính (hay khi tìm frame) trả lỗi để Snapshot lùi về đường cũ; lỗi ở frame con thì bỏ frame đó.
func axSnapshot(ctx context.Context, c *CDP) (SnapshotResult, *refTable, error) {
	pf, err := discoverFrames(ctx, c)
	if err != nil {
		return SnapshotResult{}, nil, err
	}
	var vp struct {
		CSS struct {
			ClientHeight float64 `json:"clientHeight"`
		} `json:"cssLayoutViewport"`
	}
	_ = c.Call(ctx, "Page.getLayoutMetrics", nil, &vp)
	height := vp.CSS.ClientHeight
	if height <= 0 {
		height = 640
	}
	type cand struct {
		fr      *frameCtx
		target  string
		backend int
		inView  bool
		el      Element
	}
	var cands []cand
	many := false
	probed := 0 // số nút đã gọi DOM.getBoxModel, kể cả nút không có hộp: trần chi phí CDP của một lần chụp
	seen := map[string]bool{}
	enabled := map[string]bool{}
frames:
	for _, fr := range pf.Frames {
		if !enabled[fr.Session] {
			_ = c.CallIn(ctx, fr.Session, "Accessibility.enable", nil, nil)
			enabled[fr.Session] = true
		}
		var tree struct {
			Nodes []axNode `json:"nodes"`
		}
		if err := c.CallIn(ctx, fr.Session, "Accessibility.getFullAXTree", map[string]any{"frameId": fr.FrameID}, &tree); err != nil {
			if fr.Index == 0 {
				return SnapshotResult{}, nil, err
			}
			continue
		}
		_, oy, err := pf.offset(ctx, c, fr.Session)
		if err != nil {
			continue
		}
		for _, n := range tree.Nodes {
			role := axString(n.Role)
			if n.Ignored || !interactiveRoles[role] || n.BackendDOMNodeID == 0 || hiddenNode(n) {
				continue
			}
			key := fmt.Sprintf("%s/%d", fr.Session, n.BackendDOMNodeID)
			if seen[key] {
				continue
			}
			seen[key] = true
			if probed >= maxCandidates {
				many = true
				break frames
			}
			probed++
			var b boxModel
			if err := c.CallIn(ctx, fr.Session, "DOM.getBoxModel", map[string]any{"backendNodeId": n.BackendDOMNodeID}, &b); err != nil || len(b.Model.Content) < 8 || b.Model.Width == 0 || b.Model.Height == 0 {
				continue // không có hộp: đang ẩn
			}
			cy := oy + (b.Model.Content[1]+b.Model.Content[5])/2
			cands = append(cands, cand{fr: fr, target: pf.Target[fr.Session], backend: n.BackendDOMNodeID, inView: cy >= 0 && cy <= height,
				el: Element{Role: role, Name: clip(axString(n.Name), maxField), Value: fieldValue(ctx, c, fr.Session, n, role)}})
		}
	}
	ordered := make([]cand, 0, len(cands))
	for _, in := range []bool{true, false} {
		for _, x := range cands {
			if x.inView == in {
				ordered = append(ordered, x)
			}
		}
	}
	// pf.Truncated: chạm trần frame/OOPIF/độ sâu khi tìm frame, danh sách phần tử chỉ là một phần.
	truncated := many || pf.Truncated || len(ordered) > maxElements
	if len(ordered) > maxElements {
		ordered = ordered[:maxElements]
	}
	tbl := &refTable{PageID: c.PageID, Refs: map[string]refTarget{}, OOPIF: len(pf.Target)}
	els := []Element{}
	count := map[int]int{}
	for _, x := range ordered {
		count[x.fr.Index]++
		ref := fmt.Sprintf("e%d", count[x.fr.Index])
		if x.fr.Index > 0 {
			ref = fmt.Sprintf("f%d:%s", x.fr.Index, ref)
		}
		x.el.Ref = ref
		if x.fr.Index > 0 {
			x.el.Origin = x.fr.Origin
		}
		els = append(els, x.el)
		tbl.Refs[ref] = refTarget{TargetID: x.target, Backend: x.backend, FrameID: x.fr.FrameID, Loader: x.fr.Loader, Origin: x.fr.Origin}
	}
	var sb strings.Builder
	for _, fr := range pf.Frames {
		t := strings.TrimSpace(frameText(ctx, c, fr))
		if t == "" {
			continue
		}
		if fr.Index > 0 {
			sb.WriteString("\n--- khung: " + fr.Origin + " ---\n")
		}
		sb.WriteString(t)
		sb.WriteString("\n")
		if utf8.RuneCountInString(sb.String()) >= maxPageText {
			break
		}
	}
	info := pageInfo(ctx, c)
	// Hết giờ giữa chừng thì các lời gọi trên đã lỗi lặng lẽ: không trả kết quả thiếu như thành công.
	if ctx.Err() != nil {
		return SnapshotResult{}, nil, rpcErr("TIMEOUT", "đọc trang quá giờ")
	}
	return SnapshotResult{URL: info.URL, Title: info.Title, Elements: els, Truncated: truncated, Text: cutRunes(strings.TrimSpace(sb.String()), maxPageText)}, tbl, nil
}

func expired(ref string) error {
	return rpcErr("NOT_FOUND", "ref "+ref+" hết hạn, gọi browser_snapshot lại")
}

// refHit là phần tử đã tìm lại theo ref, của đường mới (axHit) hay đường cũ (legacyHit).
type refHit interface {
	center(ctx context.Context) (float64, float64, error)
	clearForTyping(ctx context.Context) error
	selectOption(ctx context.Context, text string) (bool, error)
	fill(ctx context.Context, value string) error
}

// resolveRef tìm lại phần tử theo bảng ref của lần snapshot gần nhất; tab khác, trang mới, ref lạ đều là hết hạn.
func resolveRef(ctx context.Context, c *CDP, tbl *refTable, ref string) (refHit, error) {
	if tbl == nil || tbl.PageID != c.PageID {
		return nil, expired(ref)
	}
	if tbl.Legacy {
		// Ref được chèn vào JS của trang: chỉ nhận đúng dạng đường cũ đặt ra.
		if !legacyRef.MatchString(ref) {
			return nil, expired(ref)
		}
		if _, l, err := frameLoader(ctx, c, "", tbl.MainFrame); err != nil || l == "" || l != tbl.MainLoader {
			return nil, expired(ref)
		}
		return legacyHit{c: c, ref: ref}, nil
	}
	t, ok := tbl.Refs[ref]
	if !ok {
		return nil, expired(ref)
	}
	h := &axHit{c: c, ref: ref, backend: t.Backend, origin: t.Origin, pf: &pageFrames{Parent: map[string]string{}, Target: map[string]string{}}}
	if t.TargetID != "" {
		pf, err := discoverFrames(ctx, c)
		if err != nil {
			return nil, err
		}
		s, ok := pf.sessionOf(t.TargetID)
		if !ok {
			return nil, expired(ref)
		}
		h.pf, h.session = pf, s
	}
	// Frame đã chuyển sang tài liệu khác (hay không còn): backendNodeId cũ không còn chỉ đúng nút.
	if _, l, err := frameLoader(ctx, c, h.session, t.FrameID); err != nil || l == "" || l != t.Loader {
		return nil, expired(ref)
	}
	return h, nil
}

type axHit struct {
	c       *CDP
	pf      *pageFrames
	session string
	ref     string
	backend int
	origin  string
}

// call gửi lệnh DOM.* theo backendNodeId trong đúng phiên của frame; nút không còn thì ref hết hạn.
func (h *axHit) call(ctx context.Context, method string, params map[string]any, out any) error {
	params["backendNodeId"] = h.backend
	if err := h.c.CallIn(ctx, h.session, method, params, out); err != nil {
		return expired(h.ref)
	}
	return nil
}

// center cuộn phần tử rồi các thẻ iframe chứa nó vào khung nhìn (từ trong ra ngoài), trả tâm theo toạ độ trang chính.
func (h *axHit) center(ctx context.Context) (float64, float64, error) {
	if err := h.call(ctx, "DOM.scrollIntoViewIfNeeded", map[string]any{}, nil); err != nil {
		return 0, 0, err
	}
	for s := h.session; s != ""; s = h.pf.Parent[s] {
		if owner, err := h.pf.owner(ctx, h.c, s); err == nil {
			_ = h.c.CallIn(ctx, h.pf.Parent[s], "DOM.scrollIntoViewIfNeeded", map[string]any{"backendNodeId": owner}, nil)
		}
	}
	var b boxModel
	if err := h.call(ctx, "DOM.getBoxModel", map[string]any{}, &b); err != nil {
		return 0, 0, err
	}
	if len(b.Model.Content) < 8 {
		return 0, 0, expired(h.ref)
	}
	ox, oy, err := h.pf.offset(ctx, h.c, h.session)
	if err != nil {
		return 0, 0, err
	}
	q := b.Model.Content
	return ox + (q[0]+q[4])/2, oy + (q[1]+q[5])/2, nil
}

const clearFn = `function () { if ('value' in this) { this.value = ''; this.dispatchEvent(new Event('input', { bubbles: true })) } else { this.ownerDocument.execCommand('selectAll') } }`
const selectFn = `function (t) { const o = [...(this.options || [])].find((o) => o.value === t || o.text.trim() === t); if (!o) return false; this.value = o.value; this.dispatchEvent(new Event('change', { bubbles: true })); return true }`

// callOn chạy một hàm JS trên chính nút (this) trong phiên của frame.
func (h *axHit) callOn(ctx context.Context, fn string, args []any, out any) error {
	var r struct {
		Object struct {
			ObjectID string `json:"objectId"`
		} `json:"object"`
	}
	if err := h.call(ctx, "DOM.resolveNode", map[string]any{}, &r); err != nil {
		return err
	}
	params := map[string]any{"objectId": r.Object.ObjectID, "functionDeclaration": fn, "returnByValue": true}
	if len(args) > 0 {
		a := make([]map[string]any, len(args))
		for i, v := range args {
			a[i] = map[string]any{"value": v}
		}
		params["arguments"] = a
	}
	var res struct {
		Result struct {
			Value json.RawMessage `json:"value"`
		} `json:"result"`
		Exception *struct {
			Text string `json:"text"`
		} `json:"exceptionDetails"`
	}
	if err := h.c.CallIn(ctx, h.session, "Runtime.callFunctionOn", params, &res); err != nil {
		return err
	}
	if res.Exception != nil {
		return rpcErr("INTERNAL", "lỗi JS trên trang: "+res.Exception.Text)
	}
	if out != nil && len(res.Result.Value) > 0 {
		return json.Unmarshal(res.Result.Value, out)
	}
	return nil
}

// clearForTyping cuộn tới, DOM.focus rồi xoá giá trị cũ; Act nhập chữ bằng Input.insertText như trước (bàn phím đi tới frame đang focus).
func (h *axHit) clearForTyping(ctx context.Context) error {
	if _, _, err := h.center(ctx); err != nil {
		return err
	}
	if err := h.call(ctx, "DOM.focus", map[string]any{}, nil); err != nil {
		return err
	}
	return h.callOn(ctx, clearFn, nil, nil)
}

func (h *axHit) selectOption(ctx context.Context, text string) (bool, error) {
	if _, _, err := h.center(ctx); err != nil {
		return false, err
	}
	var ok bool
	if err := h.callOn(ctx, selectFn, []any{text}, &ok); err != nil {
		return false, err
	}
	return ok, nil
}

// freeEditor là đuôi lỗi fill khi ô là vùng contenteditable (sửa được nhưng không có value): runtime chỉ gõ phím trong trường hợp này.
const freeEditor = "ô soạn thảo tự do, không có value"

// fillFn đặt giá trị bằng setter gốc của prototype (React và thư viện theo dõi value vẫn thấy) rồi bắn input/change.
// Kiểm origin của chính tài liệu chứa nút ngay trong lời gọi: tài liệu đã đổi thì không điền.
// Ô điều khiển (input, select, button…) nằm trong vùng contenteditable thừa hưởng isContentEditable nên bị loại khỏi nhánh 'editable'.
const fillFn = `function (v, origin) {
  if (origin && this.ownerDocument.location.origin !== origin) return 'origin'
  const t = this.tagName === 'TEXTAREA' || (this.tagName === 'INPUT' && ['', 'text', 'password', 'email', 'tel', 'url', 'search', 'number'].includes((this.type || '').toLowerCase()))
  if (!t && this.isContentEditable && !['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA', 'OPTION'].includes(this.tagName)) return 'editable'
  if (!t || this.readOnly || this.disabled) return 'novalue'
  this.focus()
  const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), 'value')
  if (d && d.set) d.set.call(this, v); else this.value = v
  this.dispatchEvent(new Event('input', { bubbles: true }))
  this.dispatchEvent(new Event('change', { bubbles: true }))
  return 'ok'
}`

// fill điền giá trị vào ô theo ref; lỗi không bao giờ chứa giá trị.
func (h *axHit) fill(ctx context.Context, value string) error {
	if _, _, err := h.center(ctx); err != nil {
		return err
	}
	var r string
	// Lỗi của callOn không chứa đối số (giá trị): hết hạn, lỗi CDP hay chữ ngoại lệ JS.
	if err := h.callOn(ctx, fillFn, []any{value, h.origin}, &r); err != nil {
		return err
	}
	switch r {
	case "ok":
		return nil
	case "novalue":
		return rpcErr("BAD_PARAMS", "ref "+h.ref+" không phải ô nhập")
	case "editable":
		return rpcErr("BAD_PARAMS", "ref "+h.ref+" là "+freeEditor)
	}
	return expired(h.ref)
}
