package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Policy là chính sách cục bộ của máy ngoài (~/.config/aris/policy.json); luôn thắng luật trên aris.
// Policy rỗng với Unrestricted=true là chính sách của máy sandbox: cho phép tất cả.
type Policy struct {
	Root         string   `json:"root"`
	AllowShell   bool     `json:"allowShell"`
	AllowBrowser bool     `json:"allowBrowser"`
	DenyCommands []string `json:"denyCommands"`
	DenyPaths    []string `json:"denyPaths"`
	Unrestricted bool     `json:"-"`
}

// configDir là thư mục cấu hình của aris-hand: ARIS_CONFIG_DIR hoặc ~/.config/aris.
func configDir() string {
	if d := os.Getenv("ARIS_CONFIG_DIR"); d != "" {
		return filepath.Clean(d)
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "aris")
}

func expandHome(p string) string {
	home, _ := os.UserHomeDir()
	if p == "~" {
		return home
	}
	if strings.HasPrefix(p, "~/") {
		return filepath.Join(home, p[2:])
	}
	return p
}

func defaultRoot(target string) string {
	home, _ := os.UserHomeDir()
	if target == "remote" {
		return home
	}
	return filepath.Join(home, "aris")
}

// LoadPolicy đọc policy.json; file thiếu thì dùng mặc định theo target.
func LoadPolicy(path, target string) (Policy, error) {
	return loadPolicy(path, defaultRoot(target))
}

func loadPolicy(path, defRoot string) (Policy, error) {
	p := Policy{Root: defRoot, AllowShell: true, AllowBrowser: true}
	b, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return p, err
	}
	if err == nil {
		if err := json.Unmarshal(b, &p); err != nil {
			return p, errors.New("policy.json sai cú pháp: " + err.Error())
		}
	}
	p.Root = filepath.Clean(expandHome(p.Root))
	for i, d := range p.DenyPaths {
		p.DenyPaths[i] = filepath.Clean(expandHome(d))
	}
	return p, nil
}

// alwaysDeny là các thư mục chứa khoá/thông tin đăng nhập, luôn chặn trên máy ngoài; denyPaths chỉ cộng thêm.
var alwaysDeny = []string{"~/.ssh", "~/.gnupg", "~/.aws", "~/.kube", "~/.docker", "~/.netrc", "~/.git-credentials", "~/.config/gcloud"}

func denied(why string) error { return rpcErr("DENIED", "chính sách trên máy: "+why) }

// shellWords tách lệnh thành từ, coi toán tử nối lệnh và dấu ngoặc là ranh giới.
func shellWords(cmd string) []string {
	return strings.FieldsFunc(cmd, func(r rune) bool {
		return strings.ContainsRune(" \t\r\n;&|()`$<>{}\"'", r)
	})
}

// CheckCommand chặn khi không cho shell hoặc lệnh chứa một mục DenyCommands (so theo từ, không theo chuỗi con).
func (p Policy) CheckCommand(cmd string) error {
	if p.Unrestricted {
		return nil
	}
	if !p.AllowShell {
		return denied("máy không cho chạy lệnh")
	}
	words := shellWords(cmd)
	for i, w := range words {
		words[i] = filepath.Base(w) // /usr/bin/sudo cũng là sudo
	}
	for _, d := range p.DenyCommands {
		dw := strings.Fields(d)
		if len(dw) == 0 {
			continue
		}
		for i := 0; i+len(dw) <= len(words); i++ {
			match := filepath.Base(dw[0]) == words[i]
			for j := 1; match && j < len(dw); j++ {
				match = dw[j] == words[i+j]
			}
			// "rm -rf /" không được khớp "rm -rf /tmp": từ cuối phải khớp trọn.
			if match {
				return denied("lệnh bị cấm: " + d)
			}
		}
	}
	return nil
}

// CheckPath chặn đường nằm trong DenyPaths, alwaysDeny hoặc thư mục cấu hình của aris-hand.
func (p Policy) CheckPath(abs string) error {
	if p.Unrestricted {
		return nil
	}
	abs = filepath.Clean(abs)
	cands := []string{abs}
	if real, err := filepath.EvalSymlinks(abs); err == nil {
		cands = append(cands, real)
	}
	deny := []string{configDir()}
	for _, d := range alwaysDeny {
		deny = append(deny, expandHome(d))
	}
	deny = append(deny, p.DenyPaths...)
	for _, d := range deny {
		ds := []string{d}
		if real, err := filepath.EvalSymlinks(d); err == nil {
			ds = append(ds, real)
		}
		for _, c := range cands {
			for _, dd := range ds {
				// So không phân biệt hoa thường: ổ đĩa macOS mặc định coi ~/.SSH là ~/.ssh.
				if within(strings.ToLower(dd), strings.ToLower(c)) {
					return denied("đường dẫn bị cấm")
				}
			}
		}
	}
	return nil
}

// Summary là bản tóm tắt gửi lên hub, không chứa đường dẫn nhạy cảm.
func (p Policy) Summary() map[string]any {
	return map[string]any{"allowShell": p.AllowShell, "allowBrowser": p.AllowBrowser, "denyCommands": len(p.DenyCommands), "denyPaths": len(p.DenyPaths)}
}
