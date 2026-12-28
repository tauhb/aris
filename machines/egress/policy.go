package main

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"sync"
	"time"
)

// Dải không cho máy tới: mạng riêng, loopback, link-local/metadata, CGNAT, dải đặc biệt.
// Giữ cùng danh sách với packages/contracts/src/model-egress.ts.
var blockedCIDRs = []string{
	"10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
	"127.0.0.0/8", "169.254.0.0/16", "100.64.0.0/10", "0.0.0.0/8",
	"192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
	"168.63.129.16/32", "224.0.0.0/4", "240.0.0.0/4",
	"::1/128", "fc00::/7", "fe80::/10", "::/96", "64:ff9b::/96", "2002::/16", "ff00::/8",
	"fec0::/10", "2001::/32", "64:ff9b:1::/48", "100::/64", "::ffff:0:0:0/96",
}

var ErrBlocked = errors.New("blocked")

type Policy struct {
	nets []*net.IPNet
	host map[string]bool
}

// NewPolicy nhận thêm IP của host Docker để chặn.
func NewPolicy(hostIPs []string) *Policy {
	p := &Policy{host: map[string]bool{}}
	for _, c := range blockedCIDRs {
		_, n, _ := net.ParseCIDR(c)
		p.nets = append(p.nets, n)
	}
	for _, s := range hostIPs {
		if ip := net.ParseIP(s); ip != nil {
			p.host[norm(ip).String()] = true
		}
	}
	return p
}

func norm(ip net.IP) net.IP {
	if v4 := ip.To4(); v4 != nil {
		return v4
	}
	return ip
}

func (p *Policy) Allowed(ip net.IP) bool {
	if ip == nil {
		return false
	}
	ip = norm(ip)
	if ip.IsMulticast() || p.host[ip.String()] {
		return false
	}
	for _, n := range p.nets {
		if n.Contains(ip) {
			return false
		}
	}
	return true
}

type Proxy struct {
	Policy  *Policy
	Resolve func(ctx context.Context, host string) ([]net.IP, error)
	Dial    func(ctx context.Context, network, addr string) (net.Conn, error)
	rp      *httputil.ReverseProxy
	once    sync.Once
}

func blocked(host, ip, reason string) error {
	log.Printf("blocked host=%s ip=%s reason=%s", host, ip, reason)
	return ErrBlocked
}

// DialChecked phân giải một lần, kiểm từng IP rồi dial đúng IP đã kiểm (chống DNS rebinding).
func (px *Proxy) DialChecked(ctx context.Context, host, port string) (net.Conn, error) {
	if port != "80" && port != "443" {
		return nil, blocked(host, "-", "port")
	}
	var ips []net.IP
	if ip := net.ParseIP(host); ip != nil {
		ips = []net.IP{ip}
	} else {
		var err error
		if ips, err = px.Resolve(ctx, host); err != nil {
			return nil, err
		}
	}
	var lastErr error
	for _, ip := range ips {
		if !px.Policy.Allowed(ip) {
			lastErr = blocked(host, ip.String(), "range")
			continue
		}
		c, err := px.Dial(ctx, "tcp", net.JoinHostPort(ip.String(), port))
		if err == nil {
			return c, nil
		}
		lastErr = err
	}
	if lastErr == nil {
		lastErr = blocked(host, "-", "no-address")
	}
	return nil, lastErr
}

func (px *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodConnect {
		px.connect(w, r)
		return
	}
	if r.URL.Scheme != "http" || r.URL.Host == "" || (r.URL.Port() != "" && r.URL.Port() != "80") {
		_ = blocked(r.URL.Host, "-", "port")
		http.Error(w, "chỉ cho cổng 80 và 443", http.StatusForbidden)
		return
	}
	px.once.Do(func() {
		tr := &http.Transport{
			Proxy: nil, MaxIdleConns: 64, IdleConnTimeout: 60 * time.Second,
			DialContext: func(ctx context.Context, _, addr string) (net.Conn, error) {
				h, p, err := net.SplitHostPort(addr)
				if err != nil {
					return nil, err
				}
				return px.DialChecked(ctx, h, p)
			},
		}
		px.rp = &httputil.ReverseProxy{
			Rewrite:   func(pr *httputil.ProxyRequest) { pr.Out.URL = pr.In.URL; pr.Out.Host = pr.In.Host },
			Transport: tr,
			ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
				if errors.Is(err, ErrBlocked) {
					http.Error(w, "bị chặn", http.StatusForbidden)
					return
				}
				http.Error(w, "không kết nối được", http.StatusBadGateway)
			},
		}
	})
	px.rp.ServeHTTP(w, r)
}

func (px *Proxy) connect(w http.ResponseWriter, r *http.Request) {
	host, port, err := net.SplitHostPort(r.Host)
	if err != nil || port != "443" {
		_ = blocked(r.Host, "-", "port")
		http.Error(w, "chỉ cho cổng 443", http.StatusForbidden)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	up, err := px.DialChecked(ctx, host, port)
	cancel()
	if errors.Is(err, ErrBlocked) {
		http.Error(w, "bị chặn", http.StatusForbidden)
		return
	}
	if err != nil {
		http.Error(w, "không kết nối được", http.StatusBadGateway)
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		up.Close()
		http.Error(w, "không hijack được", http.StatusInternalServerError)
		return
	}
	down, buf, err := hj.Hijack()
	if err != nil {
		up.Close()
		return
	}
	_, _ = down.Write([]byte("HTTP/1.1 200 Connection established\r\n\r\n"))
	if n := buf.Reader.Buffered(); n > 0 {
		b, _ := buf.Reader.Peek(n)
		_, _ = up.Write(b)
	}
	pipe(down, up)
}

// pipe chép hai chiều tới khi một bên đóng.
func pipe(a, b net.Conn) {
	done := make(chan struct{}, 2)
	cp := func(dst, src net.Conn) { _, _ = io.Copy(dst, src); done <- struct{}{} }
	go cp(a, b)
	go cp(b, a)
	<-done
	a.Close()
	b.Close()
	<-done
}
