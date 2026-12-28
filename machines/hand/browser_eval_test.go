//go:build eval

package main

// Eval đọc trang trên model thật (DeepSeek), tốn tiền, không chạy trong CI. Key chỉ qua biến môi trường DEEPSEEK_API_KEY.
// Chạy: cd machines/hand && go test -tags eval -run TestEvalBrowserSnapshot -count=1 -v -timeout 30m .

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

type evalCase struct{ page, goal, want string }

var evalCases = []evalCase{
	{"plain.html", "Gõ An vào ô Tên rồi bấm Gửi.", "da bam An"},
	{"shadow-open.html", "Bấm nút Lưu nháp.", "da luu"},
	{"shadow-closed.html", "Bấm nút Xoá giỏ.", "da xoa"},
	{"shadow-nested.html", "Bấm nút Gửi đơn.", "da gui"},
	{"iframe-same.html", "Điền tên khách là An rồi bấm Đặt hàng.", "dat hang An"},
	{"iframe-cross.html", "Điền tên khách là An rồi bấm Đặt hàng.", "dat hang An"},
	{"iframe-nested.html", "Điền tên khách là An rồi bấm Đặt hàng.", "dat hang An"},
	{"shadow-in-iframe.html", "Bấm nút Xác nhận.", "da xac nhan"},
}

type evalResult struct{ steps, in, out int }

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

var evalTools = []map[string]any{
	{"type": "function", "function": map[string]any{"name": "browser_snapshot", "description": "Đọc lại trang đang mở: phần tử có ref, chữ trên trang.",
		"parameters": map[string]any{"type": "object", "properties": map[string]any{}}}},
	{"type": "function", "function": map[string]any{"name": "browser_act", "description": "Thao tác theo ref lấy từ snapshot. action: click, type (text), select (text), press (key).",
		"parameters": map[string]any{"type": "object", "required": []string{"action"}, "properties": map[string]any{
			"action": map[string]any{"type": "string", "enum": []string{"click", "type", "select", "press"}},
			"ref":    map[string]any{"type": "string"}, "text": map[string]any{"type": "string"}, "key": map[string]any{"type": "string"}}}}},
}

// runEvalCase cho model tự gọi browser_snapshot/browser_act tối đa 8 lượt; đếm số lần gọi tool và token.
func runEvalCase(ctx context.Context, s *Screens, base, model, key string, c evalCase) (evalResult, error) {
	var res evalResult
	msgs := []map[string]any{
		{"role": "system", "content": "Bạn điều khiển một trình duyệt đã mở sẵn trang cần làm. Gọi browser_snapshot để xem trang, browser_act để thao tác theo ref. Xong việc thì trả lời ngắn, không gọi tool nữa."},
		{"role": "user", "content": c.goal},
	}
	for turn := 0; turn < 8; turn++ {
		body, _ := json.Marshal(map[string]any{"model": model, "messages": msgs, "tools": evalTools, "max_tokens": 1024, "thinking": map[string]string{"type": "disabled"}})
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSuffix(base, "/")+"/chat/completions", bytes.NewReader(body))
		req.Header.Set("content-type", "application/json")
		req.Header.Set("authorization", "Bearer "+key)
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			return res, err
		}
		var j struct {
			Choices []struct {
				Message map[string]any `json:"message"`
			} `json:"choices"`
			Usage struct {
				Prompt     int `json:"prompt_tokens"`
				Completion int `json:"completion_tokens"`
			} `json:"usage"`
		}
		err = json.NewDecoder(r.Body).Decode(&j)
		r.Body.Close()
		if err != nil || r.StatusCode != 200 || len(j.Choices) == 0 {
			return res, fmt.Errorf("model trả %d", r.StatusCode)
		}
		res.in += j.Usage.Prompt
		res.out += j.Usage.Completion
		m := j.Choices[0].Message
		msgs = append(msgs, m)
		calls, _ := m["tool_calls"].([]any)
		if len(calls) == 0 {
			return res, nil
		}
		for _, x := range calls {
			call, _ := x.(map[string]any)
			fn, _ := call["function"].(map[string]any)
			name, _ := fn["name"].(string)
			argText, _ := fn["arguments"].(string)
			var args ActParams
			_ = json.Unmarshal([]byte(argText), &args)
			args.BotID = "b"
			res.steps++
			var out any
			var err error
			if name == "browser_snapshot" {
				var snap SnapshotResult
				snap, err = Snapshot(ctx, s, BotParams{BotID: "b"})
				snap.Tabs = nil
				out = snap
			} else {
				out, err = Act(ctx, s, args)
			}
			content := ""
			if err != nil {
				content = err.Error()
			} else {
				b, _ := json.Marshal(out)
				content = string(b)
			}
			msgs = append(msgs, map[string]any{"role": "tool", "tool_call_id": call["id"], "content": content})
		}
	}
	return res, nil
}

func titleNow(ctx context.Context, s *Screens) string {
	time.Sleep(500 * time.Millisecond)
	info, _ := withPage(ctx, s, "b", func(_ *Screen, c *CDP) (PageInfo, error) { return pageInfo(ctx, c), nil })
	return info.Title
}

func TestEvalBrowserSnapshot(t *testing.T) {
	key := os.Getenv("DEEPSEEK_API_KEY")
	if key == "" {
		t.Skip("thiếu DEEPSEEK_API_KEY")
	}
	needChrome(t)
	base, model := envOr("ARIS_EVAL_BASE_URL", "https://api.deepseek.com/v1"), envOr("ARIS_EVAL_MODEL", "deepseek-flash")
	a, _ := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	defer forceLegacy.Store(false)
	ctx := context.Background()
	fmt.Printf("Model: %s\n\n| Trang | Cách | Đạt | Số bước | Token vào | Token ra |\n|---|---|---|---|---|---|\n", model)
	for _, mode := range []string{"cũ", "mới"} {
		forceLegacy.Store(mode == "cũ")
		pass, steps, in, out := 0, 0, 0, 0
		for _, c := range evalCases {
			openPage(t, s, a+"/"+c.page)
			res, err := runEvalCase(ctx, s, base, model, key, c)
			ok := err == nil && titleNow(ctx, s) == c.want
			if ok {
				pass++
			}
			steps, in, out = steps+res.steps, in+res.in, out+res.out
			fmt.Printf("| %s | %s | %v | %d | %d | %d |\n", c.page, mode, ok, res.steps, res.in, res.out)
		}
		fmt.Printf("| **Tổng** | %s | %d/%d | %d | %d | %d |\n", mode, pass, len(evalCases), steps, in, out)
	}
}
