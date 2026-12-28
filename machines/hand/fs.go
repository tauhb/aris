package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxListEntries = 500
	maxReadUTF8    = 1 << 20
	maxReadBase64  = 10 << 20
	maxWrite       = 10 << 20
	// Ghi theo mảnh (fs.writeChunk): cả tệp tối đa 50 MB.
	maxChunkedWrite = 50 << 20
	partPrefix      = ".aris-part-"
	partMaxAge      = time.Hour
	maxMatches      = 200
)

type ListParams struct {
	Path  string `json:"path"`
	Depth int    `json:"depth"`
}
type Entry struct {
	Path  string `json:"path"`
	Type  string `json:"type"`
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"`
}
type ListResult struct {
	Entries   []Entry `json:"entries"`
	Truncated bool    `json:"truncated"`
}

type ReadParams struct {
	Path     string `json:"path"`
	Encoding string `json:"encoding"`
	Offset   int64  `json:"offset"`
	Length   int64  `json:"length"`
}
type ReadResult struct {
	Content  string `json:"content"`
	Size     int64  `json:"size"`
	Encoding string `json:"encoding"`
}

type WriteParams struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	Encoding   string `json:"encoding"`
	CreateDirs bool   `json:"createDirs"`
}
type WriteResult struct {
	Size int64 `json:"size"`
}

type WriteChunkParams struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	Offset     int64  `json:"offset"`
	Total      int64  `json:"total"`
	UploadID   string `json:"uploadId"`
	CreateDirs bool   `json:"createDirs"`
}

var uploadIDPattern = regexp.MustCompile(`^[A-Za-z0-9-]{8,64}$`)

type SearchParams struct {
	Pattern    string `json:"pattern"`
	Path       string `json:"path"`
	Glob       string `json:"glob"`
	MaxResults int    `json:"maxResults"`
}
type Match struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}
type SearchResult struct {
	Matches   []Match `json:"matches"`
	Truncated bool    `json:"truncated"`
}

func notFound(err error) error {
	if errors.Is(err, fs.ErrNotExist) {
		return rpcErr("NOT_FOUND", "không có tệp hoặc thư mục này")
	}
	return err
}

// ResolveResult là kết quả fs.resolve.
type ResolveResult struct {
	Path string `json:"path"`
}

func List(root string, p ListParams) (ListResult, error) {
	base, err := Resolve(root, p.Path)
	if err != nil {
		return ListResult{}, toRPC(err)
	}
	depth := p.Depth
	if depth <= 0 {
		depth = 1
	}
	res := ListResult{Entries: []Entry{}}
	baseDepth := strings.Count(base, string(filepath.Separator))
	err = filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return notFound(err)
		}
		if path == base {
			return nil
		}
		if len(res.Entries) >= maxListEntries {
			res.Truncated = true
			return filepath.SkipAll
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		kind := "file"
		if d.IsDir() {
			kind = "dir"
		} else if d.Type()&fs.ModeSymlink != 0 {
			kind = "link"
		}
		res.Entries = append(res.Entries, Entry{Path: relTo(root, path), Type: kind, Size: info.Size(), Mtime: info.ModTime().Unix()})
		if d.IsDir() && strings.Count(path, string(filepath.Separator))-baseDepth >= depth {
			return filepath.SkipDir
		}
		return nil
	})
	if err != nil {
		return ListResult{}, toRPC(err)
	}
	return res, nil
}

