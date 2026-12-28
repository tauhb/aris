package main

import (
	"image"
	"image/color"
)

var markColor = color.RGBA{0xe5, 0xa9, 0x3b, 0xff}

// drawRing vẽ vòng chỉ tay đường kính 44 px, nét 3 px, tâm (cx, cy).
func drawRing(img *image.RGBA, cx, cy int) {
	for y := cy - 25; y <= cy+25; y++ {
		for x := cx - 25; x <= cx+25; x++ {
			d2 := (x-cx)*(x-cx) + (y-cy)*(y-cy)
			if d2 >= 20*20 && d2 <= 23*23 && image.Pt(x, y).In(img.Rect) {
				img.SetRGBA(x, y, markColor)
			}
		}
	}
}
