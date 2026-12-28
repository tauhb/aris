package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"sync"
)

// Streams giữ các luồng nhị phân (VNC, PTY, CLI) của một phiên kết nối với hub.
// Id do máy cấp, luôn lẻ; dữ liệu đi qua send, kết thúc báo qua end.
type Streams struct {
	mu   sync.Mutex
	next uint32
	by   map[uint32]io.ReadWriteCloser
	send func(id uint32, b []byte) error
	end  func(id uint32)
}

func NewStreams(send func(id uint32, b []byte) error, end func(id uint32)) *Streams {
	return &Streams{next: 1, by: map[uint32]io.ReadWriteCloser{}, send: send, end: end}
}

// Open nhận một luồng đã mở và bắt đầu đẩy dữ liệu của nó về hub.
func (s *Streams) Open(_ context.Context, _ string, conn io.ReadWriteCloser) uint32 {
	s.mu.Lock()
	id := s.next
	s.next += 2
	s.by[id] = conn
	s.mu.Unlock()
	go func() {
		buf := make([]byte, 32<<10)
		for {
			n, err := conn.Read(buf)
			if n > 0 && s.send(id, buf[:n]) != nil {
				break
			}
			if err != nil {
				break
			}
		}
		if s.drop(id) {
			s.end(id)
		}
	}()
	return id
}

func (s *Streams) drop(id uint32) bool {
	s.mu.Lock()
	c, ok := s.by[id]
	delete(s.by, id)
	s.mu.Unlock()
	if ok {
		_ = c.Close()
	}
	return ok
}

func (s *Streams) get(id uint32) (io.ReadWriteCloser, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.by[id]
	if !ok {
		return nil, rpcErr("NOT_FOUND", "luồng đã đóng")
	}
	return c, nil
}

func (s *Streams) Write(id uint32, b []byte) error {
	c, err := s.get(id)
	if err != nil {
		return err
	}
	_, err = c.Write(b)
	return err
}

func (s *Streams) Close(id uint32) { s.drop(id) }

func (s *Streams) CloseAll() {
	s.mu.Lock()
	ids := make([]uint32, 0, len(s.by))
	for id := range s.by {
		ids = append(ids, id)
	}
	s.mu.Unlock()
	for _, id := range ids {
		s.drop(id)
	}
}

type StreamOpenParams struct {
	BotID string `json:"botId"`
	Kind  string `json:"kind"`
	Agent string `json:"agent"`
	// Resume là phiên cần nối lại, cho CLI chỉ nhận phiên qua dòng lệnh.
	Resume string `json:"resume"`
	Cols   int    `json:"cols"`
	Rows   int    `json:"rows"`
}

// touchConn ghi nhận màn đang dùng mỗi khi client VNC gửi dữ liệu.
type touchConn struct {
	net.Conn
	sc *Screen
}

func (c touchConn) Write(b []byte) (int, error) { c.sc.touch(); return c.Conn.Write(b) }

type StreamIDParams struct {
	ID   uint32 `json:"id"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

// dispatchStream xử lý stream.open/resize/close; luồng gắn với phiên kết nối hiện tại.
func dispatchStream(ctx context.Context, root string, pol *Policy, s *Streams, method string, params json.RawMessage) (any, error) {
	switch method {
	case "stream.open":
		p, err := decode[StreamOpenParams](params)
		if err != nil {
			return nil, err
		}
		switch p.Kind {
		case "pty":
			// Terminal tương tác đi vòng qua kiểm lệnh, nên máy ngoài không mở.
			if pol != nil && !pol.Unrestricted {
				return nil, denied("máy này không mở terminal trực tiếp")
			}
			id, err := OpenPTY(ctx, s, root, p.Cols, p.Rows)
			if err != nil {
				return nil, err
			}
			return map[string]uint32{"id": id}, nil
		case "agent":
			id, err := OpenAgent(ctx, s, root, pol, p)
			if err != nil {
				return nil, err
			}
			// ACP cần đường dẫn tuyệt đối của thư mục làm việc khi mở phiên.
			return map[string]any{"id": id, "cwd": agentDir(root, p.BotID)}, nil
		case "vnc":
			if screensFor(root).headless {
				return nil, rpcErr("BAD_PARAMS", "máy này không có màn hình để xem trực tiếp")
			}
			sc, err := screensFor(root).Open(ctx, p.BotID)
			if err != nil {
				return nil, err
			}
			conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", 5900+sc.Display))
			if err != nil {
				return nil, rpcErr("INTERNAL", "nối VNC: "+err.Error())
			}
			return map[string]uint32{"id": s.Open(ctx, "vnc", touchConn{conn, sc})}, nil
		}
		return nil, rpcErr("BAD_PARAMS", "kind phải là vnc, pty hoặc agent")
	case "stream.resize":
		p, err := decode[StreamIDParams](params)
		if err != nil {
			return nil, err
		}
		return map[string]any{}, resizePTY(s, p.ID, p.Cols, p.Rows)
	case "stream.close":
		p, err := decode[StreamIDParams](params)
		if err != nil {
			return nil, err
		}
		s.Close(p.ID)
		return map[string]any{}, nil
	}
	return nil, rpcErr("BAD_PARAMS", "không có method "+method)
}
