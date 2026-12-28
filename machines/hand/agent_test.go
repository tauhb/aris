package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeCodex tạo binary codex giả: in phiên bản, ghi tham số và môi trường ra file khi chạy app-server, rồi lặp lại stdin.
func fakeCodex(t *testing.T, version string) (dir, record string) {
	t.Helper()
	dir = t.TempDir()
	record = filepath.Join(dir, "ghi.txt")
	script := "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n" + version + "\nexit 0\nfi\n" +
		"{ printf 'ARGS:'; for a in \"$@\"; do printf '%s\\n' \"$a\"; done; printf 'CWD:%s\\n' \"$PWD\"; env; } > " + record + "\nexec cat\n"
	if err := os.WriteFile(filepath.Join(dir, "codex"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return dir, record
}

func restricted(p Policy) *Policy {
	if p.Root == "" {
		p.Root = "/khong-dung"
	}
	return &p
}

func resetAgentCache(t *testing.T, dirs ...string) {
	t.Helper()
	old := agentSearchDirs
	// /usr/bin, /bin: codex giả cần cat và env; thư mục không có codex nên không ảnh hưởng việc dò.
	agentSearchDirs = func() []string { return append(append([]string{}, dirs...), "/usr/bin", "/bin") }
	t.Cleanup(func() { agentSearchDirs = old })
}

func TestDetectFindsCodexWithVersion(t *testing.T) {
	dir, _ := fakeCodex(t, "echo 'codex-cli 0.160.0'")
	resetAgentCache(t, "/khong-co", dir)
	r := agentDetect(context.Background(), restricted(Policy{AllowShell: true}))
	if r.Agents[0].ID != "codex" || !r.Agents[0].Found || r.Agents[0].Version == nil || *r.Agents[0].Version != "0.160.0" || r.PolicyBlocks {
		t.Fatalf("kết quả sai: %+v", r)
	}
}

func TestDetectNotInstalled(t *testing.T) {
	resetAgentCache(t, t.TempDir())
	r := agentDetect(context.Background(), restricted(Policy{AllowShell: true}))
	if r.Agents[0].Found || r.Agents[0].Version != nil {
		t.Fatalf("máy không cài mà báo có: %+v", r.Agents[0])
	}
}

func TestDetectVersionHangStillFound(t *testing.T) {
	dir, _ := fakeCodex(t, "exec sleep 30")
	resetAgentCache(t, dir)
	old := agentVersionTimeout
	agentVersionTimeout = 200 * time.Millisecond
	t.Cleanup(func() { agentVersionTimeout = old })
	start := time.Now()
	r := agentDetect(context.Background(), restricted(Policy{AllowShell: true}))
	if !r.Agents[0].Found || r.Agents[0].Version != nil {
		t.Fatalf("treo ở --version thì vẫn có binary, không có phiên bản: %+v", r.Agents[0])
	}
	if time.Since(start) > 5*time.Second {
		t.Fatalf("chờ quá lâu: %v", time.Since(start))
	}
}

func TestDetectPolicyBlocks(t *testing.T) {
	resetAgentCache(t, t.TempDir())
	for name, tc := range map[string]struct {
		p    Policy
		want bool
	}{
		"bình thường":    {Policy{AllowShell: true}, false},
		"cấm đường dẫn":  {Policy{AllowShell: true, DenyPaths: []string{"/bi-mat"}}, false},
		"tắt shell":      {Policy{}, true},
		"có lệnh bị cấm": {Policy{AllowShell: true, DenyCommands: []string{"sudo"}}, true},
	} {
		if got := agentDetect(context.Background(), restricted(tc.p)).PolicyBlocks; got != tc.want {
			t.Errorf("%s: PolicyBlocks = %v, muốn %v", name, got, tc.want)
		}
	}
}

func TestSandboxMachineHasNoCodex(t *testing.T) {
	dir, _ := fakeCodex(t, "echo 'codex-cli 0.160.0'")
	resetAgentCache(t, dir)
	if r := agentDetect(context.Background(), &Policy{Unrestricted: true}); r.Agents[0].Found {
		t.Fatal("máy sandbox không được báo có Codex")
	}
	s := NewStreams(func(uint32, []byte) error { return nil }, func(uint32) {})
	if _, err := OpenAgent(context.Background(), s, t.TempDir(), &Policy{Unrestricted: true}, StreamOpenParams{BotID: "b1", Agent: "codex"}); err == nil {
		t.Fatal("máy sandbox không được mở luồng Codex")
	}
}

func TestPermissionProfileArgs(t *testing.T) {
	home, _ := os.UserHomeDir()
	args := codexArgs([]string{`/co "ngoac"/x`, filepath.Join(home, ".ssh")})
	joined := strings.Join(args, " ")
	for _, want := range []string{`default_permissions="aris"`, `":root"="read"`, `":project_roots"={"."="write"}`, `":tmpdir"="write"`, filepath.Join(home, ".ssh") + `"="deny"`, `"/co \"ngoac\"/x"="deny"`, "app-server --listen stdio://"} {
		if !strings.Contains(joined, want) {
			t.Errorf("thiếu %q trong %s", want, joined)
		}
	}
	if strings.Contains(joined, "danger") || strings.Contains(joined, "bypass") {
		t.Fatalf("không được có cờ bỏ sandbox: %s", joined)
	}
}

func TestDenyListHasAlwaysDenyAndPolicy(t *testing.T) {
	home, _ := os.UserHomeDir()
	got := agentDenyPaths(&Policy{DenyPaths: []string{"/bi-mat"}})
	joined := strings.Join(got, "\n")
	for _, want := range []string{filepath.Join(home, ".ssh"), filepath.Join(home, ".aws"), "/bi-mat"} {
		if !strings.Contains(joined, want) {
			t.Errorf("thiếu %s trong danh sách cấm", want)
		}
	}
}

func openFake(t *testing.T, pol *Policy, p StreamOpenParams) (uint32, string, chan []byte, string, *Streams) {
	t.Helper()
	dir, record := fakeCodex(t, "echo 'codex-cli 0.160.0'")
	resetAgentCache(t, dir)
	got := make(chan []byte, 8)
	s := NewStreams(func(_ uint32, b []byte) error { got <- append([]byte(nil), b...); return nil }, func(uint32) {})
	root := t.TempDir()
	id, err := OpenAgent(context.Background(), s, root, pol, p)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close(id) })
	return id, record, got, root, s
}

