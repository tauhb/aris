package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// HandFile là ~/.config/aris/hand.json: danh tính của máy ngoài sau khi ghép đôi.
type HandFile struct {
	URL       string `json:"url"`
	MachineID string `json:"machineId"`
	Token     string `json:"token"`
	HubURL    string `json:"hubUrl"`
	Target    string `json:"target"`
	SpaceName string `json:"spaceName,omitempty"`
	Name      string `json:"name,omitempty"`
	Root      string `json:"root,omitempty"`
}

type stateFile struct {
	State string `json:"state"`
	PID   int    `json:"pid"`
	At    string `json:"at"`
}

func handPath() string   { return filepath.Join(configDir(), "hand.json") }
func policyPath() string { return filepath.Join(configDir(), "policy.json") }
func pidPath() string    { return filepath.Join(configDir(), "hand.pid") }
func statePath() string  { return filepath.Join(configDir(), "hand.state") }

func readHandFile() (HandFile, error) {
	var hf HandFile
	b, err := os.ReadFile(handPath())
	if err != nil {
		return hf, errors.New("máy chưa ghép đôi, chạy: aris-hand pair <url> <mã>")
	}
	if err := json.Unmarshal(b, &hf); err != nil {
		return hf, errors.New("hand.json hỏng: " + err.Error())
	}
	return hf, nil
}

// writePrivate ghi tệp quyền 0600 qua tệp tạm rồi đổi tên, để không lúc nào tệp đọc được bởi người khác.
func writePrivate(path string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// hubFromURL đổi https://host thành wss://host/hand khi server không trả hubUrl.
func hubFromURL(u string) string {
	u = strings.TrimRight(u, "/")
	switch {
	case strings.HasPrefix(u, "https://"):
		u = "wss://" + u[len("https://"):]
	case strings.HasPrefix(u, "http://"):
		u = "ws://" + u[len("http://"):]
	}
	return u + "/hand"
}

func cmdPair(ctx context.Context, args []string, out io.Writer) error {
	if len(args) < 2 {
		return errors.New("cách dùng: aris-hand pair <url> <mã> [--name <tên>] [--root <thư mục>]")
	}
	base, code := strings.TrimRight(args[0], "/"), strings.ToUpper(strings.ReplaceAll(args[1], "-", ""))
	fl := flag.NewFlagSet("pair", flag.ContinueOnError)
	fl.SetOutput(io.Discard)
	host, _ := os.Hostname()
	name := fl.String("name", host, "tên máy")
	root := fl.String("root", "", "thư mục làm việc")
	if err := fl.Parse(args[2:]); err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]string{"code": code, "name": *name, "os": runtime.GOOS, "arch": runtime.GOARCH, "hostname": host})
	rctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(rctx, http.MethodPost, base+"/api/hand/pair", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("không gọi được %s: %w", base, err)
	}
	defer res.Body.Close()
	var r struct {
		MachineID string `json:"machineId"`
		Token     string `json:"token"`
		HubURL    string `json:"hubUrl"`
		Target    string `json:"target"`
		SpaceName string `json:"spaceName"`
		Error     string `json:"error"`
	}
	_ = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&r)
	if res.StatusCode != http.StatusOK || r.MachineID == "" || r.Token == "" {
		msg := r.Error
		if msg == "" {
			msg = res.Status
		}
		return errors.New("ghép đôi thất bại: " + msg)
	}
	if r.HubURL == "" {
		r.HubURL = hubFromURL(base)
	}
	if r.Target != "remote" {
		r.Target = "device"
	}
	hf := HandFile{URL: base, MachineID: r.MachineID, Token: r.Token, HubURL: r.HubURL, Target: r.Target, SpaceName: r.SpaceName, Name: *name}
	if *root != "" {
		abs, err := filepath.Abs(expandHome(*root))
		if err != nil {
			return err
		}
		hf.Root = abs
	}
	b, _ := json.MarshalIndent(hf, "", "  ")
	if err := writePrivate(handPath(), b); err != nil {
		return err
	}
	space := r.SpaceName
	if space == "" {
		space = "aris"
	}
	fmt.Fprintf(out, "Đã ghép đôi với %s. Chạy: aris-hand run\n", space)
	return nil
}

func loadPolicyFor(hf HandFile) (Policy, error) {
	def := defaultRoot(hf.Target)
	if hf.Root != "" {
		def = hf.Root
	}
	return loadPolicy(policyPath(), def)
}

func alive(pid int) bool { return pid > 0 && syscall.Kill(pid, 0) == nil }

func readPID() int {
	b, err := os.ReadFile(pidPath())
	if err != nil {
		return 0
	}
	n, _ := strconv.Atoi(strings.TrimSpace(string(b)))
	return n
}

func writeState(s string) {
	b, _ := json.Marshal(stateFile{State: s, PID: os.Getpid(), At: time.Now().Format(time.RFC3339)})
	_ = writePrivate(statePath(), b)
}

