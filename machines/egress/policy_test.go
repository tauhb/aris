package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAllowed(t *testing.T) {
	p := NewPolicy([]string{"192.168.5.2"})
	for _, s := range []string{"10.1.2.3", "172.20.0.1", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "192.168.5.2", "::ffff:10.0.0.1", "fec0::1", "2001::1", "64:ff9b:1::a00:1", "100::1", "::ffff:0:a00:1"} {
		if p.Allowed(net.ParseIP(s)) {
			t.Errorf("%s phải bị chặn", s)
		}
	}
	for _, s := range []string{"93.184.216.34", "2606:2800:220:1::1", "2001:4860:4860::8888", "2001:db9::1"} {
		if !p.Allowed(net.ParseIP(s)) {
			t.Errorf("%s phải được qua", s)
		}
	}
	if NewPolicy([]string{"203.0.113.9"}).Allowed(net.ParseIP("203.0.113.9")) {
		t.Error("IP host thêm vào phải bị chặn")
	}
}

func TestRebinding(t *testing.T) {
	answers := [][]net.IP{{net.ParseIP("1.2.3.4")}, {net.ParseIP("10.0.0.1")}}
	calls := 0
	var dialed []string
	px := &Proxy{
		Policy: NewPolicy(nil),
		Resolve: func(_ context.Context, _ string) ([]net.IP, error) {
			a := answers[calls%2]
			calls++
			return a, nil
		},
		Dial: func(_ context.Context, _, addr string) (net.Conn, error) {
			dialed = append(dialed, addr)
			c, _ := net.Pipe()
			return c, nil
		},
	}
	c, err := px.DialChecked(context.Background(), "rebind.test", "443")
	if err != nil {
		t.Fatal(err)
	}
	c.Close()
	if calls != 1 || len(dialed) != 1 || dialed[0] != "1.2.3.4:443" {
		t.Fatalf("phải dial đúng IP đã kiểm: calls=%d dialed=%v", calls, dialed)
	}
	if _, err := px.DialChecked(context.Background(), "rebind.test", "443"); !errors.Is(err, ErrBlocked) {
		t.Fatalf("lần hai trả IP riêng phải bị chặn, err=%v", err)
	}
	if len(dialed) != 1 {
		t.Fatalf("không được dial IP bị chặn: %v", dialed)
	}
}

func TestPortOnly80and443(t *testing.T) {
	px := &Proxy{Policy: NewPolicy(nil),
		Resolve: func(context.Context, string) ([]net.IP, error) { return []net.IP{net.ParseIP("93.184.216.34")}, nil },
		Dial: func(context.Context, string, string) (net.Conn, error) {
			t.Fatal("không được dial")
			return nil, nil
		}}
	for _, target := range []string{"example.com:22", "example.com:80"} {
		r := httptest.NewRequest(http.MethodConnect, "http://"+target, nil)
		r.Host = target
		w := httptest.NewRecorder()
		px.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Errorf("CONNECT %s → %d, phải 403", target, w.Code)
		}
	}
	r := httptest.NewRequest(http.MethodGet, "http://example.com:8080/", nil)
	w := httptest.NewRecorder()
	px.ServeHTTP(w, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("GET cổng 8080 → %d, phải 403", w.Code)
	}
}

func TestPlainHTTPBlockedHost(t *testing.T) {
	px := &Proxy{Policy: NewPolicy(nil),
		Resolve: func(context.Context, string) ([]net.IP, error) { return []net.IP{net.ParseIP("169.254.169.254")}, nil },
		Dial: func(context.Context, string, string) (net.Conn, error) {
			t.Fatal("không được dial")
			return nil, nil
		}}
	r := httptest.NewRequest(http.MethodGet, "http://metadata.test/", nil)
	w := httptest.NewRecorder()
	px.ServeHTTP(w, r)
	if w.Code != http.StatusForbidden {
		t.Errorf("metadata → %d, phải 403", w.Code)
	}
}
