package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

const (
	screenW    = 1024
	screenH    = 640
	maxActions = 24
)

type CaptureResult struct {
	JPEG   string `json:"jpeg"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Same   bool   `json:"same"`
}

type CaptureParams struct {
	BotID string `json:"botId"`
	Force bool   `json:"force"` // luôn trả ảnh, kể cả khi khung không đổi
	Mark  *struct {
		X int `json:"x"`
		Y int `json:"y"`
	} `json:"mark"` // vẽ vòng chỉ tay; ảnh có mark không làm mốc chống trùng
}

// Capture chụp toàn màn của bot; trả same=true khi khung không đổi so với lần chụp trước (trừ khi force).
func Capture(ctx context.Context, s *Screens, p CaptureParams) (CaptureResult, error) {
	sc, err := s.Open(ctx, p.BotID)
	if err != nil {
		return CaptureResult{}, err
	}
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if sc.Headless {
		return captureHeadless(ctx, sc, p)
	}
	cmd := exec.CommandContext(ctx, "import", "-display", fmt.Sprintf(":%d", sc.Display), "-window", "root", "-depth", "8", "ppm:-")
	out, err := cmd.Output()
	if err != nil {
		return CaptureResult{}, rpcErr("INTERNAL", "chụp màn hình: "+err.Error())
	}
	rgb, w, h, err := decodePPM(bytes.NewReader(out))
	if err != nil {
		return CaptureResult{}, rpcErr("INTERNAL", "chụp màn hình: "+err.Error())
	}
	if p.Mark != nil {
		j, err := encodeJPEGMarked(rgb, w, h, p.Mark.X, p.Mark.Y)
		if err != nil {
			return CaptureResult{}, rpcErr("INTERNAL", err.Error())
		}
		return CaptureResult{JPEG: base64.StdEncoding.EncodeToString(j), Width: w, Height: h}, nil
	}
	grid := frameGrid(rgb, w, h)
	if sameFrame(grid, sc.lastGrid) && !p.Force {
		return CaptureResult{Width: w, Height: h, Same: true}, nil
	}
	j, err := encodeJPEG(rgb, w, h)
	if err != nil {
		return CaptureResult{}, rpcErr("INTERNAL", err.Error())
	}
	sc.lastGrid = grid
	return CaptureResult{JPEG: base64.StdEncoding.EncodeToString(j), Width: w, Height: h}, nil
}

type InputAction struct {
	Type string `json:"type"`
	X    *int   `json:"x"`
	Y    *int   `json:"y"`
	X2   *int   `json:"x2"`
	Y2   *int   `json:"y2"`
	Text string `json:"text"`
	Key  string `json:"key"`
	DY   int    `json:"dy"`
	MS   int    `json:"ms"`
}

type InputParams struct {
	BotID   string        `json:"botId"`
	Actions []InputAction `json:"actions"`
}

func point(x, y *int) ([]string, error) {
	if x == nil || y == nil || *x < 0 || *y < 0 || *x >= screenW || *y >= screenH {
		return nil, rpcErr("BAD_PARAMS", fmt.Sprintf("toạ độ phải nằm trong %d×%d", screenW, screenH))
	}
	return []string{"mousemove", strconv.Itoa(*x), strconv.Itoa(*y)}, nil
}

// xdoArgs đổi một thao tác thành tham số xdotool; nil nghĩa là thao tác chờ.
func xdoArgs(a InputAction) ([]string, error) {
	switch a.Type {
	case "click", "double_click", "right_click", "move":
		mv, err := point(a.X, a.Y)
		if err != nil {
			return nil, err
		}
		switch a.Type {
		case "click":
			return append(mv, "click", "1"), nil
		case "double_click":
			return append(mv, "click", "--repeat", "2", "1"), nil
		case "right_click":
			return append(mv, "click", "3"), nil
		}
		return mv, nil
	case "drag":
		from, err := point(a.X, a.Y)
		if err != nil {
			return nil, err
		}
		to, err := point(a.X2, a.Y2)
		if err != nil {
			return nil, err
		}
		return append(append(append(from, "mousedown", "1"), to...), "mouseup", "1"), nil
	case "type":
		return []string{"type", "--delay", "8", "--", a.Text}, nil
	case "key":
		if a.Key == "" {
			return nil, rpcErr("BAD_PARAMS", "thiếu key")
		}
		return []string{"key", "--", a.Key}, nil
	case "scroll":
		btn, n := "5", a.DY
		if n < 0 {
			btn, n = "4", -n
		}
		if n == 0 {
			n = 3
		}
		return []string{"click", "--repeat", strconv.Itoa(min(n, 20)), btn}, nil
	case "wait":
		return nil, nil
	}
	return nil, rpcErr("BAD_PARAMS", "thao tác không hỗ trợ: "+a.Type)
}

func Input(ctx context.Context, s *Screens, p InputParams) (map[string]int, error) {
	if len(p.Actions) == 0 || len(p.Actions) > maxActions {
		return nil, rpcErr("BAD_PARAMS", fmt.Sprintf("cần từ 1 tới %d thao tác", maxActions))
	}
	all := make([][]string, len(p.Actions))
	for i, a := range p.Actions { // kiểm hết trước khi làm, để không dừng giữa chừng vì tham số sai
		args, err := xdoArgs(a)
		if err != nil {
			return nil, err
		}
		all[i] = args
	}
	sc, err := s.Open(ctx, p.BotID)
	if err != nil {
		return nil, err
	}
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if sc.Headless {
		n, err := inputHeadless(ctx, sc, p.Actions)
		if err != nil {
			return map[string]int{"done": n}, err
		}
		time.Sleep(200 * time.Millisecond)
		return map[string]int{"done": n}, nil
	}
	for i, args := range all {
		if args == nil {
			time.Sleep(time.Duration(min(max(p.Actions[i].MS, 0), 5000)) * time.Millisecond)
			continue
		}
		cmd := exec.CommandContext(ctx, "xdotool", args...)
		cmd.Env = sc.env()
		if out, err := cmd.CombinedOutput(); err != nil {
			return map[string]int{"done": i}, rpcErr("INTERNAL", fmt.Sprintf("thao tác %d: %v %s", i+1, err, out))
		}
	}
	time.Sleep(400 * time.Millisecond) // cho màn kịp vẽ lại trước khi chụp
	return map[string]int{"done": len(all)}, nil
}

type LaunchParams struct {
	BotID string `json:"botId"`
	Path  string `json:"path"`
	App   string `json:"app"`
}

var apps = map[string][]string{"chromium": {"chromium"}, "terminal": {"xterm"}, "xterm": {"xterm"}, "libreoffice": {"libreoffice"}, "gimp": {"gimp"}}

func Launch(ctx context.Context, s *Screens, root string, p LaunchParams) (map[string]int, error) {
	if s.headless {
		return nil, rpcErr("BAD_PARAMS", "máy này không có màn hình để mở ứng dụng")
	}
	var argv []string
	switch {
	case p.Path != "":
		abs, err := Resolve(root, p.Path)
		if err != nil {
			return nil, err
		}
		argv = []string{"xdg-open", abs}
	case p.App != "":
		a, ok := apps[p.App]
		if !ok {
			return nil, rpcErr("BAD_PARAMS", "app không có trong danh sách: chromium, terminal, libreoffice, gimp")
		}
		if _, err := exec.LookPath(a[0]); err != nil {
			return nil, rpcErr("NOT_FOUND", "máy chưa cài "+p.App)
		}
		argv = a
	default:
		return nil, rpcErr("BAD_PARAMS", "cần path hoặc app")
	}
	sc, err := s.Open(ctx, p.BotID)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env = sc.env()
	cmd.Dir = filepath.Clean(root)
	if err := cmd.Start(); err != nil {
		return nil, rpcErr("INTERNAL", err.Error())
	}
	go func() { _ = cmd.Wait() }()
	return map[string]int{"pid": cmd.Process.Pid}, nil
}
