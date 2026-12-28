package main

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// AgentInfo là một CLI tìm thấy trên máy. Version nil: có binary nhưng không đọc được phiên bản.
type AgentInfo struct {
	ID      string  `json:"id"`
	Found   bool    `json:"found"`
	Version *string `json:"version"`
}

// AgentDetectResult trả cho agent.detect. PolicyBlocks: luật trên máy không áp được vào CLI nên không cho chạy.
type AgentDetectResult struct {
	Agents       []AgentInfo `json:"agents"`
	PolicyBlocks bool        `json:"policyBlocks"`
}

var (
	agentVersionTimeout = 5 * time.Second
	agentBotID          = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	agentVersion        = regexp.MustCompile(`\d+\.\d+\.\d+[0-9A-Za-z.+-]*`)
	agentResume         = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

	loginPathOnce sync.Once
	loginPath     []string
)

// agentDef là một CLI hand được phép chạy. Lệnh nằm ở đây, không nhận gì từ server.
type agentDef struct {
	id   string
	name string // tên trong câu báo
	bin  string
	// dirs là thư mục cài riêng của CLI này, ngoài các thư mục chung
	dirs func() []string
	// envDrop là biến khoá: còn thì CLI tính tiền theo khoá thay vì dùng gói của người dùng
	envDrop map[string]bool
	// envSet là biến CLI cần để mở kênh duyệt
	envSet []string
	// args dựng lệnh chạy; deny là các thư mục phải cấm, resume là phiên cần nối lại
	args func(deny []string, resume string) []string
	// ownSandbox: CLI tự áp được thư mục cấm qua args. Còn lại hand bọc ngoài.
	ownSandbox bool
}

// agentTable theo thứ tự agent.detect trả về.
var agentTable = []agentDef{{
	id: "codex", name: "Codex", bin: "codex",
	dirs: func() []string {
		return []string{"/Applications/Codex.app/Contents/Resources", "/Applications/ChatGPT.app/Contents/Resources"}
	},
	envDrop:    map[string]bool{"OPENAI_API_KEY": true, "CODEX_API_KEY": true, "CODEX_ACCESS_TOKEN": true},
	args:       func(deny []string, _ string) []string { return codexArgs(deny) },
	ownSandbox: true,
}, {
	id: "claude", name: "Claude Code", bin: "claude",
	dirs: func() []string { return homeDirs(".claude/local") },
	// CLAUDECODE: hand chạy trong một phiên Claude Code thì CLI con từ chối chạy.
	envDrop: map[string]bool{"ANTHROPIC_API_KEY": true, "ANTHROPIC_AUTH_TOKEN": true, "CLAUDECODE": true, "CLAUDE_CODE_ENTRYPOINT": true},
	args: func(_ []string, resume string) []string {
		args := []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose", "--permission-prompt-tool", "stdio", "--permission-mode", "default"}
		if resume != "" {
			args = append(args, "--resume", resume)
		}
		return args
	},
}, {
	id: "grok", name: "Grok Build", bin: "grok",
	dirs:    func() []string { return homeDirs(".grok/bin") },
	envDrop: map[string]bool{"XAI_API_KEY": true},
	args:    func([]string, string) []string { return []string{"agent", "stdio", "--no-auto-update"} },
}, {
	id: "copilot", name: "Copilot CLI", bin: "copilot",
	dirs:    func() []string { return nil },
	envDrop: map[string]bool{"COPILOT_PROVIDER_API_KEY": true, "COPILOT_GITHUB_TOKEN": true, "GH_TOKEN": true, "GITHUB_TOKEN": true},
	args:    func([]string, string) []string { return []string{"--acp"} },
}, {
	id: "opencode", name: "OpenCode", bin: "opencode",
	dirs:    func() []string { return homeDirs(".opencode/bin") },
	envDrop: map[string]bool{},
	args:    func([]string, string) []string { return []string{"acp"} },
}, {
	id: "muse", name: "Muse Code", bin: "muse",
	dirs:    func() []string { return homeDirs(".local/bin") },
	envDrop: map[string]bool{},
	envSet:  []string{"MUSE_EXPERIMENTAL_ACP=on"},
	args:    func([]string, string) []string { return []string{"acp"} },
}}

func homeDirs(rel ...string) []string {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	out := make([]string, 0, len(rel))
	for _, r := range rel {
		out = append(out, filepath.Join(home, r))
	}
	return out
}

