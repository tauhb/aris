package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestSnapshotPages(t *testing.T) {
	needChrome(t)
	a, b := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	cases := []struct {
		page, button, typeInto, want string
		framed                       bool   // nút nằm ở frame khác: ref dạng f<n>:e<m>
		text                         string // chữ phải có trong snapshot
	}{
		{"plain.html", "Gửi", "Tên", "da bam An", false, "Trang thường"},
		{"shadow-open.html", "Lưu nháp", "", "da luu", false, "Bản nháp đơn hàng"},
		{"shadow-closed.html", "Xoá giỏ", "", "da xoa", false, ""},
		{"shadow-nested.html", "Gửi đơn", "", "da gui", false, "Tầng ba"},
		{"iframe-same.html", "Đặt hàng", "Tên khách", "dat hang An", true, "--- khung: " + a + " ---\nPhiếu đặt hàng"},
		{"iframe-cross.html", "Đặt hàng", "Tên khách", "dat hang An", true, "--- khung: " + b + " ---\nPhiếu đặt hàng"},
		{"iframe-nested.html", "Đặt hàng", "Tên khách", "dat hang An", true, "Khung giữa"},
		{"shadow-in-iframe.html", "Xác nhận", "", "da xac nhan", true, "Xác nhận đơn"},
	}
	for _, tc := range cases {
		t.Run(tc.page, func(t *testing.T) {
			openPage(t, s, a+"/"+tc.page)
			snap, err := Snapshot(ctx, s, BotParams{BotID: "b"})
			if err != nil || snap.Degraded {
				t.Fatalf("%v degraded=%v", err, snap.Degraded)
			}
			find := func(role, name string) Element {
				t.Helper()
				for _, e := range snap.Elements {
					if e.Role == role && e.Name == name {
						return e
					}
				}
				t.Fatalf("không thấy %s %q trong %+v", role, name, snap.Elements)
				return Element{}
			}
			for _, e := range snap.Elements {
				if strings.Contains(e.Value, "bi-mat") {
					t.Fatal("lộ giá trị ô mật khẩu")
				}
			}
			btn := find("button", tc.button)
			if tc.framed != strings.HasPrefix(btn.Ref, "f") {
				t.Fatalf("ref %q", btn.Ref)
			}
			// Phần tử ngoài frame chính mang origin của khung (fill_secret kiểm), phần tử frame chính thì không.
			wantOrigin := map[string]string{"iframe-same.html": a, "iframe-cross.html": b, "iframe-nested.html": a, "shadow-in-iframe.html": b}[tc.page]
			if btn.Origin != wantOrigin {
				t.Fatalf("origin của %q là %q, muốn %q", btn.Ref, btn.Origin, wantOrigin)
			}
			if tc.text != "" && !strings.Contains(snap.Text, tc.text) {
				t.Fatalf("chữ trang thiếu %q:\n%s", tc.text, snap.Text)
			}
			secret := map[string]string{"plain.html": "Mật khẩu", "shadow-closed.html": "Mật khẩu giỏ", "iframe-same.html": "Mật khẩu khung",
				"iframe-cross.html": "Mật khẩu khung", "iframe-nested.html": "Mật khẩu khung"}[tc.page]
			if secret != "" && find("textbox", secret).Value != "•••" {
				t.Fatalf("ô %s phải hiện •••", secret)
			}
			if tc.typeInto != "" {
				if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: find("textbox", tc.typeInto).Ref, Action: "type", Text: "An"}); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: btn.Ref, Action: "click"}); err != nil {
				t.Fatal(err)
			}
			waitTitle(t, s, tc.want)
		})
	}
}

func TestSnapshotRefExpiryAndLegacy(t *testing.T) {
	needChrome(t)
	a, _ := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	openPage(t, s, a+"/iframe-cross.html")
	snap, err := Snapshot(ctx, s, BotParams{BotID: "b"})
	if err != nil {
		t.Fatal(err)
	}
	ref := ""
	for _, e := range snap.Elements {
		if strings.HasPrefix(e.Ref, "f") {
			ref = e.Ref
		}
	}
	if ref == "" {
		t.Fatalf("không có ref của khung: %+v", snap.Elements)
	}
	// Trang mới: ref cũ hết hạn.
	openPage(t, s, a+"/plain.html")
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: ref, Action: "click"}); err == nil || !strings.Contains(err.Error(), "hết hạn") {
		t.Fatalf("ref cũ phải hết hạn: %v", err)
	}
	// Ref không có trong bảng của snapshot mới nhất.
	if _, err := Snapshot(ctx, s, BotParams{BotID: "b"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: "e99", Action: "click"}); err == nil || !strings.Contains(err.Error(), "hết hạn") {
		t.Fatalf("ref không có phải báo hết hạn: %v", err)
	}
	// Đường dự phòng: cây accessibility lỗi thì dùng cách cũ, báo degraded, vẫn bấm được.
	forceLegacy.Store(true)
	defer forceLegacy.Store(false)
	old, err := Snapshot(ctx, s, BotParams{BotID: "b"})
	if err != nil || !old.Degraded || len(old.Elements) != 3 {
		t.Fatalf("%v %+v", err, old)
	}
	if old.Elements[1].Value != "•••" {
		t.Fatalf("đường cũ cũng che ô mật khẩu: %+v", old.Elements[1])
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: old.Elements[0].Ref, Action: "type", Text: "An"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: old.Elements[2].Ref, Action: "click"}); err != nil {
		t.Fatal(err)
	}
	waitTitle(t, s, "da bam An")
}

