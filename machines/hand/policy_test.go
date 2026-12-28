package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPolicyDefaults(t *testing.T) {
	t.Setenv("ARIS_CONFIG_DIR", "")
	home, _ := os.UserHomeDir()
	p, err := LoadPolicy(filepath.Join(t.TempDir(), "khong-co.json"), "device")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(p.Root, "/aris") {
		t.Fatal(p.Root)
	}
	if p.CheckPath(home+"/.config/aris/hand.json") == nil {
		t.Fatal("phải chặn thư mục cấu hình")
	}
	r, _ := LoadPolicy(filepath.Join(t.TempDir(), "khong-co.json"), "remote")
	if r.Root != home {
		t.Fatal("remote mặc định root là $HOME:", r.Root)
	}
}

func TestPolicyFileAndConfigDir(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ARIS_CONFIG_DIR", filepath.Join(dir, "cfg"))
	path := filepath.Join(dir, "policy.json")
	_ = os.WriteFile(path, []byte(`{"root":"`+dir+`/w","allowShell":false,"denyPaths":["`+dir+`/w/bi-mat"]}`), 0o600)
	p, err := LoadPolicy(path, "device")
	if err != nil {
		t.Fatal(err)
	}
	if p.Root != dir+"/w" || p.AllowShell || !p.AllowBrowser {
		t.Fatalf("%+v", p)
	}
	if p.CheckCommand("ls") == nil {
		t.Fatal("allowShell=false phải chặn mọi lệnh")
	}
	if p.CheckPath(dir+"/w/bi-mat/a.txt") == nil || p.CheckPath(dir+"/cfg/hand.json") == nil {
		t.Fatal("phải chặn denyPaths và ARIS_CONFIG_DIR")
	}
	if p.CheckPath(dir+"/w/ok.txt") != nil {
		t.Fatal("đường thường phải qua")
	}
	if e := toRPC(p.CheckCommand("ls")); e.Code != "DENIED" || !strings.Contains(e.Message, "chính sách trên máy") {
		t.Fatal(e)
	}
}

func TestDenyCommandByToken(t *testing.T) {
	p := Policy{AllowShell: true, DenyCommands: []string{"sudo", "rm -rf /"}}
	if p.CheckCommand("sudo ls") == nil || p.CheckCommand("ls; sudo id") == nil || p.CheckCommand("x|/usr/bin/sudo id") == nil {
		t.Fatal("phải chặn sudo")
	}
	if p.CheckCommand("echo pseudo") != nil || p.CheckCommand("ls sudoers") != nil {
		t.Fatal("pseudo không phải sudo")
	}
	if p.CheckCommand("cd /tmp && rm -rf /") == nil {
		t.Fatal("phải chặn rm -rf /")
	}
	if p.CheckCommand("rm -rf /tmp/x") != nil {
		t.Fatal("rm -rf /tmp/x không khớp rm -rf /")
	}
}

