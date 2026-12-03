package main

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestParseHere(t *testing.T) {
	from := net.ParseIP("10.0.0.3")
	f, ok := parseHere("SIMDASH-HERE 1 3000 sim server", from)
	if !ok || f != (foundServer{IP: "10.0.0.3", WebPort: 3000, Name: "sim server"}) {
		t.Fatalf("got %+v %v", f, ok)
	}
	for _, bad := range []string{"", "SIMDASH-HERE 2 3000", "SIMDASH-HERE 1 x", "OTHER 1 3000", "SIMDASH-HERE 1 70000"} {
		if _, ok := parseHere(bad, from); ok {
			t.Fatalf("%q must not parse", bad)
		}
	}
}

// A fake server on the loopback address answers the discovery message
func TestDiscover(t *testing.T) {
	srv, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	go func() {
		buf := make([]byte, 64)
		for {
			n, from, err := srv.ReadFromUDP(buf)
			if err != nil {
				return
			}
			if string(buf[:n]) == discoverMsg {
				_, _ = srv.WriteToUDP([]byte("SIMDASH-HERE 1 3123 test"), from)
			}
		}
	}()
	f, err := discover([]string{srv.LocalAddr().String()}, time.Second)
	if err != nil || f != (foundServer{IP: "127.0.0.1", WebPort: 3123, Name: "test"}) {
		t.Fatalf("got %+v %v", f, err)
	}
	if _, err := discover([]string{"127.0.0.1:1"}, 200*time.Millisecond); err == nil {
		t.Fatal("no answer must give an error")
	}
}

func TestWithPort(t *testing.T) {
	for in, want := range map[string]string{"": "", "10.0.0.1": "10.0.0.1:3000", "10.0.0.1:8080": "10.0.0.1:8080", " host ": "host:3000"} {
		if got := withPort(in); got != want {
			t.Fatalf("withPort(%q) = %q, want %q", in, got, want)
		}
	}
}

// The heartbeat sends the job status and applies the settings of the answer
func TestHeartbeatAppliesSettings(t *testing.T) {
	var got map[string]any
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/relay/heartbeat" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = w.Write([]byte(`{"pollSeconds":5,"settings":{"acrally":{"enabled":false,"rate":25}}}`))
	}))
	defer ts.Close()

	st := newRelayState(defaultConfig())
	addr := ts.Listener.Addr().String()
	l := newServerLink(st, addr, filepath.Join(t.TempDir(), "cache"))
	cur, fails, logged := "", 0, false
	if wait := l.step(&cur, &fails, &logged); wait != 5*time.Second {
		t.Fatalf("wait %v", wait)
	}
	if got["version"] != version || got["jobs"] == nil {
		t.Fatalf("heartbeat body %v", got)
	}
	if ac := st.acRally(); ac.Enabled || ac.Rate != 25 || ac.Target != "127.0.0.1:20778" {
		t.Fatalf("settings not applied: %+v", ac)
	}
}

// After failed heartbeats, a found server is searched again; the last server found is the fallback
func TestLinkForgetsAndUsesCache(t *testing.T) {
	dir := t.TempDir()
	cache := filepath.Join(dir, "cache")
	_ = os.WriteFile(cache, []byte("127.0.0.1:1"), 0o644)
	l := newServerLink(newRelayState(defaultConfig()), "", cache)
	l.targets = func() []string { return []string{"127.0.0.1:1"} }

	addr, fails, logged := "", 0, false
	for i := 0; i < failsToForget; i++ {
		l.step(&addr, &fails, &logged)
		if i < failsToForget-1 && addr != "127.0.0.1:1" {
			t.Fatalf("step %d: addr %q, want the cached server", i, addr)
		}
	}
	if addr != "" {
		t.Fatalf("after %d failures the address must be cleared, got %q", failsToForget, addr)
	}
}