// Ref của trang trước phải hết hạn khi trang chuyển không qua browser_navigate (click link), cả cùng site và sang site khác:
// backendNodeId của tài liệu mới có thể trùng số với nút khác.
func TestSnapshotRefAfterLinkNav(t *testing.T) {
	needChrome(t)
	a, _ := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	for _, legacy := range []bool{false, true} {
		for _, link := range []string{"Cùng site", "Khác site"} {
			forceLegacy.Store(legacy)
			openPage(t, s, a+"/link-cross.html")
			snap, err := Snapshot(ctx, s, BotParams{BotID: "b"})
			if err != nil || snap.Degraded != legacy {
				t.Fatalf("%v degraded=%v", err, snap.Degraded)
			}
			ref := ""
			for _, e := range snap.Elements {
				if e.Name == link {
					ref = e.Ref
				}
			}
			if ref == "" {
				t.Fatalf("không thấy link %q: %+v", link, snap.Elements)
			}
			if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: ref, Action: "click"}); err != nil {
				t.Fatal(err)
			}
			waitTitle(t, s, "thuong")
			for _, r := range []string{ref, "e1", "e2", "e3"} {
				if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: r, Action: "click"}); err == nil || !strings.Contains(err.Error(), "hết hạn") {
					t.Fatalf("legacy=%v %s: ref %s cũ phải hết hạn: %v", legacy, link, r, err)
				}
			}
		}
	}
	forceLegacy.Store(false)
}

// Ref lạ ở bảng đường cũ không được chèn vào JS của trang.
func TestLegacyRefRejected(t *testing.T) {
	needChrome(t)
	a, _ := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	openPage(t, s, a+"/plain.html")
	forceLegacy.Store(true)
	defer forceLegacy.Store(false)
	if _, err := Snapshot(ctx, s, BotParams{BotID: "b"}); err != nil {
		t.Fatal(err)
	}
	bad := `e1"]'),document.title='pwn',document.querySelector('[x="`
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: bad, Action: "click"}); err == nil || !strings.Contains(err.Error(), "hết hạn") {
		t.Fatalf("ref lạ phải bị từ chối: %v", err)
	}
	waitTitle(t, s, "thuong")
}

// Trần ứng viên đếm cả nút không có hộp: trang 2.000 nút 0×0 không được tốn 2.000 lời gọi CDP.
func TestSnapshotProbeCap(t *testing.T) {
	needChrome(t)
	a, _ := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	openPage(t, s, a+"/many-hidden.html")
	type out struct {
		r     SnapshotResult
		calls int64
	}
	o, err := withPage(ctx, s, "b", func(_ *Screen, c *CDP) (out, error) {
		r, _, err := axSnapshot(ctx, c)
		return out{r, c.calls.Load()}, err
	})
	if err != nil {
		t.Fatal(err)
	}
	if !o.r.Truncated || o.calls > maxCandidates+60 {
		t.Fatalf("truncated=%v, %d lời gọi CDP", o.r.Truncated, o.calls)
	}
}

// Hết giờ giữa chừng: báo TIMEOUT, không trả snapshot thiếu, không thay bảng ref.
func TestSnapshotTimeout(t *testing.T) {
	needChrome(t)
	a, _ := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	openPage(t, s, a+"/many-hidden.html")
	ctx := context.Background()
	if _, err := Snapshot(ctx, s, BotParams{BotID: "b"}); err != nil {
		t.Fatal(err)
	}
	sc, _ := s.Open(ctx, "b")
	sc.mu.Lock()
	before := sc.refs
	sc.mu.Unlock()
	short, cancel := context.WithTimeout(ctx, 150*time.Millisecond)
	defer cancel()
	if _, err := Snapshot(short, s, BotParams{BotID: "b"}); err == nil || !strings.Contains(err.Error(), "quá giờ") {
		t.Fatalf("phải báo quá giờ: %v", err)
	}
	sc.mu.Lock()
	defer sc.mu.Unlock()
	if sc.refs != before {
		t.Fatal("snapshot hỏng không được thay bảng ref")
	}
}

