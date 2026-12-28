package main

import (
	"context"
	"encoding/json"
	"fmt"
)

// legacySnapshotJS là cách đọc trang cũ (querySelectorAll, không thấy shadow DOM đóng và iframe); chỉ dùng khi cây accessibility lỗi.
const legacySnapshotJS = `(() => {
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=option],[role=combobox],[contenteditable=true],[onclick]'
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' }
  const clean = (s) => (s || '').trim().replace(/\s+/g, ' ').slice(0, 80)
  const nameOf = (e) => clean(e.getAttribute('aria-label') || e.labels?.[0]?.innerText || e.innerText || e.placeholder || e.title || e.alt || e.getAttribute('name') || (e.type === 'submit' || e.type === 'button' ? e.value : ''))
  document.querySelectorAll('[data-aris-ref]').forEach((e) => { e.removeAttribute('data-aris-ref') })
  const all = [...document.querySelectorAll(sel)].filter(vis)
  const inView = (e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight }
  const ordered = [...all.filter(inView), ...all.filter((e) => !inView(e))]
  const els = ordered.slice(0, 80).map((e, i) => {
    const ref = 'e' + (i + 1)
    e.setAttribute('data-aris-ref', ref)
    const tag = e.tagName.toLowerCase()
    const role = e.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? (e.type || 'text') : tag)
    let value
    if (tag === 'input' || tag === 'textarea' || tag === 'select') value = e.type === 'password' ? (e.value ? '•••' : '') : e.value
    if (e.type === 'checkbox' || e.type === 'radio') value = e.checked ? 'đã chọn' : 'chưa chọn'
    return { ref, role, name: nameOf(e), value: value ? String(value).slice(0, 80) : undefined }
  })
  const text = document.body ? document.body.innerText.replace(/\n{3,}/g, '\n\n').slice(0, 4000) : ''
  return { url: location.href, title: document.title, elements: els, truncated: all.length > 80, text }
})()`

func legacySnapshot(ctx context.Context, c *CDP) (SnapshotResult, error) {
	var r SnapshotResult
	err := eval(ctx, c, legacySnapshotJS, &r)
	return r, err
}

// legacyHit là phần tử của đường cũ, tìm lại bằng thuộc tính data-aris-ref.
type legacyHit struct {
	c   *CDP
	ref string
}

// box trả tâm phần tử theo ref của đường cũ, cuộn tới nếu cần.
func box(ctx context.Context, c *CDP, ref string) (x, y float64, err error) {
	var b *struct{ X, Y float64 }
	expr := fmt.Sprintf(`(() => { const e = document.querySelector('[data-aris-ref=%q]'); if (!e) return null;
		e.scrollIntoView({block: 'center', inline: 'center'}); const r = e.getBoundingClientRect();
		return {X: r.left + r.width / 2, Y: r.top + r.height / 2} })()`, ref)
	if err := eval(ctx, c, expr, &b); err != nil {
		return 0, 0, err
	}
	if b == nil {
		return 0, 0, expired(ref)
	}
	return b.X, b.Y, nil
}

func (h legacyHit) center(ctx context.Context) (float64, float64, error) { return box(ctx, h.c, h.ref) }

func (h legacyHit) clearForTyping(ctx context.Context) error {
	if _, _, err := box(ctx, h.c, h.ref); err != nil {
		return err
	}
	return eval(ctx, h.c, fmt.Sprintf(`(() => { const e = document.querySelector('[data-aris-ref=%q]'); e.focus();
		if ('value' in e) { e.value = ''; e.dispatchEvent(new Event('input', {bubbles: true})) } else { document.execCommand('selectAll') } })()`, h.ref), nil)
}

func (h legacyHit) selectOption(ctx context.Context, text string) (bool, error) {
	if _, _, err := box(ctx, h.c, h.ref); err != nil {
		return false, err
	}
	var ok bool
	err := eval(ctx, h.c, fmt.Sprintf(`(() => { const e = document.querySelector('[data-aris-ref=%q]');
		const o = [...e.options].find((o) => o.value === %q || o.text.trim() === %q); if (!o) return false;
		e.value = o.value; e.dispatchEvent(new Event('change', {bubbles: true})); return true })()`, h.ref, text, text), &ok)
	return ok, err
}

// fill của đường cũ: điền trong frame chính theo data-aris-ref; giá trị đưa vào JS bằng JSON nên không thoát ra khỏi chuỗi.
func (h legacyHit) fill(ctx context.Context, value string) error {
	if _, _, err := box(ctx, h.c, h.ref); err != nil {
		return err
	}
	v, _ := json.Marshal(value)
	var r string
	if err := eval(ctx, h.c, fmt.Sprintf(`((v) => { const e = document.querySelector('[data-aris-ref=%q]'); if (!e) return 'gone'; const t = e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && ['', 'text', 'password', 'email', 'tel', 'url', 'search', 'number'].includes((e.type || '').toLowerCase())); if (!t && e.isContentEditable && !['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA', 'OPTION'].includes(e.tagName)) return 'editable'; if (!t || e.readOnly || e.disabled) return 'novalue'; e.focus();
		const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value'); if (d && d.set) d.set.call(e, v); else e.value = v;
		e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true})); return 'ok' })(%s)`, h.ref, v), &r); err != nil {
		return rpcErr("INTERNAL", "không điền được ô "+h.ref)
	}
	switch r {
	case "ok":
		return nil
	case "novalue":
		return rpcErr("BAD_PARAMS", "ref "+h.ref+" không phải ô nhập")
	case "editable":
		return rpcErr("BAD_PARAMS", "ref "+h.ref+" là "+freeEditor)
	}
	return expired(h.ref)
}
