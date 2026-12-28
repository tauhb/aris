package main

import (
	"encoding/json"
	"net/url"
	"path/filepath"
	"strings"
)

// guard áp chính sách cục bộ trước khi chạy một lệnh RPC.
func guard(root string, pol *Policy, method string, params json.RawMessage) error {
	if pol.Unrestricted {
		return nil
	}
	checkPath := func(p string) error {
		abs, err := Resolve(root, p)
		if err != nil {
			return nil // để hàm thật trả lỗi đường dẫn đúng mã
		}
		return pol.CheckPath(abs)
	}
	switch {
	case method == "shell.exec":
		p, err := decode[ShellParams](params)
		if err != nil {
			return err
		}
		if err := pol.CheckCommand(p.Command); err != nil {
			return err
		}
		return checkPath(p.Cwd)
	case strings.HasPrefix(method, "fs."):
		p, err := decode[struct {
			Path string `json:"path"`
		}](params)
		if err != nil {
			return err
		}
		return checkPath(p.Path)
	case strings.HasPrefix(method, "browser.") || strings.HasPrefix(method, "screen.") || method == "input.act":
		if method == "screen.list" {
			return nil
		}
		if !pol.AllowBrowser {
			return denied("máy không cho dùng trình duyệt")
		}
		if method == "browser.navigate" {
			p, err := decode[NavParams](params)
			if err != nil {
				return err
			}
			if strings.HasPrefix(p.URL, "file:") {
				u, err := url.Parse(p.URL)
				if err != nil {
					return rpcErr("BAD_PARAMS", "url sai")
				}
				if err := pol.CheckPath(filepath.Clean(u.Path)); err != nil {
					return err
				}
				if abs, err := Resolve(root, u.Path); err != nil || abs == "" {
					return denied("tệp nằm ngoài thư mục của máy")
				}
			}
		}
		if method == "screen.launch" {
			p, err := decode[LaunchParams](params)
			if err != nil {
				return err
			}
			if p.Path != "" {
				return checkPath(p.Path)
			}
		}
	}
	return nil
}

func filterEntries(root string, pol *Policy, in []Entry) []Entry {
	if pol.Unrestricted {
		return in
	}
	base, _ := filepath.EvalSymlinks(root)
	out := in[:0]
	for _, e := range in {
		if pol.CheckPath(filepath.Join(base, filepath.FromSlash(e.Path))) == nil {
			out = append(out, e)
		}
	}
	return out
}

func filterMatches(root string, pol *Policy, in []Match) []Match {
	if pol.Unrestricted {
		return in
	}
	base, _ := filepath.EvalSymlinks(root)
	out := in[:0]
	for _, m := range in {
		if pol.CheckPath(filepath.Join(base, filepath.FromSlash(m.Path))) == nil {
			out = append(out, m)
		}
	}
	return out
}