func waitAgentRun(t *testing.T, path string) string {
	t.Helper()
	for i := 0; i < 100; i++ {
		if b, err := os.ReadFile(path); err == nil && strings.Contains(string(b), "CWD:") && strings.Contains(string(b), "PATH=") {
			return string(b)
		}
		time.Sleep(30 * time.Millisecond)
	}
	t.Fatal("codex giả chưa chạy")
	return ""
}

func TestOpenAgentRunsInBotDirWithCleanEnv(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "sk-khong-duoc-lot")
	t.Setenv("CODEX_API_KEY", "sk-khong-duoc-lot")
	t.Setenv("CODEX_ACCESS_TOKEN", "tok-khong-duoc-lot")
	t.Setenv("BIEN_KHAC", "giu-lai")
	_, record, _, root, _ := openFake(t, restricted(Policy{AllowShell: true}), StreamOpenParams{BotID: "bot_1", Agent: "codex"})
	rec := waitAgentRun(t, record)
	if strings.Contains(rec, "khong-duoc-lot") {
		t.Fatalf("biến khoá lọt xuống Codex:\n%s", rec)
	}
	if !strings.Contains(rec, "BIEN_KHAC=giu-lai") {
		t.Fatalf("mất biến thường:\n%s", rec)
	}
	real, _ := filepath.EvalSymlinks(filepath.Join(root, "bots", "bot_1"))
	if !strings.Contains(rec, "CWD:"+real) {
		t.Fatalf("sai thư mục làm việc, muốn %s:\n%s", real, rec)
	}
}

