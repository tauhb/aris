package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
)

const maxTabs = 3

// forceLegacy chỉ test (và eval) đặt: ép browser_snapshot dùng đường cũ.
var forceLegacy atomic.Bool

type BotParams struct {
	BotID string `json:"botId"`
}

type NavParams struct {
	BotID string `json:"botId"`
	URL   string `json:"url"`
}

type ActParams struct {
	BotID  string `json:"botId"`
	Ref    string `json:"ref"`
	Action string `json:"action"`
	Text   string `json:"text"`
	Key    string `json:"key"`
	TabID  string `json:"tabId"`
}

type PageInfo struct {
	URL   string `json:"url"`
	Title string `json:"title"`
	Note  string `json:"note,omitempty"`
}

type Element struct {
	Ref   string `json:"ref"`
	Role  string `json:"role"`
	Name  string `json:"name"`
	Value string `json:"value,omitempty"`
	// Origin của khung chứa phần tử, chỉ có với phần tử ngoài frame chính (ref f<n>:…): fill_secret kiểm origin này.
	Origin string `json:"origin,omitempty"`
}

type Tab struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	Active bool   `json:"active"`
}

type SnapshotResult struct {
	URL       string    `json:"url"`
	Title     string    `json:"title"`
	Tabs      []Tab     `json:"tabs"`
	Elements  []Element `json:"elements"`
	Truncated bool      `json:"truncated"`
	Text      string    `json:"text"`
	Note      string    `json:"note,omitempty"`
	// Degraded: cây accessibility không đọc được, đã dùng cách cũ (không thấy shadow DOM đóng và iframe).
	Degraded bool `json:"degraded,omitempty"`
}

// withPage mở (hoặc lấy) màn của bot, nối CDP vào tab đang hoạt động rồi chạy fn.
func withPage[T any](ctx context.Context, s *Screens, botID string, fn func(*Screen, *CDP) (T, error)) (T, error) {
	var zero T
	sc, err := s.Open(ctx, botID)
	if err != nil {
		return zero, err
	}
	sc.mu.Lock()
	defer sc.mu.Unlock()
	c, err := DialCDP(ctx, sc.CDPPort)
	if err != nil {
		return zero, err
	}
	defer c.Close()
	return fn(sc, c)
}

func eval(ctx context.Context, c *CDP, expr string, out any) error {
	var r struct {
		Result struct {
			Value json.RawMessage `json:"value"`
		} `json:"result"`
		Exception *struct {
			Text string `json:"text"`
		} `json:"exceptionDetails"`
	}
	if err := c.Call(ctx, "Runtime.evaluate", map[string]any{"expression": expr, "returnByValue": true, "awaitPromise": true}, &r); err != nil {
		return err
	}
	if r.Exception != nil {
		return rpcErr("INTERNAL", "lỗi JS trên trang: "+r.Exception.Text)
	}
	if out != nil && len(r.Result.Value) > 0 {
		return json.Unmarshal(r.Result.Value, out)
	}
	return nil
}

func pageInfo(ctx context.Context, c *CDP) PageInfo {
	var p PageInfo
	_ = eval(ctx, c, "({url: location.href, title: document.title})", &p)
	return p
}

// limitTabs đóng các tab vượt quá giới hạn, giữ các tab cũ nhất.
func limitTabs(ctx context.Context, port int) string {
	pages, err := Pages(ctx, port)
	if err != nil || len(pages) <= maxTabs {
		return ""
	}
	// /json/list xếp tab mới mở gần nhất lên đầu.
	for _, t := range pages[:len(pages)-maxTabs] {
		_ = getJSON(ctx, fmt.Sprintf("http://127.0.0.1:%d/json/close/%s", port, t.ID), nil)
	}
	return fmt.Sprintf("đã đóng tab mới mở vì tối đa %d tab", maxTabs)
}

func Navigate(ctx context.Context, s *Screens, p NavParams) (PageInfo, error) {
	ok := false
	for _, pre := range []string{"http://", "https://", "file://", "data:", "about:"} {
		ok = ok || strings.HasPrefix(p.URL, pre)
	}
	if !ok {
		return PageInfo{}, rpcErr("BAD_PARAMS", "url phải bắt đầu bằng http://, https://, file:// hoặc data:")
	}
	return withPage(ctx, s, p.BotID, func(sc *Screen, c *CDP) (PageInfo, error) {
		// Trang mới: ref của snapshot trước hết hạn.
		sc.refs = nil
		_ = c.Call(ctx, "Page.enable", nil, nil)
		loaded := c.Expect("Page.loadEventFired")
		var r struct {
			ErrorText string `json:"errorText"`
		}
		if err := c.Call(ctx, "Page.navigate", map[string]string{"url": p.URL}, &r); err != nil {
			return PageInfo{}, err
		}
		if r.ErrorText != "" {
			return PageInfo{}, rpcErr("NOT_FOUND", "không mở được trang: "+r.ErrorText)
		}
		select {
		case <-loaded:
		case <-time.After(20 * time.Second):
		case <-ctx.Done():
		}
		info := pageInfo(ctx, c)
		info.Note = limitTabs(ctx, sc.CDPPort)
		return info, nil
	})
}

