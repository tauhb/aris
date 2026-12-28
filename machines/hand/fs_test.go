package main

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestWriteReadListSearch(t *testing.T) {
	root := t.TempDir()
	if _, err := Write(root, WriteParams{Path: "bao-cao/thang-10.md", Content: "Doanh thu tháng 10\nĐơn trễ: 3\n", Encoding: "utf8", CreateDirs: true}); err != nil {
		t.Fatal(err)
	}
	r, err := Read(root, ReadParams{Path: "bao-cao/thang-10.md", Encoding: "utf8"})
	if err != nil || !strings.Contains(r.Content, "Đơn trễ: 3") {
		t.Fatalf("đọc sai: %+v %v", r, err)
	}
	png := []byte{0x89, 'P', 'N', 'G', 0, 1, 2}
	if _, err := Write(root, WriteParams{Path: "anh.png", Content: base64.StdEncoding.EncodeToString(png), Encoding: "base64"}); err != nil {
		t.Fatal(err)
	}
	b, err := Read(root, ReadParams{Path: "anh.png", Encoding: "base64"})
	if err != nil || b.Content != base64.StdEncoding.EncodeToString(png) {
		t.Fatalf("base64 sai: %+v %v", b, err)
	}
	if _, err := Read(root, ReadParams{Path: "anh.png", Encoding: "utf8"}); err == nil {
		t.Fatal("tệp nhị phân đọc utf8 phải lỗi")
	}
	l, err := List(root, ListParams{Path: ".", Depth: 2})
	if err != nil || len(l.Entries) != 3 {
		t.Fatalf("liệt kê sai: %+v %v", l, err)
	}
	s, err := Search(context.Background(), root, SearchParams{Pattern: "Đơn trễ"})
	if err != nil || len(s.Matches) != 1 || s.Matches[0].Line != 2 || s.Matches[0].Path != "bao-cao/thang-10.md" {
		t.Fatalf("tìm sai: %+v %v", s, err)
	}
}

func TestReadNotFoundAndWriteOutside(t *testing.T) {
	root := t.TempDir()
	var e *RPCError
	if _, err := Read(root, ReadParams{Path: "khong-co.txt", Encoding: "utf8"}); !asRPC(err, &e) || e.Code != "NOT_FOUND" {
		t.Fatalf("phải NOT_FOUND, được %v", err)
	}
	if _, err := Write(root, WriteParams{Path: "../x.txt", Content: "x", Encoding: "utf8"}); !asRPC(err, &e) || e.Code != "PATH_OUTSIDE_ROOT" {
		t.Fatalf("phải PATH_OUTSIDE_ROOT, được %v", err)
	}
}

