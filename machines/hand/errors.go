package main

import (
	"errors"
	"io/fs"
	"os"
)

// RPCError mang mã lỗi của giao thức (xem file tổng GĐ 2) về cho hub.
type RPCError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *RPCError) Error() string { return e.Code + ": " + e.Message }

func rpcErr(code, msg string) *RPCError { return &RPCError{Code: code, Message: msg} }

func asRPC(err error, target **RPCError) bool { return errors.As(err, target) }

// toRPC đổi lỗi bất kỳ thành RPCError; lỗi đường dẫn ra ngoài root có mã riêng.
func toRPC(err error) *RPCError {
	var e *RPCError
	if errors.As(err, &e) {
		return e
	}
	if errors.Is(err, ErrOutside) {
		return rpcErr("PATH_OUTSIDE_ROOT", "đường dẫn nằm ngoài thư mục của máy")
	}
	// Lỗi hệ tệp mang đường dẫn tuyệt đối của máy; model chỉ cần biết thao tác nào và vì sao.
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return rpcErr("INTERNAL", pe.Op+": "+pe.Err.Error())
	}
	var le *os.LinkError
	if errors.As(err, &le) {
		return rpcErr("INTERNAL", le.Op+": "+le.Err.Error())
	}
	return rpcErr("INTERNAL", err.Error())
}
