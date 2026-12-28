package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestPairWritesConfig0600(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("ARIS_CONFIG_DIR", filepath.Join(dir, "cfg"))
	var got map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/hand/pair" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		if got["code"] != "ABCDEFGH" {
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"error":"mã sai hoặc hết hạn"}`))
			return
		}
		_, _ = w.Write([]byte(`{"machineId":"m9","token":"tok","hubUrl":"wss://x/hand","target":"device","spaceName":"Nhóm A"}`))
	}))
	defer srv.Close()
	var out strings.Builder
	if err := cmdPair(context.Background(), []string{srv.URL, "ABCD-EFGH", "--name", "Mac của An"}, &out); err != nil {
		t.Fatal(err)
	}
	if got["name"] != "Mac của An" || got["os"] == "" || got["arch"] == "" || got["hostname"] == "" {
		t.Fatalf("body sai: %v", got)
	}
	st, err := os.Stat(filepath.Join(dir, "cfg", "hand.json"))
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatal("hand.json phải có quyền 0600", err)
	}
	hf, err := readHandFile()
	if err != nil || hf.MachineID != "m9" || hf.Token != "tok" || hf.HubURL != "wss://x/hand" || hf.Target != "device" {
		t.Fatalf("%+v %v", hf, err)
	}
	if !strings.Contains(out.String(), "Nhóm A") || !strings.Contains(out.String(), "aris-hand run") {
		t.Fatal(out.String())
	}
	if err := cmdPair(context.Background(), []string{srv.URL, "ZZZZ-ZZZZ"}, &out); err == nil || !strings.Contains(err.Error(), "hết hạn") {
		t.Fatal("mã sai phải báo lỗi từ server", err)
	}
}

func TestRunStopsOnRevoke(t *testing.T) {
	for _, tc := range []struct {
		code websocket.StatusCode
		want error
		hint string
	}{{4403, errRevoked, "ghép lại"}, {4423, errPaused, "Cho phép lại"}, {4424, errSpaceOff, "Cài đặt → Máy tính"}} {
		var conns atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c, err := websocket.Accept(w, r, nil)
			if err != nil {
				return
			}
			conns.Add(1)
			_, _, _ = c.Read(r.Context())
			c.Close(tc.code, "bị chặn")
		}))
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		cfg := Config{URL: "ws" + strings.TrimPrefix(srv.URL, "http"), MachineID: "m1", Token: "t", Root: t.TempDir(), Version: "test"}
		err := Run(ctx, cfg)
		cancel()
		srv.Close()
		if !errors.Is(err, tc.want) {
			t.Fatalf("mã %d: muốn %v, được %v", tc.code, tc.want, err)
		}
		if !strings.Contains(err.Error(), tc.hint) {
			t.Fatalf("mã %d: lời nhắn thiếu %q: %v", tc.code, tc.hint, err)
		}
		if conns.Load() != 1 {
			t.Fatalf("mã %d: không được thử lại, đã nối %d lần", tc.code, conns.Load())
		}
	}
}

func TestHelloExtraSendsRealRoot(t *testing.T) {
	dir := t.TempDir()
	link := filepath.Join(t.TempDir(), "goc")
	if err := os.Symlink(dir, link); err != nil {
		t.Fatal(err)
	}
	ex := helloExtra(Policy{Root: link})
	real, _ := filepath.EvalSymlinks(dir)
	if ex["root"] != real {
		t.Fatalf("root = %v, muốn %s", ex["root"], real)
	}
	if _, ok := ex["policy"]; !ok {
		t.Fatal("thiếu policy")
	}
}
