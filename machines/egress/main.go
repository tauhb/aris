// aris-egress: proxy HTTP/HTTPS cho máy tính của bot và cổng chuyển tiếp duy nhất về hub.
package main

import (
	"context"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

func main() {
	hub := os.Getenv("ARIS_HUB_ADDR")
	if hub == "" {
		log.Fatal("thiếu ARIS_HUB_ADDR")
	}
	var hostIPs []string
	for _, s := range strings.Split(os.Getenv("ARIS_EGRESS_BLOCK"), ",") {
		if s = strings.TrimSpace(s); s != "" {
			hostIPs = append(hostIPs, s)
		}
	}
	// IP của host (nơi hub chạy) cũng bị chặn với proxy.
	if h, _, err := net.SplitHostPort(hub); err == nil {
		if ips, err := net.DefaultResolver.LookupIP(context.Background(), "ip", h); err == nil {
			for _, ip := range ips {
				hostIPs = append(hostIPs, ip.String())
			}
		}
	}
	d := &net.Dialer{Timeout: 10 * time.Second}
	px := &Proxy{
		Policy: NewPolicy(hostIPs),
		Resolve: func(ctx context.Context, h string) ([]net.IP, error) {
			return net.DefaultResolver.LookupIP(ctx, "ip", h)
		},
		Dial: d.DialContext,
	}
	go forwardHub(":7600", hub, d)
	srv := &http.Server{Addr: ":3128", Handler: px, ReadHeaderTimeout: 15 * time.Second}
	log.Printf("egress: proxy :3128, hub :7600 → %s", hub)
	log.Fatal(srv.ListenAndServe())
}

// forwardHub chuyển TCP thẳng tới hub; đây là ngoại lệ duy nhất được tới host.
func forwardHub(listen, hub string, d *net.Dialer) {
	ln, err := net.Listen("tcp", listen)
	if err != nil {
		log.Fatal(err)
	}
	for {
		c, err := ln.Accept()
		if err != nil {
			continue
		}
		go func() {
			up, err := d.Dial("tcp", hub)
			if err != nil {
				log.Printf("hub: %v", err)
				c.Close()
				return
			}
			pipe(c, up)
		}()
	}
}