// externalCaps là caps của máy ngoài: không có screen/stream VNC, có browser-headless khi tìm thấy Chrome.
func externalCaps(hf HandFile, pol Policy) []string {
	caps := []string{"shell", "fs", "fs.chunk", "target:" + hf.Target}
	if pol.AllowBrowser && findChrome() != "" {
		caps = append(caps, "browser-headless")
	}
	return caps
}

// helloExtra gửi kèm hello: tóm tắt chính sách và root thật (đã giải symlink) để aris chuẩn hoá đường dẫn khi duyệt.
func helloExtra(pol Policy) map[string]any {
	root := pol.Root
	if r, err := filepath.EvalSymlinks(root); err == nil {
		root = r
	}
	return map[string]any{"policy": pol.Summary(), "root": root}
}

// cmdRun trả mã thoát: 0 dừng bình thường, 1 lỗi, 3 bị thu hồi hoặc tạm ngắt.
func cmdRun(ctx context.Context, out io.Writer) int {
	hf, err := readHandFile()
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	pol, err := loadPolicyFor(hf)
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	if pid := readPID(); pid != os.Getpid() && alive(pid) {
		fmt.Fprintf(out, "aris-hand đang chạy (pid %d). Dừng bằng: aris-hand stop\n", pid)
		return 1
	}
	if err := os.MkdirAll(pol.Root, 0o700); err != nil {
		fmt.Fprintln(out, "không tạo được thư mục làm việc:", err)
		return 1
	}
	if err := writePrivate(pidPath(), []byte(strconv.Itoa(os.Getpid()))); err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	defer os.Remove(pidPath())
	writeState("connecting")
	defer writeState("stopped")
	ctx, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	cfg := Config{
		URL: hf.HubURL, MachineID: hf.MachineID, Token: hf.Token, Root: pol.Root, Version: version,
		Caps: externalCaps(hf, pol), Policy: &pol, Extra: helloExtra(pol), OnState: writeState,
	}
	fmt.Fprintf(out, "Đang kết nối %s (thư mục %s). Ctrl+C để ngắt.\n", hf.HubURL, pol.Root)
	err = Run(ctx, cfg)
	switch {
	case errors.Is(err, errRevoked), errors.Is(err, errPaused), errors.Is(err, errSpaceOff):
		fmt.Fprintln(out, "Ngắt:", err)
		return 3
	case err != nil:
		fmt.Fprintln(out, "Lỗi:", err)
		return 1
	}
	return 0
}

func cmdStop(out io.Writer) int {
	pid := readPID()
	if !alive(pid) {
		fmt.Fprintln(out, "aris-hand không chạy")
		_ = os.Remove(pidPath())
		return 0
	}
	if err := syscall.Kill(pid, syscall.SIGTERM); err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(100 * time.Millisecond) {
		if !alive(pid) {
			fmt.Fprintln(out, "Đã ngắt aris-hand")
			return 0
		}
	}
	fmt.Fprintf(out, "aris-hand (pid %d) chưa dừng sau 5 giây\n", pid)
	return 1
}

func cmdStatus(out io.Writer) int {
	hf, err := readHandFile()
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	pol, err := loadPolicyFor(hf)
	if err != nil {
		fmt.Fprintln(out, err)
	}
	state := "stopped"
	var st stateFile
	if b, err := os.ReadFile(statePath()); err == nil && json.Unmarshal(b, &st) == nil && alive(readPID()) {
		state = st.State
	}
	space := hf.SpaceName
	if space == "" {
		space = hf.URL
	}
	onOff := func(b bool) string {
		if b {
			return "bật"
		}
		return "tắt"
	}
	fmt.Fprintf(out, "Máy: %s (%s, %s)\nSpace: %s\nTrạng thái: %s\nThư mục: %s\nLệnh shell: %s · Trình duyệt: %s · Lệnh cấm: %d · Đường cấm: %d\n",
		hf.Name, hf.MachineID, hf.Target, space, state, pol.Root, onOff(pol.AllowShell), onOff(pol.AllowBrowser), len(pol.DenyCommands), len(pol.DenyPaths))
	return 0
}

// runCLI chạy lệnh con; ok=false khi không có lệnh con (giữ hành vi cũ theo biến môi trường).
func runCLI(args []string) (code int, ok bool) {
	if len(args) == 0 {
		return 0, false
	}
	ctx := context.Background()
	switch args[0] {
	case "pair":
		if err := cmdPair(ctx, args[1:], os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1, true
		}
		return 0, true
	case "run":
		return cmdRun(ctx, os.Stdout), true
	case "stop":
		return cmdStop(os.Stdout), true
	case "status":
		return cmdStatus(os.Stdout), true
	case "version", "--version":
		fmt.Println(version)
		return 0, true
	}
	fmt.Fprintln(os.Stderr, "lệnh: aris-hand pair <url> <mã> | run | stop | status")
	return 2, true
}