func TestDispatchAppliesPolicy(t *testing.T) {
	root := t.TempDir()
	t.Setenv("ARIS_CONFIG_DIR", filepath.Join(root, ".cfg"))
	_ = os.MkdirAll(filepath.Join(root, ".cfg"), 0o700)
	_ = os.WriteFile(filepath.Join(root, ".cfg", "hand.json"), []byte(`{"token":"bi-mat-lam"}`), 0o600)
	pol := &Policy{Root: root, AllowShell: true, DenyCommands: []string{"sudo"}}
	ctx := t.Context()
	if _, err := dispatch(ctx, root, pol, "shell.exec", []byte(`{"command":"sudo id"}`)); toRPC(err).Code != "DENIED" {
		t.Fatal("shell phải bị chặn", err)
	}
	if _, err := dispatch(ctx, root, pol, "fs.read", []byte(`{"path":".cfg/hand.json"}`)); toRPC(err).Code != "DENIED" {
		t.Fatal("fs.read cấu hình phải bị chặn", err)
	}
	if _, err := dispatch(ctx, root, pol, "fs.write", []byte(`{"path":".cfg/x","content":"a"}`)); toRPC(err).Code != "DENIED" {
		t.Fatal("fs.write cấu hình phải bị chặn", err)
	}
	if _, err := dispatch(ctx, root, pol, "fs.writeChunk", []byte(`{"path":".cfg/x","content":"YQ==","offset":0,"total":1,"uploadId":"upload-0001"}`)); toRPC(err).Code != "DENIED" {
		t.Fatal("fs.writeChunk cấu hình phải bị chặn", err)
	}
	res, err := dispatch(ctx, root, pol, "fs.search", []byte(`{"pattern":"bi-mat"}`))
	if err != nil || len(res.(SearchResult).Matches) != 0 {
		t.Fatal("search không được lộ nội dung cấu hình", res, err)
	}
	lr, _ := dispatch(ctx, root, pol, "fs.list", []byte(`{"depth":3}`))
	for _, e := range lr.(ListResult).Entries {
		if strings.HasPrefix(e.Path, ".cfg/") {
			t.Fatal("list không được lộ tệp cấu hình", e)
		}
	}
	if _, err := dispatch(ctx, root, pol, "browser.navigate", []byte(`{"botId":"b","url":"https://a.b"}`)); toRPC(err).Code != "DENIED" {
		t.Fatal("allowBrowser=false phải chặn trình duyệt", err)
	}
	if _, err := dispatch(ctx, root, pol, "shell.exec", []byte(`{"command":"echo ok"}`)); err != nil {
		t.Fatal(err)
	}
}

func TestAlwaysDenySensitiveHomeDirs(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("ARIS_CONFIG_DIR", "")
	for _, f := range []string{".ssh/id_ed25519", ".gnupg/k", ".aws/credentials", ".kube/config", ".docker/config.json", ".config/gcloud/c", ".netrc", ".git-credentials", "ok.txt"} {
		_ = os.MkdirAll(filepath.Dir(filepath.Join(home, f)), 0o700)
		_ = os.WriteFile(filepath.Join(home, f), []byte("bi-mat"), 0o600)
	}
	path := filepath.Join(home, "policy.json")
	_ = os.WriteFile(path, []byte(`{"denyPaths":["~/rieng"]}`), 0o600)
	for _, pp := range []string{filepath.Join(home, "khong-co.json"), path} {
		p, err := LoadPolicy(pp, "remote")
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range []string{".ssh", ".ssh/id_ed25519", ".gnupg/k", ".aws/credentials", ".kube/config", ".docker/config.json", ".config/gcloud/c", ".netrc", ".git-credentials", ".SSH/id_ed25519", ".Aws/credentials", ".CONFIG/ARIS/hand.json"} {
			if p.CheckPath(filepath.Join(home, f)) == nil {
				t.Fatal("phải luôn chặn", f, pp)
			}
		}
		if p.CheckPath(filepath.Join(home, "ok.txt")) != nil {
			t.Fatal("đường thường phải qua")
		}
		lr, _ := dispatch(t.Context(), p.Root, &p, "fs.list", []byte(`{"depth":3}`))
		for _, e := range lr.(ListResult).Entries {
			if e.Path != "ok.txt" && e.Path != "policy.json" && e.Path != ".config" {
				t.Fatal("list không được lộ", e.Path)
			}
		}
		sr, _ := dispatch(t.Context(), p.Root, &p, "fs.search", []byte(`{"pattern":"bi-mat"}`))
		for _, m := range sr.(SearchResult).Matches {
			if m.Path != "ok.txt" {
				t.Fatal("search không được lộ", m.Path)
			}
		}
	}
	p, _ := LoadPolicy(path, "remote")
	if p.CheckPath(filepath.Join(home, "rieng/a")) == nil {
		t.Fatal("denyPaths trong file vẫn cộng thêm")
	}
	if (Policy{Unrestricted: true}).CheckPath(filepath.Join(home, ".ssh/id_ed25519")) != nil {
		t.Fatal("máy sandbox không áp danh sách này")
	}
}
