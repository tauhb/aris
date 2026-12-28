package main

import (
	"context"
	"testing"
	"time"
)

func TestDiscoverFrames(t *testing.T) {
	needChrome(t)
	a, b := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	frames := func() *pageFrames {
		t.Helper()
		pf, err := withPage(ctx, s, "b", func(_ *Screen, c *CDP) (*pageFrames, error) { return discoverFrames(ctx, c) })
		if err != nil {
			t.Fatal(err)
		}
		return pf
	}
	origins := func(pf *pageFrames) []string {
		var o []string
		for _, f := range pf.Frames {
			o = append(o, f.Origin)
		}
		return o
	}

	openPage(t, s, a+"/plain.html")
	if pf := frames(); len(pf.Frames) != 1 || pf.Frames[0].Index != 0 || pf.Frames[0].Session != "" || pf.Frames[0].FrameID == "" {
		t.Fatalf("trang thường: %+v", pf.Frames)
	}

	openPage(t, s, a+"/iframe-same.html")
	pf := frames()
	if got := origins(pf); len(got) != 2 || got[0] != a || got[1] != a || len(pf.Target) != 0 || pf.Frames[1].Session != "" {
		t.Fatalf("iframe cùng nguồn phải cùng phiên trang chính: %v, OOPIF %d", got, len(pf.Target))
	}

	openPage(t, s, a+"/iframe-cross.html")
	pf = frames()
	if got := origins(pf); len(got) != 2 || got[1] != b || len(pf.Target) != 1 || pf.Frames[1].Session == "" {
		t.Fatalf("iframe khác nguồn phải là OOPIF (Chrome tắt cách ly site?): %v, OOPIF %d", got, len(pf.Target))
	}
	// Thẻ iframe ở left:40px top:60px, viền mặc định 2px: gốc khung ở (42, 62).
	pt, err := withPage(ctx, s, "b", func(_ *Screen, c *CDP) ([2]float64, error) {
		pf, err := discoverFrames(ctx, c)
		if err != nil {
			return [2]float64{}, err
		}
		x, y, err := pf.offset(ctx, c, pf.Frames[1].Session)
		return [2]float64{x, y}, err
	})
	if err != nil || pt[0] < 41 || pt[0] > 43 || pt[1] < 61 || pt[1] > 63 {
		t.Fatalf("toạ độ khung: %v %v", pt, err)
	}

	openPage(t, s, a+"/iframe-nested.html")
	pf = frames()
	if got := origins(pf); len(got) != 3 || got[0] != a || got[1] != b || got[2] != a || len(pf.Target) != 2 {
		t.Fatalf("iframe lồng hai tầng: %v, OOPIF %d", got, len(pf.Target))
	}
	inner := pf.Frames[2].Session
	if pf.Parent[inner] != pf.Frames[1].Session {
		t.Fatalf("khung trong phải có cha là khung giữa: %+v", pf.Parent)
	}
	if s2, ok := pf.sessionOf(pf.Target[inner]); !ok || s2 != inner {
		t.Fatal("sessionOf phải tìm lại đúng phiên theo targetId")
	}
}

func TestDiscoverFramesInjecting(t *testing.T) {
	needChrome(t)
	a, _ := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	openPage(t, s, a+"/inject.html")
	time.Sleep(3 * time.Second) // để trang chèn đủ nhiều khung
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	start := time.Now()
	pf, err := withPage(ctx, s, "b", func(_ *Screen, c *CDP) (*pageFrames, error) { return discoverFrames(ctx, c) })
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 15*time.Second {
		t.Fatalf("discoverFrames quá lâu: %v", time.Since(start))
	}
	if len(pf.Frames) > maxFrames || len(pf.Target) > maxOOPIF {
		t.Fatalf("vượt trần: %d frame, %d OOPIF", len(pf.Frames), len(pf.Target))
	}
	// Trang vẫn chèn khung sau khi trả về: đọc map lúc đó không được đua với handler (chạy với -race).
	snapshot := len(pf.Target)
	time.Sleep(1500 * time.Millisecond)
	for sess := range pf.Target {
		_ = pf.Parent[sess]
	}
	if len(pf.Target) != snapshot {
		t.Fatal("pf phải bất biến sau khi discoverFrames trả về")
	}
}
