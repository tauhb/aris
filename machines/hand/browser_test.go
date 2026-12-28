package main

import (
	"context"
	"os/exec"
	"testing"
)

func TestSnapshotAndClick(t *testing.T) {
	if _, err := exec.LookPath("chromium"); err != nil {
		t.Skip("không có chromium")
	}
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	page := "data:text/html;charset=utf-8,<input aria-label='Tên'><button onclick=\"document.title='da bam '+document.querySelector('input').value\">Gửi</button>"
	if _, err := Navigate(ctx, s, NavParams{BotID: "b", URL: page}); err != nil {
		t.Fatal(err)
	}
	snap, err := Snapshot(ctx, s, BotParams{BotID: "b"})
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Elements) != 2 || snap.Elements[1].Name != "Gửi" {
		t.Fatalf("%+v", snap.Elements)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: snap.Elements[0].Ref, Action: "type", Text: "An"}); err != nil {
		t.Fatal(err)
	}
	r, err := Act(ctx, s, ActParams{BotID: "b", Ref: snap.Elements[1].Ref, Action: "click"})
	if err != nil || r.Title != "da bam An" {
		t.Fatalf("%v %+v", err, r)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: "e99", Action: "click"}); err == nil {
		t.Fatal("ref không có phải báo lỗi")
	}
	if _, err := Navigate(ctx, s, NavParams{BotID: "b", URL: "javascript:alert(1)"}); err == nil {
		t.Fatal("url javascript: phải bị từ chối")
	}
}