// withRealPaths thêm đường dẫn thật: sandbox so sau khi đã giải symlink, /var/x trên macOS là /private/var/x.
func withRealPaths(paths []string) []string {
	out := make([]string, 0, len(paths))
	seen := map[string]bool{}
	add := func(p string) {
		if !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	for _, p := range paths {
		add(p)
		if real, err := filepath.EvalSymlinks(p); err == nil {
			add(real)
		}
	}
	return out
}

// sandboxPrefix là lệnh bọc ngoài để CLI, kể cả tiến trình con và symlink, không đọc ghi được thư mục cấm.
// Mới đo trên macOS; hệ khác trả false và CLI không có sandbox riêng không được bật.
func sandboxPrefix(deny []string) ([]string, bool) {
	switch runtime.GOOS {
	case "darwin":
		var p strings.Builder
		p.WriteString("(version 1)(allow default)")
		for _, d := range withRealPaths(deny) {
			q := strconv.Quote(d)
			p.WriteString("(deny file-read* (subpath " + q + "))(deny file-write* (subpath " + q + "))")
		}
		return []string{"/usr/bin/sandbox-exec", "-p", p.String()}, true
	}
	return nil, false
}

func agentByID(id string) *agentDef {
	for i := range agentTable {
		if agentTable[i].id == id {
			return &agentTable[i]
		}
	}
	return nil
}

// loginShellPath lấy PATH của shell đăng nhập: hand chạy nền thường không có PATH người dùng đã đặt.
func loginShellPath() []string {
	loginPathOnce.Do(func() {
		shell := os.Getenv("SHELL")
		if shell == "" {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, shell, "-ilc", `printf '\n%s' "$PATH"`).Output()
		if err != nil {
			return
		}
		lines := strings.Split(string(out), "\n")
		loginPath = filepath.SplitList(lines[len(lines)-1])
	})
	return loginPath
}

// agentSearchDirs là các thư mục tìm CLI, theo thứ tự ưu tiên. Biến để test thay được.
var agentSearchDirs = func() []string {
	dirs := append(filepath.SplitList(os.Getenv("PATH")), loginShellPath()...)
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, ".local", "bin"), filepath.Join(home, ".npm-global", "bin"), filepath.Join(home, "bin"))
	}
	for _, k := range []string{"VOLTA_HOME", "PNPM_HOME"} {
		if v := os.Getenv(k); v != "" {
			dirs = append(dirs, filepath.Join(v, "bin"), v)
		}
	}
	return append(dirs, "/opt/homebrew/bin", "/usr/local/bin")
}

func findAgent(def *agentDef) string {
	for _, dir := range append(agentSearchDirs(), def.dirs()...) {
		if dir == "" {
			continue
		}
		p := filepath.Join(dir, def.bin)
		if st, err := os.Stat(p); err == nil && st.Mode().IsRegular() && st.Mode()&0o111 != 0 {
			return p
		}
	}
	return ""
}

// agentVersionOf chạy --version có hạn giờ: gói npm của Codex có thể treo ở lệnh này khi không có terminal.
func agentVersionOf(ctx context.Context, def *agentDef, bin string) *string {
	ctx, cancel := context.WithTimeout(ctx, agentVersionTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "--version")
	cmd.Env = agentEnv(def)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	v := agentVersion.FindString(string(out))
	if v == "" {
		return nil
	}
	return &v
}

func agentPolicyBlocks(pol *Policy) bool { return !pol.AllowShell || len(pol.DenyCommands) > 0 }

func agentDetect(ctx context.Context, pol *Policy) AgentDetectResult {
	out := make([]AgentInfo, 0, len(agentTable))
	for i := range agentTable {
		def := &agentTable[i]
		info := AgentInfo{ID: def.id}
		// Máy sandbox do aris dựng, không có đăng nhập của ai.
		if pol != nil && !pol.Unrestricted {
			// Chưa có cách giữ thư mục cấm thì coi như không có CLI trên máy này.
			_, wrapped := sandboxPrefix(nil)
			if bin := findAgent(def); bin != "" && (def.ownSandbox || wrapped) {
				info.Found, info.Version = true, agentVersionOf(ctx, def, bin)
			}
		}
		out = append(out, info)
	}
	return AgentDetectResult{Agents: out, PolicyBlocks: pol != nil && !pol.Unrestricted && agentPolicyBlocks(pol)}
}

// agentDenyPaths là các thư mục sandbox của Codex phải cấm: đúng các thư mục hand đã chặn với công cụ của mình.
func agentDenyPaths(pol *Policy) []string {
	out := make([]string, 0, len(alwaysDeny)+len(pol.DenyPaths))
	for _, d := range alwaysDeny {
		out = append(out, filepath.Clean(expandHome(d)))
	}
	return append(out, pol.DenyPaths...)
}

