package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log/slog"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

type Config struct {
	URL, MachineID, Token, Root, Version string
	Caps                                 []string
	Policy                               *Policy        // nil: cho phép tất cả (máy sandbox)
	Extra                                map[string]any // trường thêm trong hello
	OnState                              func(state string)
}

var (
	errRevoked  = errors.New("máy đã bị thu hồi, chạy aris-hand pair để ghép lại")
	errPaused   = errors.New("chủ máy đã ngắt máy này, chủ máy bấm \"Cho phép lại\" trong aris")
	errSpaceOff = errors.New("admin space đã tắt loại máy này, nhờ owner/admin bật lại trong Cài đặt → Máy tính")
)

func (cfg Config) state(s string) {
	if cfg.OnState != nil {
		cfg.OnState(s)
	}
}

type inFrame struct {
	T         string          `json:"t"`
	ID        string          `json:"id"`
	Method    string          `json:"method"`
	Params    json.RawMessage `json:"params"`
	TimeoutMs int             `json:"timeoutMs"`
}

type outFrame struct {
	T      string    `json:"t"`
	ID     string    `json:"id"`
	OK     bool      `json:"ok"`
	Result any       `json:"result,omitempty"`
	Error  *RPCError `json:"error,omitempty"`
}

// Run giữ kết nối tới hub cho tới khi ctx kết thúc; mất kết nối thì kết nối lại với backoff tối đa 10 s.
func Run(ctx context.Context, cfg Config) error {
	// Màn hình sống qua các lần mất kết nối, chỉ đóng khi aris-hand dừng.
	defer func() {
		if screens != nil {
			screens.CloseAll()
		}
	}()
	backoff := 500 * time.Millisecond
	for ctx.Err() == nil {
		start := time.Now()
		err := session(ctx, cfg)
		if ctx.Err() != nil {
			return nil
		}
		var ce websocket.CloseError
		if errors.As(err, &ce) {
			switch ce.Code {
			case 4401:
				slog.Error("hub từ chối token, dừng", "machine", cfg.MachineID)
				cfg.state("rejected")
				return err
			case 4403:
				cfg.state("revoked")
				return errRevoked
			case 4423:
				cfg.state("paused")
				return errPaused
			case 4424:
				cfg.state("disabled")
				return errSpaceOff
			}
		}
		cfg.state("disconnected")
		if time.Since(start) > 30*time.Second {
			backoff = 500 * time.Millisecond
		}
		slog.Warn("mất kết nối hub, thử lại", "err", err, "sau", backoff)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, 10*time.Second)
	}
	return nil
}

