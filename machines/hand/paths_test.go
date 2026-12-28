package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestResolve(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "a/b"), 0o755); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "ra-ngoai")); err != nil {
		t.Fatal(err)
	}
	ok := []string{"a/b", "a/b/moi.txt", ".", "", filepath.Join(root, "a")}
	for _, p := range ok {
		got, err := Resolve(root, p)
		if err != nil {
			t.Fatalf("Resolve(%q) lỗi: %v", p, err)
		}
		if !within(mustReal(t, root), got) {
			t.Fatalf("Resolve(%q) = %q nằm ngoài root", p, got)
		}
	}
	bad := []string{"../x", "a/../../x", "/etc/passwd", "ra-ngoai/bi-mat.txt"}
	for _, p := range bad {
		if _, err := Resolve(root, p); !errors.Is(err, ErrOutside) {
			t.Fatalf("Resolve(%q) phải lỗi ErrOutside, được %v", p, err)
		}
	}
}

func mustReal(t *testing.T, p string) string {
	r, err := filepath.EvalSymlinks(p)
	if err != nil {
		t.Fatal(err)
	}
	return r
}