func Read(root string, p ReadParams) (ReadResult, error) {
	path, err := Resolve(root, p.Path)
	if err != nil {
		return ReadResult{}, toRPC(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		return ReadResult{}, toRPC(notFound(err))
	}
	if info.IsDir() {
		return ReadResult{}, rpcErr("BAD_PARAMS", "đây là thư mục, dùng list_files")
	}
	limit := int64(maxReadUTF8)
	if p.Encoding == "base64" {
		limit = maxReadBase64
	}
	length := p.Length
	if length <= 0 || length > limit {
		length = limit
	}
	if p.Offset == 0 && info.Size() > limit && p.Length == 0 {
		return ReadResult{}, rpcErr("TOO_LARGE", "tệp lớn hơn "+strconv.FormatInt(limit>>20, 10)+" MB, đọc theo offset/length")
	}
	f, err := os.Open(path)
	if err != nil {
		return ReadResult{}, toRPC(err)
	}
	defer f.Close()
	buf := make([]byte, length)
	n, _ := f.ReadAt(buf, p.Offset)
	buf = buf[:n]
	if p.Encoding == "base64" {
		return ReadResult{Content: base64.StdEncoding.EncodeToString(buf), Size: info.Size(), Encoding: "base64"}, nil
	}
	if !utf8.Valid(buf) {
		return ReadResult{}, rpcErr("BAD_PARAMS", "tệp nhị phân, đọc với encoding base64")
	}
	return ReadResult{Content: string(buf), Size: info.Size(), Encoding: "utf8"}, nil
}

// createTemp tạo tệp tạm cùng thư mục với đích (để rename không qua ổ khác) với tên không trùng.
func createTemp(path string) (*os.File, error) {
	return os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".aris-tmp-*")
}

func Write(root string, p WriteParams) (WriteResult, error) {
	path, err := Resolve(root, p.Path)
	if err != nil {
		return WriteResult{}, toRPC(err)
	}
	data := []byte(p.Content)
	if p.Encoding == "base64" {
		if data, err = base64.StdEncoding.DecodeString(p.Content); err != nil {
			return WriteResult{}, rpcErr("BAD_PARAMS", "content base64 không hợp lệ")
		}
	}
	if len(data) > maxWrite {
		return WriteResult{}, rpcErr("TOO_LARGE", "tệp vượt 10 MB")
	}
	if p.CreateDirs {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return WriteResult{}, toRPC(err)
		}
	}
	// Ghi ra tệp tạm rồi đổi tên để không bao giờ để lại tệp ghi dở.
	// Tên tạm riêng cho mỗi lần ghi: hai lần ghi cùng đích không đè tệp tạm của nhau.
	f, err := createTemp(path)
	if err != nil {
		return WriteResult{}, toRPC(notFound(err))
	}
	tmp := f.Name()
	if _, err := f.Write(data); err != nil {
		f.Close()
		_ = os.Remove(tmp)
		return WriteResult{}, toRPC(err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return WriteResult{}, toRPC(err)
	}
	// CreateTemp tạo tệp 0600; tệp ghi ra phải đọc được như trước.
	if err := os.Chmod(tmp, 0o644); err != nil {
		_ = os.Remove(tmp)
		return WriteResult{}, toRPC(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return WriteResult{}, toRPC(err)
	}
	return WriteResult{Size: int64(len(data))}, nil
}

// WriteChunk nối một mảnh (base64) vào tệp tạm cùng thư mục; đủ total thì đổi tên thành đích.
// Mảnh sai thứ tự hay lỗi ghi thì bỏ tệp tạm, người gửi làm lại từ đầu.
func WriteChunk(root string, p WriteChunkParams) (WriteResult, error) {
	path, err := Resolve(root, p.Path)
	if err != nil {
		return WriteResult{}, toRPC(err)
	}
	if !uploadIDPattern.MatchString(p.UploadID) {
		return WriteResult{}, rpcErr("BAD_PARAMS", "uploadId không hợp lệ")
	}
	if p.Total > maxChunkedWrite {
		return WriteResult{}, rpcErr("TOO_LARGE", "tệp vượt 50 MB")
	}
	data, err := base64.StdEncoding.DecodeString(p.Content)
	if err != nil {
		return WriteResult{}, rpcErr("BAD_PARAMS", "content base64 không hợp lệ")
	}
	if len(data) > maxWrite || p.Offset < 0 || p.Offset+int64(len(data)) > p.Total {
		return WriteResult{}, rpcErr("BAD_PARAMS", "offset, total hoặc cỡ mảnh không hợp lệ")
	}
	dir := filepath.Dir(path)
	tmp := filepath.Join(dir, partPrefix+p.UploadID)
	var f *os.File
	if p.Offset == 0 {
		if p.CreateDirs {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return WriteResult{}, toRPC(err)
			}
		}
		removeStaleParts(dir)
		f, err = os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if errors.Is(err, fs.ErrExist) {
			return WriteResult{}, rpcErr("CONFLICT", "lần ghi này đã bắt đầu")
		}
		if err != nil {
			return WriteResult{}, toRPC(notFound(err))
		}
	} else {
		// Lstat: tệp tạm phải là tệp thường đúng cỡ, không đi theo liên kết.
		info, err := os.Lstat(tmp)
		if err != nil || !info.Mode().IsRegular() || info.Size() != p.Offset {
			_ = os.Remove(tmp)
			return WriteResult{}, rpcErr("CONFLICT", "mảnh không nối tiếp mảnh trước, ghi lại từ đầu")
		}
		if f, err = os.OpenFile(tmp, os.O_WRONLY|os.O_APPEND, 0o600); err != nil {
			return WriteResult{}, toRPC(err)
		}
	}
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	size := p.Offset + int64(len(data))
	if err == nil && size == p.Total {
		if err = os.Chmod(tmp, 0o644); err == nil {
			err = os.Rename(tmp, path)
		}
	}
	if err != nil {
		_ = os.Remove(tmp)
		return WriteResult{}, toRPC(err)
	}
	return WriteResult{Size: size}, nil
}

