//go:build !linux

package main

func probeUserNS() bool { return false }