func session(parent context.Context, cfg Config) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel() // huỷ mọi lệnh đang chạy khi phiên kết thúc
	dialCtx, dialCancel := context.WithTimeout(ctx, 15*time.Second)
	c, _, err := websocket.Dial(dialCtx, cfg.URL, nil)
	dialCancel()
	if err != nil {
		return err
	}
	defer c.CloseNow()
	c.SetReadLimit(16 << 20)

	hm := map[string]any{
		"t": "hello", "machineId": cfg.MachineID, "token": cfg.Token, "version": cfg.Version,
		"os": runtime.GOOS, "arch": runtime.GOARCH, "caps": cfg.Caps,
	}
	for k, v := range cfg.Extra {
		hm[k] = v
	}
	hello, _ := json.Marshal(hm)
	if err := c.Write(ctx, websocket.MessageText, hello); err != nil {
		return err
	}
	welcomeCtx, wc := context.WithTimeout(ctx, 10*time.Second)
	_, data, err := c.Read(welcomeCtx)
	wc()
	if err != nil {
		return err
	}
	var w inFrame
	if json.Unmarshal(data, &w) != nil || w.T != "welcome" {
		return errors.New("hub không gửi welcome")
	}
	slog.Info("đã kết nối hub", "machine", cfg.MachineID)
	cfg.state("connected")

	var wmu sync.Mutex
	reply := func(f outFrame) {
		b, _ := json.Marshal(f)
		wmu.Lock()
		defer wmu.Unlock()
		_ = c.Write(ctx, websocket.MessageText, b)
	}
	// Luồng nhị phân (VNC, PTY) sống trong phiên này; mất kết nối thì đóng hết, màn hình vẫn sống.
	streams := NewStreams(func(id uint32, b []byte) error {
		frame := make([]byte, 4+len(b))
		binary.BigEndian.PutUint32(frame, id)
		copy(frame[4:], b)
		wmu.Lock()
		defer wmu.Unlock()
		return c.Write(ctx, websocket.MessageBinary, frame)
	}, func(id uint32) {
		b, _ := json.Marshal(map[string]any{"t": "stream.end", "id": id})
		wmu.Lock()
		defer wmu.Unlock()
		_ = c.Write(ctx, websocket.MessageText, b)
	})
	defer streams.CloseAll()
	calls := newCallSet()
	for {
		typ, data, err := c.Read(ctx)
		if err != nil {
			return err
		}
		if typ == websocket.MessageBinary {
			if len(data) >= 4 {
				_ = streams.Write(binary.BigEndian.Uint32(data), data[4:])
			}
			continue
		}
		var f inFrame
		if json.Unmarshal(data, &f) != nil {
			continue
		}
		if f.T == "stream.end" {
			var e struct {
				ID uint32 `json:"id"`
			}
			if json.Unmarshal(data, &e) == nil {
				streams.Close(e.ID)
			}
			continue
		}
		if f.T == "cancel" {
			// id lạ (lời gọi đã xong, hoặc chưa từng có) thì bỏ qua.
			calls.cancel(f.ID)
			continue
		}
		if f.T != "call" {
			continue
		}
		// Đăng ký ngay trong vòng đọc, trước khi chạy goroutine: cancel đến sau call không lọt qua khe.
		baseCtx, release := ctx, func() {}
		if !strings.HasPrefix(f.Method, "stream.") {
			baseCtx, release = calls.register(ctx, f.ID)
		}
		go func(f inFrame) {
			defer release()
			callCtx := baseCtx
			if f.TimeoutMs > 0 {
				var cc context.CancelFunc
				callCtx, cc = context.WithTimeout(baseCtx, time.Duration(f.TimeoutMs)*time.Millisecond)
				defer cc()
			}
			var res any
			var err error
			if strings.HasPrefix(f.Method, "stream.") {
				res, err = dispatchStream(ctx, cfg.Root, cfg.Policy, streams, f.Method, f.Params)
			} else {
				res, err = dispatch(callCtx, cfg.Root, cfg.Policy, f.Method, f.Params)
			}
			if err != nil {
				reply(outFrame{T: "result", ID: f.ID, OK: false, Error: toRPC(err)})
				return
			}
			reply(outFrame{T: "result", ID: f.ID, OK: true, Result: res})
		}(f)
	}
}

// callSet giữ CancelFunc của các lời gọi đang chạy trong một phiên để frame cancel huỷ đúng lời gọi.
// Method stream.* không đăng ký ở đây: chúng sống theo ngữ cảnh phiên.
type callSet struct {
	mu sync.Mutex
	m  map[string]*callEntry
}

type callEntry struct{ cancel context.CancelFunc }

func newCallSet() *callSet { return &callSet{m: map[string]*callEntry{}} }

// register trả ngữ cảnh con của parent cho lời gọi id và hàm gỡ đăng ký (gọi khi lời gọi xong).
func (s *callSet) register(parent context.Context, id string) (context.Context, func()) {
	ctx, cancel := context.WithCancel(parent)
	e := &callEntry{cancel: cancel}
	s.mu.Lock()
	s.m[id] = e
	s.mu.Unlock()
	return ctx, func() {
		s.mu.Lock()
		// Chỉ xoá nếu vẫn là của lời gọi này (id trùng đăng ký lại thì giữ cái mới).
		if s.m[id] == e {
			delete(s.m, id)
		}
		s.mu.Unlock()
		cancel()
	}
}

func (s *callSet) cancel(id string) {
	s.mu.Lock()
	e := s.m[id]
	s.mu.Unlock()
	if e != nil {
		e.cancel()
	}
}
