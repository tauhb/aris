package main

import (
	"bufio"
	"bytes"
	"fmt"
	"hash/fnv"
	"image"
	"image/jpeg"
	"io"
)

// frameGrid thu khung hình về lưới 128×80 xám, lượng tử 16 mức.
func frameGrid(rgb []byte, w, h int) []byte {
	const gw, gh = 128, 80
	var sum [gw * gh]uint32
	var cnt [gw * gh]uint32
	for y := 0; y < h; y++ {
		gy := y * gh / h
		for x := 0; x < w; x++ {
			i := (y*w + x) * 3
			lum := (uint32(rgb[i])*30 + uint32(rgb[i+1])*59 + uint32(rgb[i+2])*11) / 100
			g := gy*gw + x*gw/w
			sum[g] += lum
			cnt[g]++
		}
	}
	buf := make([]byte, gw*gh)
	for i := range buf {
		if cnt[i] > 0 {
			buf[i] = byte(sum[i]/cnt[i]) >> 4
		}
	}
	return buf
}

// sameFrame coi hai khung là một khi chỉ vài ô của lưới đổi (con trỏ nhấp nháy, caret, đồng hồ),
// nhưng một vùng chữ hay một nút đổi thì là khung mới.
func sameFrame(a, b []byte) bool {
	if len(a) != len(b) || len(a) == 0 {
		return false
	}
	changed := 0
	for i := range a {
		if a[i] != b[i] {
			if changed++; changed > 6 {
				return false
			}
		}
	}
	return true
}

// FrameKey băm lưới của khung (dùng cho kiểm thử và ghi log).
func FrameKey(rgb []byte, w, h int) uint64 {
	f := fnv.New64a()
	_, _ = f.Write(frameGrid(rgb, w, h))
	return f.Sum64()
}

// decodePPM đọc ảnh P6 8 bit do `import ppm:-` xuất ra.
func decodePPM(r io.Reader) (rgb []byte, w, h int, err error) {
	br := bufio.NewReader(r)
	var max int
	var magic string
	if _, err = fmt.Fscan(br, &magic, &w, &h, &max); err != nil {
		return nil, 0, 0, err
	}
	if magic != "P6" || max != 255 {
		return nil, 0, 0, fmt.Errorf("ppm không hỗ trợ: %s %d", magic, max)
	}
	if _, err = br.ReadByte(); err != nil { // một khoảng trắng sau header
		return nil, 0, 0, err
	}
	rgb = make([]byte, w*h*3)
	_, err = io.ReadFull(br, rgb)
	return rgb, w, h, err
}

func toRGBA(rgb []byte, w, h int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for i, j := 0, 0; i < len(rgb); i, j = i+3, j+4 {
		img.Pix[j], img.Pix[j+1], img.Pix[j+2], img.Pix[j+3] = rgb[i], rgb[i+1], rgb[i+2], 255
	}
	return img
}

func encodeJPEGMarked(rgb []byte, w, h, x, y int) ([]byte, error) {
	img := toRGBA(rgb, w, h)
	drawRing(img, x, y)
	var b bytes.Buffer
	err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 70})
	return b.Bytes(), err
}

func encodeJPEG(rgb []byte, w, h int) ([]byte, error) {
	img := toRGBA(rgb, w, h)
	var b bytes.Buffer
	err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 70})
	return b.Bytes(), err
}
