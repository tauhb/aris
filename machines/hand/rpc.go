package main

import (
	"context"
	"encoding/json"
	"strings"
)

func decode[T any](params json.RawMessage) (T, error) {
	var p T
	if len(params) == 0 {
		return p, nil
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return p, rpcErr("BAD_PARAMS", err.Error())
	}
	return p, nil
}

// dispatch chọn hàm theo method; danh sách method khớp bảng trong file tổng GĐ 2.
func dispatch(ctx context.Context, root string, pol *Policy, method string, params json.RawMessage) (any, error) {
	// Dạy việc cần người xem trực tiếp màn hình: chỉ máy sandbox (policy nil), máy ngoài chạy headless.
	if strings.HasPrefix(method, "teach.") && pol != nil {
		return nil, rpcErr("BAD_PARAMS", "dạy việc chỉ có trên máy sandbox")
	}
	if pol == nil {
		pol = &Policy{Unrestricted: true}
	}
	if err := guard(root, pol, method, params); err != nil {
		return nil, err
	}
	// Thao tác trên màn tính là "đang dùng" cả lúc bắt đầu lẫn lúc xong.
	if strings.HasPrefix(method, "screen.") || strings.HasPrefix(method, "input.") || strings.HasPrefix(method, "browser.") {
		if p, err := decode[BotParams](params); err == nil && p.BotID != "" {
			screensFor(root).Touch(p.BotID)
			defer screensFor(root).Touch(p.BotID)
		}
	}
	switch method {
	case "agent.detect":
		return agentDetect(ctx, pol), nil
	case "screen.list":
		return map[string]any{"screens": screensFor(root).List()}, nil
	case "machine.stats":
		st := readCgroup(cgroupDir())
		st.ChromiumSandbox = SandboxUsable()
		return st, nil
	case "shell.exec":
		p, err := decode[ShellParams](params)
		if err != nil {
			return nil, err
		}
		return Exec(ctx, root, p)
	case "fs.list":
		p, err := decode[ListParams](params)
		if err != nil {
			return nil, err
		}
		res, err := List(root, p)
		if err == nil {
			res.Entries = filterEntries(root, pol, res.Entries)
		}
		return res, err
	case "fs.read":
		p, err := decode[ReadParams](params)
		if err != nil {
			return nil, err
		}
		return Read(root, p)
	case "fs.resolve":
		// Đường thật (đã giải symlink) để aris so luật thư mục khi duyệt.
		p, err := decode[ReadParams](params)
		if err != nil {
			return nil, err
		}
		abs, err := Resolve(root, p.Path)
		if err != nil {
			return nil, err
		}
		return ResolveResult{Path: abs}, nil
	case "fs.write":
		p, err := decode[WriteParams](params)
		if err != nil {
			return nil, err
		}
		return Write(root, p)
	case "fs.writeChunk":
		p, err := decode[WriteChunkParams](params)
		if err != nil {
			return nil, err
		}
		return WriteChunk(root, p)
	case "fs.search":
		p, err := decode[SearchParams](params)
		if err != nil {
			return nil, err
		}
		res, err := Search(ctx, root, p)
		if err == nil {
			res.Matches = filterMatches(root, pol, res.Matches)
		}
		return res, err
	case "screen.open":
		p, err := decode[BotParams](params)
		if err != nil {
			return nil, err
		}
		sc, err := screensFor(root).Open(ctx, p.BotID)
		if err != nil {
			return nil, err
		}
		if sc.Headless {
			return map[string]any{"display": 0, "headless": true}, nil
		}
		return map[string]int{"display": sc.Display, "vncPort": 5900 + sc.Display}, nil
	case "screen.close":
		p, err := decode[BotParams](params)
		if err != nil {
			return nil, err
		}
		screensFor(root).Close(p.BotID)
		return map[string]any{}, nil
	case "screen.capture":
		p, err := decode[CaptureParams](params)
		if err != nil {
			return nil, err
		}
		return Capture(ctx, screensFor(root), p)
	case "screen.launch":
		p, err := decode[LaunchParams](params)
		if err != nil {
			return nil, err
		}
		return Launch(ctx, screensFor(root), root, p)
	case "input.act":
		p, err := decode[InputParams](params)
		if err != nil {
			return nil, err
		}
		return Input(ctx, screensFor(root), p)
	case "browser.navigate":
		p, err := decode[NavParams](params)
		if err != nil {
			return nil, err
		}
		return Navigate(ctx, screensFor(root), p)
	case "browser.snapshot":
		p, err := decode[BotParams](params)
		if err != nil {
			return nil, err
		}
		return Snapshot(ctx, screensFor(root), p)
	case "browser.act":
		p, err := decode[ActParams](params)
		if err != nil {
			return nil, err
		}
		return Act(ctx, screensFor(root), p)
	case "teach.start", "teach.drain", "teach.stop":
		p, err := decode[BotParams](params)
		if err != nil {
			return nil, err
		}
		switch method {
		case "teach.start":
			return TeachStart(ctx, screensFor(root), p)
		case "teach.drain":
			return TeachDrain(ctx, screensFor(root), p)
		}
		return TeachStop(ctx, screensFor(root), p)
	}
	return nil, rpcErr("BAD_PARAMS", "không có method "+method)
}
