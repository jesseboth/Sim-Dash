package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestEndToEnd runs the server link against a real Sim-Dash server. Set SIMDASH_E2E_ADDR (ip:port)
// and SIMDASH_E2E_SECONDS to run it; else it is skipped.
func TestEndToEnd(t *testing.T) {
	addr := os.Getenv("SIMDASH_E2E_ADDR")
	if addr == "" {
		t.Skip("SIMDASH_E2E_ADDR is not set")
	}
	seconds, _ := time.ParseDuration(os.Getenv("SIMDASH_E2E_SECONDS") + "s")
	if seconds <= 0 {
		seconds = time.Minute
	}
	l := newServerLink(newRelayState(config{}), addr, filepath.Join(t.TempDir(), "server.txt"))
	a, fails, logged := "", 0, false
	for end := time.Now().Add(seconds); time.Now().Before(end); {
		time.Sleep(l.step(&a, &fails, &logged))
	}
	l.video.uploadsWG.Wait()
}