// removeStaleParts dọn tệp tạm của những lần ghi bỏ dở quá một giờ.
func removeStaleParts(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), partPrefix) {
			continue
		}
		if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > partMaxAge {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}

func Search(ctx context.Context, root string, p SearchParams) (SearchResult, error) {
	if p.Pattern == "" {
		return SearchResult{}, rpcErr("BAD_PARAMS", "pattern trống")
	}
	base, err := Resolve(root, p.Path)
	if err != nil {
		return SearchResult{}, toRPC(err)
	}
	max := p.MaxResults
	if max <= 0 || max > maxMatches {
		max = maxMatches
	}
	if _, err := exec.LookPath("rg"); err == nil {
		return searchRg(ctx, root, base, p, max)
	}
	return searchWalk(root, base, p, max)
}

func searchRg(ctx context.Context, root, base string, p SearchParams, max int) (SearchResult, error) {
	args := []string{"--line-number", "--no-heading", "--color=never", "--max-columns=300", "-e", p.Pattern}
	if p.Glob != "" {
		args = append(args, "--glob", p.Glob)
	}
	args = append(args, base)
	out, err := exec.CommandContext(ctx, "rg", args...).Output()
	var ee *exec.ExitError
	if err != nil && !(errors.As(err, &ee) && ee.ExitCode() == 1) {
		return SearchResult{}, rpcErr("BAD_PARAMS", "pattern không hợp lệ hoặc không tìm được")
	}
	res := SearchResult{Matches: []Match{}}
	sc := bufio.NewScanner(strings.NewReader(string(out)))
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		parts := strings.SplitN(sc.Text(), ":", 3)
		if len(parts) < 3 {
			continue
		}
		line, _ := strconv.Atoi(parts[1])
		if len(res.Matches) >= max {
			res.Truncated = true
			break
		}
		res.Matches = append(res.Matches, Match{Path: relTo(root, parts[0]), Line: line, Text: parts[2]})
	}
	return res, nil
}

// searchWalk dùng khi máy không có ripgrep (ví dụ máy người dùng).
func searchWalk(root, base string, p SearchParams, max int) (SearchResult, error) {
	re, err := regexp.Compile(p.Pattern)
	if err != nil {
		return SearchResult{}, rpcErr("BAD_PARAMS", "pattern không hợp lệ")
	}
	res := SearchResult{Matches: []Match{}}
	_ = filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if p.Glob != "" {
			if ok, _ := filepath.Match(p.Glob, d.Name()); !ok {
				return nil
			}
		}
		f, err := os.Open(path)
		if err != nil {
			return nil
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		for n := 1; sc.Scan(); n++ {
			if re.MatchString(sc.Text()) {
				if len(res.Matches) >= max {
					res.Truncated = true
					return filepath.SkipAll
				}
				res.Matches = append(res.Matches, Match{Path: relTo(root, path), Line: n, Text: sc.Text()})
			}
		}
		return nil
	})
	return res, nil
}
