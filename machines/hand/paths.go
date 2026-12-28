package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

var ErrOutside = errors.New("PATH_OUTSIDE_ROOT")

// Resolve trả đường dẫn tuyệt đối trong root. Từ chối mọi đường thoát ra ngoài, kể cả qua symlink.
func Resolve(root, p string) (string, error) {
	rootReal, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", err
	}
	var abs string
	switch {
	case p == "" || p == ".":
		abs = rootReal
	case filepath.IsAbs(p):
		abs = filepath.Clean(p)
		// Đường tuyệt đối viết theo root chưa giải symlink (ví dụ /var → /private/var trên macOS).
		if !within(rootReal, abs) && within(filepath.Clean(root), abs) {
			abs = filepath.Join(rootReal, strings.TrimPrefix(abs, filepath.Clean(root)))
		}
	default:
		abs = filepath.Join(rootReal, p)
	}
	if !within(rootReal, abs) {
		return "", ErrOutside
	}
	// Giải symlink ở phần đã tồn tại, giữ nguyên phần chưa tồn tại (tệp sắp tạo).
	existing, rest := abs, ""
	for {
		if _, err := os.Lstat(existing); err == nil {
			break
		}
		parent := filepath.Dir(existing)
		if parent == existing {
			break
		}
		rest = filepath.Join(filepath.Base(existing), rest)
		existing = parent
	}
	real, err := filepath.EvalSymlinks(existing)
	if err != nil {
		return "", err
	}
	full := filepath.Join(real, rest)
	if !within(rootReal, full) {
		return "", ErrOutside
	}
	return full, nil
}

func within(root, p string) bool {
	rel, err := filepath.Rel(root, p)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// relTo trả đường dẫn tương đối với root để hiển thị cho model.
func relTo(root, p string) string {
	rootReal, err := filepath.EvalSymlinks(root)
	if err != nil {
		rootReal = root
	}
	if rel, err := filepath.Rel(rootReal, p); err == nil {
		return filepath.ToSlash(rel)
	}
	return p
}