// Snapshot đọc trang theo cây accessibility; lỗi thì lùi về cách cũ và báo degraded. Bảng ref mới thay bảng cũ.
func Snapshot(ctx context.Context, s *Screens, p BotParams) (SnapshotResult, error) {
	return withPage(ctx, s, p.BotID, func(sc *Screen, c *CDP) (SnapshotResult, error) {
		note := limitTabs(ctx, sc.CDPPort)
		var r SnapshotResult
		var tbl *refTable
		// Kiểu error (không phải *RPCError) để gán được kết quả của axSnapshot.
		var err error = rpcErr("INTERNAL", "dùng đường cũ")
		if !forceLegacy.Load() {
			r, tbl, err = axSnapshot(ctx, c)
		}
		// Hết giờ: báo TIMEOUT, không lùi về đường cũ và không ghi bảng ref (giữ bảng cũ).
		if ctx.Err() != nil {
			return SnapshotResult{}, rpcErr("TIMEOUT", "đọc trang quá giờ")
		}
		if err != nil {
			if r, err = legacySnapshot(ctx, c); err != nil {
				sc.refs = nil
				return r, err
			}
			r.Degraded = true
			tbl = &refTable{PageID: c.PageID, Legacy: true}
			tbl.MainFrame, tbl.MainLoader, _ = frameLoader(ctx, c, "", "")
			if ctx.Err() != nil {
				return SnapshotResult{}, rpcErr("TIMEOUT", "đọc trang quá giờ")
			}
		}
		sc.refs = tbl
		pages, _ := Pages(ctx, sc.CDPPort)
		for i, t := range pages {
			r.Tabs = append(r.Tabs, Tab{ID: t.ID, Title: t.Title, URL: t.URL, Active: i == 0})
		}
		r.Note = note
		return r, nil
	})
}

func click(ctx context.Context, c *CDP, x, y float64) error {
	for _, t := range []string{"mousePressed", "mouseReleased"} {
		if err := c.Call(ctx, "Input.dispatchMouseEvent", map[string]any{"type": t, "x": x, "y": y, "button": "left", "clickCount": 1}, nil); err != nil {
			return err
		}
	}
	return nil
}

var keyCodes = map[string]int{"Enter": 13, "Tab": 9, "Escape": 27, "Backspace": 8, "ArrowDown": 40, "ArrowUp": 38, "ArrowLeft": 37, "ArrowRight": 39, "PageDown": 34, "PageUp": 33, "Space": 32}

func pressKey(ctx context.Context, c *CDP, key string) error {
	code, ok := keyCodes[key]
	if !ok {
		return rpcErr("BAD_PARAMS", "phím không hỗ trợ: "+key)
	}
	text := ""
	if key == "Enter" {
		text = "\r"
	}
	for _, t := range []string{"keyDown", "keyUp"} {
		params := map[string]any{"type": t, "key": key, "windowsVirtualKeyCode": code}
		if t == "keyDown" && text != "" {
			params["text"] = text
		}
		if err := c.Call(ctx, "Input.dispatchKeyEvent", params, nil); err != nil {
			return err
		}
	}
	return nil
}

func Act(ctx context.Context, s *Screens, p ActParams) (PageInfo, error) {
	return withPage(ctx, s, p.BotID, func(sc *Screen, c *CDP) (PageInfo, error) {
		needRef := func() (refHit, error) {
			if p.Ref == "" {
				return nil, rpcErr("BAD_PARAMS", "thiếu ref")
			}
			return resolveRef(ctx, c, sc.refs, p.Ref)
		}
		switch p.Action {
		case "click":
			h, err := needRef()
			if err != nil {
				return PageInfo{}, err
			}
			x, y, err := h.center(ctx)
			if err != nil {
				return PageInfo{}, err
			}
			if err := click(ctx, c, x, y); err != nil {
				return PageInfo{}, err
			}
		case "type":
			h, err := needRef()
			if err != nil {
				return PageInfo{}, err
			}
			if err := h.clearForTyping(ctx); err != nil {
				return PageInfo{}, err
			}
			if err := c.Call(ctx, "Input.insertText", map[string]string{"text": p.Text}, nil); err != nil {
				return PageInfo{}, err
			}
		case "fill":
			// Điền thẳng giá trị vào chính nút (không qua bàn phím): dùng cho fill_secret, không có khe trang chuyển giữa lúc tìm và lúc gõ.
			h, err := needRef()
			if err != nil {
				return PageInfo{}, err
			}
			if err := h.fill(ctx, p.Text); err != nil {
				return PageInfo{}, err
			}
		case "select":
			h, err := needRef()
			if err != nil {
				return PageInfo{}, err
			}
			ok, err := h.selectOption(ctx, p.Text)
			if err != nil {
				return PageInfo{}, err
			}
			if !ok {
				return PageInfo{}, rpcErr("NOT_FOUND", "không có lựa chọn "+p.Text)
			}
		case "press":
			if err := pressKey(ctx, c, p.Key); err != nil {
				return PageInfo{}, err
			}
		case "scroll":
			dy := 500
			if p.Text == "up" {
				dy = -500
			}
			if err := eval(ctx, c, fmt.Sprintf("window.scrollBy(0, %d)", dy), nil); err != nil {
				return PageInfo{}, err
			}
		case "back":
			if err := eval(ctx, c, "history.back()", nil); err != nil {
				return PageInfo{}, err
			}
		case "tab":
			req, _ := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/json/activate/%s", sc.CDPPort, p.TabID), nil)
			r, err := http.DefaultClient.Do(req)
			if err != nil {
				return PageInfo{}, rpcErr("INTERNAL", err.Error())
			}
			r.Body.Close()
			if r.StatusCode != 200 {
				return PageInfo{}, rpcErr("NOT_FOUND", "không có tab "+p.TabID)
			}
		default:
			return PageInfo{}, rpcErr("BAD_PARAMS", "action phải là click, type, fill, select, press, scroll, back hoặc tab")
		}
		time.Sleep(300 * time.Millisecond)
		info := pageInfo(ctx, c)
		info.Note = limitTabs(ctx, sc.CDPPort)
		return info, nil
	})
}