// fill đặt giá trị thẳng vào nút theo ref (fill_secret dùng), cả trong khung khác tiến trình và ở đường cũ;
// tài liệu của nút đổi origin so với lúc chụp thì không điền.
func TestFillAction(t *testing.T) {
	needChrome(t)
	a, _ := pagesServer(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	refOf := func(snap SnapshotResult, role, name string) string {
		t.Helper()
		for _, e := range snap.Elements {
			if e.Role == role && e.Name == name {
				return e.Ref
			}
		}
		t.Fatalf("không thấy %s %q: %+v", role, name, snap.Elements)
		return ""
	}
	openPage(t, s, a+"/iframe-cross.html")
	snap, err := Snapshot(ctx, s, BotParams{BotID: "b"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: refOf(snap, "textbox", "Tên khách"), Action: "fill", Text: "An"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: refOf(snap, "button", "Đặt hàng"), Action: "click"}); err != nil {
		t.Fatal(err)
	}
	waitTitle(t, s, "dat hang An")

	// Giả lập tài liệu đã đổi origin: bảng ghi origin khác thì fill báo hết hạn, ô không đổi.
	pw := refOf(snap, "textbox", "Mật khẩu khung")
	sc, _ := s.Open(ctx, "b")
	sc.mu.Lock()
	rt := sc.refs.Refs[pw]
	rt.Origin = "https://khac.vn"
	sc.refs.Refs[pw] = rt
	sc.mu.Unlock()
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: pw, Action: "fill", Text: "lo-ra"}); err == nil || !strings.Contains(err.Error(), "hết hạn") {
		t.Fatalf("origin lệch phải hết hạn: %v", err)
	}

	// Đường cũ.
	openPage(t, s, a+"/plain.html")
	forceLegacy.Store(true)
	defer forceLegacy.Store(false)
	old, err := Snapshot(ctx, s, BotParams{BotID: "b"})
	if err != nil || !old.Degraded {
		t.Fatalf("%v %+v", err, old)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: old.Elements[0].Ref, Action: "fill", Text: `An"'\`}); err != nil {
		t.Fatal(err)
	}
	if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: old.Elements[2].Ref, Action: "click"}); err != nil {
		t.Fatal(err)
	}
	waitTitle(t, s, `da bam An"'\`)
}

// fill chỉ điền ô nhập thật: ô readonly, ô bị khoá và checkbox bị từ chối (BAD_PARAMS), contenteditable có lỗi riêng, ô thường vẫn điền được.
func TestFillRejectsNonTextInputs(t *testing.T) {
	needChrome(t)
	s := NewScreens(t.TempDir())
	defer s.CloseAll()
	ctx := context.Background()
	a, _ := pagesServer(t)
	for _, legacy := range []bool{false, true} {
		forceLegacy.Store(legacy)
		openPage(t, s, a+"/fill-kinds.html")
		snap, err := Snapshot(ctx, s, BotParams{BotID: "b"})
		if err != nil {
			forceLegacy.Store(false)
			t.Fatal(err)
		}
		ref := func(name string) string {
			for _, e := range snap.Elements {
				if e.Name == name {
					return e.Ref
				}
			}
			t.Fatalf("legacy=%v không thấy %q: %+v", legacy, name, snap.Elements)
			return ""
		}
		// Ô điều khiển nằm trong vùng contenteditable thừa hưởng isContentEditable: vẫn phải bị từ chối, không được thành "ô soạn thảo tự do".
		for _, name := range []string{"Chỉ đọc", "Đồng ý", "Hộp trong", "Chọn trong", "Nút trong"} {
			if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: ref(name), Action: "fill", Text: "lo-ra"}); err == nil || !strings.Contains(err.Error(), "không phải ô nhập") {
				t.Fatalf("legacy=%v %q phải bị từ chối: %v", legacy, name, err)
			}
		}
		// contenteditable sửa được nhưng không có value: mã riêng để runtime biết được phép gõ phím.
		if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: ref("Soạn thư"), Action: "fill", Text: "lo-ra"}); err == nil || !strings.Contains(err.Error(), freeEditor) || strings.Contains(err.Error(), "không phải ô nhập") {
			t.Fatalf("legacy=%v contenteditable phải trả lỗi ô soạn thảo tự do: %v", legacy, err)
		}
		if _, err := Act(ctx, s, ActParams{BotID: "b", Ref: ref("Thường"), Action: "fill", Text: "An"}); err != nil {
			t.Fatalf("legacy=%v %v", legacy, err)
		}
	}
	forceLegacy.Store(false)
}
