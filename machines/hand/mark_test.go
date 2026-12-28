package main

import (
	"image"
	"testing"
)

func TestDrawRing(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 100, 100))
	drawRing(img, 50, 50)
	c := img.RGBAAt(50+22, 50)
	if c.R != 0xe5 || c.G != 0xa9 {
		t.Fatalf("vòng sai màu: %+v", c)
	}
	if img.RGBAAt(50, 50).A != 0 {
		t.Fatal("tâm vòng phải để trống")
	}
	drawRing(img, 2, 2) // sát mép không được panic
}