// codexArgs là lệnh cố định. Hồ sơ sandbox nằm ở đây, không nhận gì từ server.
func codexArgs(deny []string) []string {
	var fs strings.Builder
	fs.WriteString(`permissions.aris.filesystem={":root"="read",":minimal"="read",":tmpdir"="write",":project_roots"={"."="write"}`)
	for _, d := range deny {
		fs.WriteString("," + strconv.Quote(d) + `="deny"`)
	}
	fs.WriteString("}")
	return []string{"-c", `default_permissions="aris"`, "-c", fs.String(), "app-server", "--listen", "stdio://"}
}

// agentEnv là môi trường của CLI: bỏ biến khoá của mọi hãng, CLI dùng gói đã đăng nhập và lệnh của bot không đọc được khoá;
// thêm PATH đầy đủ vì CLI chạy lệnh và gói npm cần node.
func agentEnv(def *agentDef) []string {
	drop := map[string]bool{}
	for i := range agentTable {
		for k := range agentTable[i].envDrop {
			drop[k] = true
		}
	}
	var out []string
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if !drop[k] && k != "PATH" {
			out = append(out, kv)
		}
	}
	out = append(out, def.envSet...)
	return append(out, "PATH="+strings.Join(agentSearchDirs(), string(os.PathListSeparator)))
}

// agentConn nối stdin, stdout của tiến trình thành một luồng; đóng thì dừng cả nhóm tiến trình.
type agentConn struct {
	io.WriteCloser
	out  io.ReadCloser
	cmd  *exec.Cmd
	once sync.Once
}

func (a *agentConn) Read(b []byte) (int, error) { return a.out.Read(b) }

func (a *agentConn) Close() error {
	a.once.Do(func() {
		_ = a.WriteCloser.Close()
		_ = syscall.Kill(-a.cmd.Process.Pid, syscall.SIGTERM)
		done := make(chan struct{})
		go func() { _ = a.cmd.Wait(); close(done) }()
		go func() {
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				_ = syscall.Kill(-a.cmd.Process.Pid, syscall.SIGKILL)
			}
		}()
	})
	return nil
}

func agentDir(root, botID string) string {
	if abs, err := filepath.Abs(root); err == nil {
		root = abs
	}
	return filepath.Join(root, "bots", botID)
}

// OpenAgent chạy CLI trong thư mục riêng của bot và gắn vào bảng luồng.
func OpenAgent(ctx context.Context, s *Streams, root string, pol *Policy, p StreamOpenParams) (uint32, error) {
	def := agentByID(p.Agent)
	if pol == nil || pol.Unrestricted {
		return 0, denied("máy sandbox không chạy CLI")
	}
	if def == nil {
		return 0, rpcErr("BAD_PARAMS", "agent không hỗ trợ")
	}
	if !agentBotID.MatchString(p.BotID) {
		return 0, rpcErr("BAD_PARAMS", "botId không hợp lệ")
	}
	if p.Resume != "" && !agentResume.MatchString(p.Resume) {
		return 0, rpcErr("BAD_PARAMS", "phiên không hợp lệ")
	}
	if agentPolicyBlocks(pol) {
		return 0, denied("luật lệnh trên máy không áp được vào " + def.name)
	}
	bin := findAgent(def)
	if bin == "" {
		return 0, rpcErr("NOT_FOUND", "máy chưa cài "+def.name)
	}
	dir := agentDir(root, p.BotID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return 0, rpcErr("INTERNAL", "tạo thư mục bot: "+err.Error())
	}
	deny := agentDenyPaths(pol)
	argv := append([]string{bin}, def.args(deny, p.Resume)...)
	if !def.ownSandbox {
		prefix, ok := sandboxPrefix(deny)
		if !ok {
			return 0, rpcErr("UNSUPPORTED", "máy không có cách giữ thư mục cấm khi chạy "+def.name)
		}
		argv = append(prefix, argv...)
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = dir
	cmd.Env = agentEnv(def)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return 0, rpcErr("INTERNAL", err.Error())
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return 0, rpcErr("INTERNAL", err.Error())
	}
	if err := cmd.Start(); err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			return 0, rpcErr("NOT_FOUND", "máy chưa cài "+def.name)
		}
		return 0, rpcErr("INTERNAL", "chạy "+def.name+": "+err.Error())
	}
	return s.Open(ctx, "agent", &agentConn{WriteCloser: stdin, out: stdout, cmd: cmd}), nil
}
