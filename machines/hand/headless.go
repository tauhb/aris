package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"image/jpeg"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// findChrome tìm Chrome/Chromium cài sẵn trên máy ngoài; rỗng khi không có.
func findChrome() string {
	if p := os.Getenv("ARIS_CHROME"); p != "" {
		return p
	}
	if runtime.GOOS == "darwin" {
		home, _ := os.UserHomeDir()
		for _, base := range []string{"/Applications", filepath.Join(home, "Applications")} {
			for _, app := range []string{"Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium"} {
				p := filepath.Join(base, app)
				if st, err := os.Stat(p); err == nil && !st.IsDir() {
					return p
				}
			}
		}
		return ""
	}
	for _, n := range []string{"google-chrome", "chromium", "chromium-browser"} {
		if p, err := exec.LookPath(n); err == nil {
			return p
		}
	}
	return ""
}

// freePort xin một cổng TCP trống trên 127.0.0.1 cho CDP.
func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

// openHeadless mở Chrome headless với profile riêng <root>/.aris-browser/<botId>; không bao giờ dùng profile thật.
// Gọi khi đã giữ s.mu.
func (s *Screens) openHeadless(ctx context.Context, botID string) (*Screen, error) {
	bin := findChrome()
	if bin == "" {
		return nil, rpcErr("NOT_FOUND", "máy chưa cài Google Chrome hoặc Chromium")
	}
	port, err := freePort()
	if err != nil {
		return nil, rpcErr("INTERNAL", err.Error())
	}
	sc := &Screen{BotID: botID, Display: 0, CDPPort: port, Headless: true}
	profile := filepath.Join(s.root, ".aris-browser", botID)
	if err := os.MkdirAll(profile, 0o700); err != nil {
		return nil, rpcErr("INTERNAL", err.Error())
	}
	_ = os.Remove(filepath.Join(profile, "SingletonLock"))
	markCleanExit(profile)
	// macOS có sandbox riêng của Chrome; Linux thử sandbox rồi lùi về --no-sandbox như máy sandbox.
	sandbox := runtime.GOOS == "darwin" || SandboxUsable()
	if err := s.startChromium(sc, bin, profile, sandbox, []string{"--headless=new", "--no-default-browser-check", "--hide-scrollbars", "--mute-audio"}); err != nil {
		sc.kill()
		return nil, err
	}
	if err := waitHTTP(ctx, fmt.Sprintf("http://127.0.0.1:%d/json/version", port), 15*time.Second); err != nil {
		sc.kill()
		return nil, err
	}
	sc.touch()
	return sc, nil
}

// captureHeadless chụp tab đang mở bằng Page.captureScreenshot (JPEG chất lượng 70). Gọi khi đã giữ sc.mu.
func captureHeadless(ctx context.Context, sc *Screen, p CaptureParams) (CaptureResult, error) {
	c, err := DialCDP(ctx, sc.CDPPort)
	if err != nil {
		return CaptureResult{}, err
	}
	defer c.Close()
	var r struct {
		Data string `json:"data"`
	}
	if err := c.Call(ctx, "Page.captureScreenshot", map[string]any{"format": "jpeg", "quality": 70}, &r); err != nil {
		return CaptureResult{}, err
	}
	j, err := base64.StdEncoding.DecodeString(r.Data)
	if err != nil {
		return CaptureResult{}, rpcErr("INTERNAL", "chụp màn hình: "+err.Error())
	}
	img, err := jpeg.Decode(bytes.NewReader(j))
	if err != nil {
		return CaptureResult{}, rpcErr("INTERNAL", "chụp màn hình: "+err.Error())
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	rgb := make([]byte, 0, w*h*3)
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			cr, cg, cb, _ := img.At(x, y).RGBA()
			rgb = append(rgb, byte(cr>>8), byte(cg>>8), byte(cb>>8))
		}
	}
	if p.Mark != nil {
		m, err := encodeJPEGMarked(rgb, w, h, p.Mark.X, p.Mark.Y)
		if err != nil {
			return CaptureResult{}, rpcErr("INTERNAL", err.Error())
		}
		return CaptureResult{JPEG: base64.StdEncoding.EncodeToString(m), Width: w, Height: h}, nil
	}
	grid := frameGrid(rgb, w, h)
	if sameFrame(grid, sc.lastGrid) && !p.Force {
		return CaptureResult{Width: w, Height: h, Same: true}, nil
	}
	sc.lastGrid = grid
	return CaptureResult{JPEG: r.Data, Width: w, Height: h}, nil
}

type cdpKey struct {
	key, code string
	vk        int
	text      string
}

// keysyms đổi tên phím kiểu xdotool sang phím CDP.
var keysyms = map[string]cdpKey{
	"return": {"Enter", "Enter", 13, "\r"}, "enter": {"Enter", "Enter", 13, "\r"}, "tab": {"Tab", "Tab", 9, ""},
	"escape": {"Escape", "Escape", 27, ""}, "esc": {"Escape", "Escape", 27, ""}, "backspace": {"Backspace", "Backspace", 8, ""},
	"delete": {"Delete", "Delete", 46, ""}, "space": {" ", "Space", 32, " "}, "up": {"ArrowUp", "ArrowUp", 38, ""},
	"down": {"ArrowDown", "ArrowDown", 40, ""}, "left": {"ArrowLeft", "ArrowLeft", 37, ""}, "right": {"ArrowRight", "ArrowRight", 39, ""},
	"page_up": {"PageUp", "PageUp", 33, ""}, "prior": {"PageUp", "PageUp", 33, ""}, "page_down": {"PageDown", "PageDown", 34, ""},
	"next": {"PageDown", "PageDown", 34, ""}, "home": {"Home", "Home", 36, ""}, "end": {"End", "End", 35, ""},
}

