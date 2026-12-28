package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// pagesServer phục vụ testdata/pages ở hai site: a = http://127.0.0.1:<p1>, b = http://localhost:<p2>.
// Hai tên máy là hai site nên iframe b trong trang a là iframe khác tiến trình (OOPIF); hai cổng cùng 127.0.0.1 thì không.
func pagesServer(t *testing.T) (a, b string) {
	t.Helper()
	var hostA, hostB string
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, err := os.ReadFile(filepath.Join("testdata", "pages", path.Base(r.URL.Path)))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("content-type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, strings.NewReplacer("{{A}}", hostA, "{{B}}", hostB).Replace(string(data)))
	})
	sa, sb := httptest.NewServer(h), httptest.NewServer(h)
	t.Cleanup(sa.Close)
	t.Cleanup(sb.Close)
	hostA = sa.URL
	hostB = strings.Replace(sb.URL, "127.0.0.1", "localhost", 1)
	return hostA, hostB
}

// needChrome bỏ qua test khi máy không có Chrome/Chromium (đường headless) hay chromium (đường màn hình thật).
func needChrome(t *testing.T) {
	t.Helper()
	if findChrome() != "" {
		return
	}
	if _, err := exec.LookPath("chromium"); err != nil {
		t.Skip("không có Chrome/Chromium")
	}
}

func openPage(t *testing.T, s *Screens, url string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	if _, err := Navigate(ctx, s, NavParams{BotID: "b", URL: url}); err != nil {
		t.Fatal(err)
	}
}

// waitTitle đợi tiêu đề trang chính thành want (postMessage từ khung con tới sau một nhịp).
func waitTitle(t *testing.T, s *Screens, want string) {
	t.Helper()
	ctx := context.Background()
	got := ""
	for i := 0; i < 30; i++ {
		info, err := withPage(ctx, s, "b", func(_ *Screen, c *CDP) (PageInfo, error) { return pageInfo(ctx, c), nil })
		if err == nil {
			got = info.Title
			if got == want {
				return
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("tiêu đề %q, muốn %q", got, want)
}