func TestFsResolveFollowsSymlink(t *testing.T) {
	root, _ := filepath.EvalSymlinks(t.TempDir())
	if err := os.MkdirAll(filepath.Join(root, "that"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "that"), filepath.Join(root, "lien-ket")); err != nil {
		t.Fatal(err)
	}
	r, err := dispatch(context.Background(), root, nil, "fs.resolve", []byte(`{"path":"lien-ket/moi.txt"}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := r.(ResolveResult).Path; got != filepath.Join(root, "that", "moi.txt") {
		t.Fatalf("path = %s", got)
	}
	if _, err := dispatch(context.Background(), root, nil, "fs.resolve", []byte(`{"path":"/etc/passwd"}`)); err == nil {
		t.Fatal("ngoài root phải lỗi")
	}
}

// Nhiều lần ghi song song cùng một tệp không được va nhau ở tên tệp tạm: không lỗi, không rách, không để lại tệp tạm.
func TestWriteConcurrentSamePathNoCollision(t *testing.T) {
	root := t.TempDir()
	const n = 64
	big := func(c byte) string { return strings.Repeat(string(c), 256<<10) }
	var wg sync.WaitGroup
	errs := make(chan error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := Write(root, WriteParams{Path: "chung.txt", Content: big(byte('a' + i%2)), Encoding: "utf8"})
			errs <- err
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("ghi song song lỗi: %v", err)
		}
	}
	got, err := os.ReadFile(filepath.Join(root, "chung.txt"))
	if err != nil || (string(got) != big('a') && string(got) != big('b')) {
		t.Fatalf("tệp rách hoặc mất: len=%d err=%v", len(got), err)
	}
	left, _ := filepath.Glob(filepath.Join(root, ".*aris-tmp*"))
	more, _ := filepath.Glob(filepath.Join(root, "*aris-tmp*"))
	if len(left)+len(more) != 0 {
		t.Fatalf("còn tệp tạm: %v %v", left, more)
	}
}

// Mỗi lần ghi nhận một tên tạm riêng, kể cả cùng đích.
func TestCreateTempNamesUnique(t *testing.T) {
	root := t.TempDir()
	seen := map[string]bool{}
	for i := 0; i < 200; i++ {
		f, err := createTemp(filepath.Join(root, "a.txt"))
		if err != nil {
			t.Fatal(err)
		}
		name := f.Name()
		f.Close()
		if seen[name] {
			t.Fatalf("trùng tên tạm %s", name)
		}
		seen[name] = true
	}
}

// Lỗi ghi trả cho model không được lộ đường dẫn tuyệt đối của máy.
func TestWriteErrorsHideHostPath(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "la-thu-muc"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "tep"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	cases := map[string]WriteParams{
		"rename đè thư mục":  {Path: "la-thu-muc", Content: "x", Encoding: "utf8"},
		"thư mục cha là tệp": {Path: "tep/con.txt", Content: "x", Encoding: "utf8", CreateDirs: true},
		"thiếu thư mục cha":  {Path: "khong/co/a.txt", Content: "x", Encoding: "utf8"},
	}
	for name, p := range cases {
		_, err := Write(root, p)
		if err == nil {
			t.Fatalf("%s: phải lỗi", name)
		}
		if strings.Contains(err.Error(), root) || strings.Contains(err.Error(), filepath.Base(root)) {
			t.Fatalf("%s: lỗi lộ đường dẫn host: %v", name, err)
		}
	}
}

func writeChunk(root, path, id string, offset int, total int64, data string) (WriteResult, error) {
	return WriteChunk(root, WriteChunkParams{Path: path, Content: base64.StdEncoding.EncodeToString([]byte(data)), Offset: int64(offset), Total: total, UploadID: id, CreateDirs: true})
}

func TestWriteChunkAssemblesAtTheEnd(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "up", "a.bin")
	_ = os.MkdirAll(filepath.Dir(target), 0o755)
	_ = os.WriteFile(target, []byte("cu"), 0o644)
	for i, c := range []string{"aaaa", "bbbb"} {
		if _, err := writeChunk(root, "up/a.bin", "upload-0001", i*4, 10, c); err != nil {
			t.Fatal(err)
		}
		if b, _ := os.ReadFile(target); string(b) != "cu" {
			t.Fatalf("tệp đích đổi trước mảnh cuối: %q", b)
		}
	}
	r, err := writeChunk(root, "up/a.bin", "upload-0001", 8, 10, "cc")
	if err != nil || r.Size != 10 {
		t.Fatal(r, err)
	}
	if b, _ := os.ReadFile(target); string(b) != "aaaabbbbcc" {
		t.Fatalf("nội dung sai: %q", b)
	}
	if info, _ := os.Stat(target); info.Mode().Perm() != 0o644 {
		t.Fatal("quyền sai", info.Mode())
	}
	if left, _ := filepath.Glob(filepath.Join(root, "up", ".aris-part-*")); len(left) != 0 {
		t.Fatal("còn tệp tạm", left)
	}
}

func TestWriteChunkRejectsBadInput(t *testing.T) {
	root := t.TempDir()
	var e *RPCError
	code := func(err error) string {
		if !asRPC(err, &e) {
			return ""
		}
		return e.Code
	}
	if _, err := writeChunk(root, "a", "../../x", 0, 1, "a"); code(err) != "BAD_PARAMS" {
		t.Fatal("uploadId xấu", err)
	}
	if _, err := writeChunk(root, "../a", "upload-0002", 0, 1, "a"); code(err) != "PATH_OUTSIDE_ROOT" {
		t.Fatal("ngoài root", err)
	}
	if _, err := writeChunk(root, "a", "upload-0002", 0, maxChunkedWrite+1, "a"); code(err) != "TOO_LARGE" {
		t.Fatal("quá trần", err)
	}
	if _, err := writeChunk(root, "a", "upload-0002", 0, 1, "ab"); code(err) != "BAD_PARAMS" {
		t.Fatal("thừa byte", err)
	}
	if _, err := writeChunk(root, "a", "upload-0003", 0, 8, "aaaa"); err != nil {
		t.Fatal(err)
	}
	if _, err := writeChunk(root, "a", "upload-0003", 2, 8, "bb"); code(err) != "CONFLICT" {
		t.Fatal("sai offset", err)
	}
	// Lỗi thì bỏ tệp tạm: mảnh sau không nối tiếp được nữa.
	if _, err := writeChunk(root, "a", "upload-0003", 4, 8, "bbbb"); code(err) != "CONFLICT" {
		t.Fatal("tệp tạm phải đã bị xoá", err)
	}
	if left, _ := filepath.Glob(filepath.Join(root, ".aris-part-*")); len(left) != 0 {
		t.Fatal("còn tệp tạm", left)
	}
}

func TestWriteChunkCleansStaleParts(t *testing.T) {
	root := t.TempDir()
	stale, fresh := filepath.Join(root, ".aris-part-stale-0001"), filepath.Join(root, ".aris-part-fresh-0001")
	_ = os.WriteFile(stale, []byte("x"), 0o600)
	_ = os.WriteFile(fresh, []byte("x"), 0o600)
	old := time.Now().Add(-2 * time.Hour)
	_ = os.Chtimes(stale, old, old)
	if _, err := writeChunk(root, "a", "upload-0004", 0, 8, "aaaa"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stale); err == nil {
		t.Fatal("tệp tạm cũ phải bị dọn")
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Fatal("tệp tạm mới phải giữ")
	}
}