// parseKey đọc tổ hợp kiểu xdotool ("ctrl+a", "Return") thành phím CDP và bitmask modifier.
func parseKey(combo string) (cdpKey, int, error) {
	parts := strings.Split(combo, "+")
	mods := 0
	for _, m := range parts[:len(parts)-1] {
		switch strings.ToLower(m) {
		case "alt":
			mods |= 1
		case "ctrl", "control":
			mods |= 2
		case "super", "meta", "cmd":
			mods |= 4
		case "shift":
			mods |= 8
		default:
			return cdpKey{}, 0, rpcErr("BAD_PARAMS", "modifier không hỗ trợ: "+m)
		}
	}
	last := parts[len(parts)-1]
	if k, ok := keysyms[strings.ToLower(last)]; ok {
		return k, mods, nil
	}
	if r := []rune(last); len(r) == 1 {
		up := strings.ToUpper(last)
		k := cdpKey{key: last, vk: int([]rune(up)[0]), text: last}
		if up >= "A" && up <= "Z" {
			k.code = "Key" + up
		}
		if mods&(2|4) != 0 {
			k.text = ""
		}
		return k, mods, nil
	}
	if strings.HasPrefix(strings.ToLower(last), "f") {
		if n, err := strconv.Atoi(last[1:]); err == nil && n >= 1 && n <= 12 {
			return cdpKey{key: "F" + last[1:], code: "F" + last[1:], vk: 111 + n}, mods, nil
		}
	}
	return cdpKey{}, 0, rpcErr("BAD_PARAMS", "phím không hỗ trợ: "+last)
}

// inputHeadless làm các thao tác bằng Input.dispatch* của CDP thay cho xdotool. Gọi khi đã giữ sc.mu.
func inputHeadless(ctx context.Context, sc *Screen, acts []InputAction) (int, error) {
	c, err := DialCDP(ctx, sc.CDPPort)
	if err != nil {
		return 0, err
	}
	defer c.Close()
	mouse := func(typ string, x, y int, button string, count int) error {
		return c.Call(ctx, "Input.dispatchMouseEvent", map[string]any{"type": typ, "x": x, "y": y, "button": button, "clickCount": count}, nil)
	}
	clickAt := func(x, y int, button string, count int) error {
		if err := mouse("mouseMoved", x, y, "none", 0); err != nil {
			return err
		}
		for i := 1; i <= count; i++ {
			if err := mouse("mousePressed", x, y, button, i); err != nil {
				return err
			}
			if err := mouse("mouseReleased", x, y, button, i); err != nil {
				return err
			}
		}
		return nil
	}
	lastX, lastY := screenW/2, screenH/2
	for i, a := range acts {
		var err error
		switch a.Type {
		case "click":
			err = clickAt(*a.X, *a.Y, "left", 1)
		case "double_click":
			err = clickAt(*a.X, *a.Y, "left", 2)
		case "right_click":
			err = clickAt(*a.X, *a.Y, "right", 1)
		case "move":
			err = mouse("mouseMoved", *a.X, *a.Y, "none", 0)
		case "drag":
			if err = mouse("mouseMoved", *a.X, *a.Y, "none", 0); err == nil {
				if err = mouse("mousePressed", *a.X, *a.Y, "left", 1); err == nil {
					if err = mouse("mouseMoved", *a.X2, *a.Y2, "left", 0); err == nil {
						err = mouse("mouseReleased", *a.X2, *a.Y2, "left", 1)
					}
				}
			}
		case "type":
			err = c.Call(ctx, "Input.insertText", map[string]string{"text": a.Text}, nil)
		case "key":
			var k cdpKey
			var mods int
			if k, mods, err = parseKey(a.Key); err == nil {
				for _, t := range []string{"keyDown", "keyUp"} {
					ev := map[string]any{"type": t, "key": k.key, "code": k.code, "windowsVirtualKeyCode": k.vk, "modifiers": mods}
					if t == "keyDown" && k.text != "" {
						ev["text"] = k.text
					}
					if err = c.Call(ctx, "Input.dispatchKeyEvent", ev, nil); err != nil {
						break
					}
				}
			}
		case "scroll":
			n := a.DY
			if n == 0 {
				n = 3
			}
			err = c.Call(ctx, "Input.dispatchMouseEvent", map[string]any{"type": "mouseWheel", "x": lastX, "y": lastY, "deltaX": 0, "deltaY": n * 100}, nil)
		case "wait":
			time.Sleep(time.Duration(min(max(a.MS, 0), 5000)) * time.Millisecond)
		}
		if err != nil {
			return i, rpcErr("INTERNAL", fmt.Sprintf("thao tác %d: %v", i+1, err))
		}
		if a.X != nil && a.Y != nil {
			lastX, lastY = *a.X, *a.Y
		}
	}
	return len(acts), nil
}