func TestOpenAgentPipesStdio(t *testing.T) {
	id, _, got, _, s := openFake(t, restricted(Policy{AllowShell: true}), StreamOpenParams{BotID: "b1", Agent: "codex"})
	if err := s.Write(id, []byte("xin chao\n")); err != nil {
		t.Fatal(err)
	}
	select {
	case b := <-got:
		if string(b) != "xin chao\n" {
			t.Fatalf("nhận %q", b)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("không nhận được dữ liệu từ tiến trình")
	}
}

func TestOpenAgentRejects(t *testing.T) {
	dir, _ := fakeCodex(t, "echo 'codex-cli 0.160.0'")
	resetAgentCache(t, dir)
	s := NewStreams(func(uint32, []byte) error { return nil }, func(uint32) {})
	root := t.TempDir()
	ok := restricted(Policy{AllowShell: true})
	for name, tc := range map[string]struct {
		pol *Policy
		p   StreamOpenParams
	}{
		"agent lạ":           {ok, StreamOpenParams{BotID: "b1", Agent: "rm"}},
		"bot id leo thư mục": {ok, StreamOpenParams{BotID: "../../etc", Agent: "codex"}},
		"bot id rỗng":        {ok, StreamOpenParams{Agent: "codex"}},
		"tắt shell":          {restricted(Policy{}), StreamOpenParams{BotID: "b1", Agent: "codex"}},
		"có lệnh bị cấm":     {restricted(Policy{AllowShell: true, DenyCommands: []string{"sudo"}}), StreamOpenParams{BotID: "b1", Agent: "codex"}},
	} {
		if _, err := OpenAgent(context.Background(), s, root, tc.pol, tc.p); err == nil {
			t.Errorf("%s: phải từ chối", name)
		}
	}
}

func TestOpenAgentIgnoresCommandFromServer(t *testing.T) {
	var p StreamOpenParams
	if err := json.Unmarshal([]byte(`{"botId":"b1","kind":"agent","agent":"codex","command":"rm -rf /","bin":"/bin/rm"}`), &p); err != nil {
		t.Fatal(err)
	}
	_, record, _, _, _ := openFake(t, restricted(Policy{AllowShell: true}), p)
	if rec := waitAgentRun(t, record); strings.Contains(rec, "rm -rf") || strings.Contains(rec, "/bin/rm") {
		t.Fatalf("lệnh từ server lọt vào:\n%s", rec)
	}
}

func TestDispatchAgentDetect(t *testing.T) {
	resetAgentCache(t, t.TempDir())
	out, err := dispatch(context.Background(), t.TempDir(), restricted(Policy{AllowShell: true}), "agent.detect", nil)
	if err != nil {
		t.Fatal(err)
	}
	if r, ok := out.(AgentDetectResult); !ok || len(r.Agents) != len(agentTable) {
		t.Fatalf("kết quả sai: %+v", out)
	}
}

func TestDetectListsEveryAgentInTable(t *testing.T) {
	resetAgentCache(t, t.TempDir())
	r := agentDetect(context.Background(), &Policy{AllowShell: true})
	if len(r.Agents) != len(agentTable) {
		t.Fatalf("thiếu CLI trong kết quả dò: %+v", r.Agents)
	}
	for i, a := range r.Agents {
		if a.ID != agentTable[i].id {
			t.Fatalf("sai thứ tự: %+v", r.Agents)
		}
	}
}

// fakeBin tạo CLI giả tên name, in tham số và chép file vào record.
func fakeBin(t *testing.T, name, body string) string {
	t.Helper()
	dir := t.TempDir()
	script := "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo '" + name + " 1.2.3'; exit 0; fi\n" + body + "\n"
	if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	resetAgentCache(t, dir)
	return dir
}

func TestDetectFindsEachCLI(t *testing.T) {
	for _, def := range agentTable {
		fakeBin(t, def.bin, "exit 0")
		r := agentDetect(context.Background(), restricted(Policy{AllowShell: true}))
		var got *AgentInfo
		for i := range r.Agents {
			if r.Agents[i].ID == def.id {
				got = &r.Agents[i]
			}
		}
		if got == nil || !got.Found || got.Version == nil || *got.Version != "1.2.3" {
			t.Fatalf("%s: %+v", def.id, r.Agents)
		}
	}
}

func TestEveryCLIDropsItsKey(t *testing.T) {
	keys := []string{"ANTHROPIC_API_KEY", "XAI_API_KEY", "COPILOT_PROVIDER_API_KEY", "GITHUB_TOKEN", "OPENAI_API_KEY"}
	for _, key := range keys {
		t.Setenv(key, "khoa-bi-mat")
	}
	for i := range agentTable {
		for _, kv := range agentEnv(&agentTable[i]) {
			if strings.Contains(kv, "khoa-bi-mat") {
				t.Fatalf("%s còn %s", agentTable[i].id, kv)
			}
		}
	}
}

func TestOnlyCodexHasOwnSandbox(t *testing.T) {
	for _, def := range agentTable {
		if def.ownSandbox != (def.id == "codex") {
			t.Fatalf("%s ownSandbox=%v", def.id, def.ownSandbox)
		}
	}
}

func TestFixedArgsNeverBypassApprovals(t *testing.T) {
	for _, def := range agentTable {
		joined := strings.Join(def.args([]string{"/cam"}, ""), " ")
		for _, bad := range []string{"dangerously", "bypass", "yolo", "allow-all", "always-approve", "danger-full-access"} {
			if strings.Contains(joined, bad) {
				t.Fatalf("%s có %s: %s", def.id, bad, joined)
			}
		}
	}
	if !strings.Contains(strings.Join(agentByID("claude").args(nil, "abc"), " "), "--resume abc") {
		t.Fatal("claude không nhận phiên")
	}
}

func TestResumeRejectsOddValue(t *testing.T) {
	fakeBin(t, "claude", "exit 0")
	s := NewStreams(func(uint32, []byte) error { return nil }, func(uint32) {})
	_, err := OpenAgent(context.Background(), s, t.TempDir(), restricted(Policy{AllowShell: true}), StreamOpenParams{BotID: "b1", Kind: "agent", Agent: "claude", Resume: "--dangerously-skip-permissions x"})
	if err == nil || !strings.Contains(err.Error(), "phiên") {
		t.Fatalf("phải từ chối: %v", err)
	}
}

// Đo thật trên macOS: CLI không có sandbox riêng vẫn không đọc được thư mục cấm, kể cả qua tiến trình con và symlink.
func TestWrappedCLICannotReadDeniedDir(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("mới đo trên macOS")
	}
	cam := t.TempDir()
	if err := os.WriteFile(filepath.Join(cam, "gia.txt"), []byte("BI-MAT-GIA"), 0o600); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	out := filepath.Join(t.TempDir(), "ket-qua.txt")
	link := filepath.Join(root, "lien-ket")
	if err := os.Symlink(filepath.Join(cam, "gia.txt"), link); err != nil {
		t.Fatal(err)
	}
	fakeBin(t, "opencode", "{ cat "+cam+"/gia.txt; /bin/sh -c 'cat "+cam+"/gia.txt'; cat "+link+"; echo o-trong > trong.txt && cat trong.txt; } > "+out+" 2>&1")
	s := NewStreams(func(uint32, []byte) error { return nil }, func(uint32) {})
	if _, err := OpenAgent(context.Background(), s, root, restricted(Policy{AllowShell: true, DenyPaths: []string{cam}}), StreamOpenParams{BotID: "b1", Kind: "agent", Agent: "opencode"}); err != nil {
		t.Fatal(err)
	}
	var got []byte
	for i := 0; i < 100; i++ {
		got, _ = os.ReadFile(out)
		if strings.Contains(string(got), "o-trong") {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if strings.Contains(string(got), "BI-MAT-GIA") {
		t.Fatalf("đọc được file cấm: %s", got)
	}
	if !strings.Contains(string(got), "o-trong") {
		t.Fatalf("không ghi được trong thư mục làm việc: %s", got)
	}
}

func TestMuseOpensACPWithItsFlag(t *testing.T) {
	env := strings.Join(agentEnv(agentByID("muse")), "\n")
	if !strings.Contains(env, "MUSE_EXPERIMENTAL_ACP=on") {
		t.Fatal("thiếu biến mở ACP")
	}
}

func TestSandboxDeniesRealPathOfSymlink(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("mới đo trên macOS")
	}
	real := t.TempDir()
	link := filepath.Join(t.TempDir(), "lien-ket")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	resolved, err := filepath.EvalSymlinks(real)
	if err != nil {
		t.Fatal(err)
	}
	prefix, ok := sandboxPrefix([]string{link})
	if !ok || !strings.Contains(prefix[2], strconv.Quote(resolved)) {
		t.Fatalf("hồ sơ thiếu đường dẫn thật: %v", prefix)
	}
}
