package main

import (
	"bytes"
	"fmt"
	"testing"
)

func TestFrameKeyIgnoresTinyNoise(t *testing.T) {
	a := make([]byte, 1024*640*3)
	b := append([]byte(nil), a...)
	b[5] = 3 // nhiễu nhỏ ở một điểm ảnh
	c := append([]byte(nil), a...)
	for i := 0; i < len(c)/2; i++ {
		c[i] = 200 // nửa màn đổi
	}
	if FrameKey(a, 1024, 640) != FrameKey(b, 1024, 640) {
		t.Fatal("nhiễu nhỏ không được coi là khung mới")
	}
	if FrameKey(a, 1024, 640) == FrameKey(c, 1024, 640) {
		t.Fatal("khung đổi phải có khoá khác")
	}
}

func TestDecodePPMAndJPEG(t *testing.T) {
	px := bytes.Repeat([]byte{10, 20, 30}, 4*2)
	in := append([]byte(fmt.Sprintf("P6\n4 2\n255\n")), px...)
	rgb, w, h, err := decodePPM(bytes.NewReader(in))
	if err != nil || w != 4 || h != 2 || !bytes.Equal(rgb, px) {
		t.Fatalf("%v %d %d", err, w, h)
	}
	j, err := encodeJPEG(rgb, w, h)
	if err != nil || len(j) < 100 || j[0] != 0xFF || j[1] != 0xD8 {
		t.Fatalf("jpeg sai: %v", err)
	}
}

func TestSameFrameIgnoresCaret(t *testing.T) {
	a := make([]byte, 1024*640*3)
	for i := range a {
		a[i] = 255
	}
	b := append([]byte(nil), a...)
	for y := 300; y < 320; y++ { // caret 2px × 20px
		for x := 500; x < 502; x++ {
			i := (y*1024 + x) * 3
			b[i], b[i+1], b[i+2] = 0, 0, 0
		}
	}
	c := append([]byte(nil), a...)
	for y := 200; y < 260; y++ { // một dòng chữ mới
		for x := 100; x < 700; x++ {
			if x%3 == 0 {
				i := (y*1024 + x) * 3
				c[i], c[i+1], c[i+2] = 0, 0, 0
			}
		}
	}
	ga, gb, gc := frameGrid(a, 1024, 640), frameGrid(b, 1024, 640), frameGrid(c, 1024, 640)
	if !sameFrame(ga, gb) {
		t.Fatal("caret nhấp nháy không được coi là khung mới")
	}
	if sameFrame(ga, gc) {
		t.Fatal("dòng chữ mới phải là khung mới")
	}
}
