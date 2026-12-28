package main

import (
	"bytes"
	"context"
	"io"
	"net"
	"sync"
	"testing"
	"time"
)

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	end := time.Now().Add(5 * time.Second)
	for time.Now().Before(end) {
		if ok() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("hết giờ chờ")
}

func TestStreamRoundTrip(t *testing.T) {
	var got [][]byte
	var mu sync.Mutex
	s := NewStreams(func(id uint32, b []byte) error {
		mu.Lock()
		got = append(got, append([]byte(nil), b...))
		mu.Unlock()
		return nil
	}, func(uint32) {})
	a, b := net.Pipe()
	id := s.Open(context.Background(), "test", a)
	if id%2 != 1 {
		t.Fatal("id do máy cấp phải lẻ")
	}
	go func() {
		buf := make([]byte, 5)
		_, _ = io.ReadFull(b, buf)
		_, _ = b.Write([]byte("pong"))
	}()
	if err := s.Write(id, []byte("ping!")); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { mu.Lock(); defer mu.Unlock(); return len(got) == 1 && string(got[0]) == "pong" })
	s.Close(id)
	if err := s.Write(id, []byte("x")); err == nil {
		t.Fatal("luồng đã đóng phải báo lỗi")
	}
}

func TestPTYEcho(t *testing.T) {
	out := make(chan []byte, 64)
	s := NewStreams(func(_ uint32, b []byte) error { out <- append([]byte(nil), b...); return nil }, func(uint32) {})
	defer s.CloseAll()
	id, err := OpenPTY(context.Background(), s, t.TempDir(), 80, 24)
	if err != nil {
		t.Fatal(err)
	}
	if err := resizePTY(s, id, 100, 30); err != nil {
		t.Fatal(err)
	}
	_ = s.Write(id, []byte("echo xin-chao-$((40+2))\n"))
	deadline := time.After(5 * time.Second)
	var acc []byte
	for !bytes.Contains(acc, []byte("xin-chao-42")) {
		select {
		case b := <-out:
			acc = append(acc, b...)
		case <-deadline:
			t.Fatalf("không thấy kết quả: %q", acc)
		}
	}
}
