package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

const (
	defaultWebPort  = "3000"
	retryTime       = 10 * time.Second
	discoverTimeout = 2 * time.Second
	failsToForget   = 3 // heartbeats that fail before the relay searches for the server again
)

// serverLink finds the Sim-Dash server and sends a heartbeat. Each answer holds the relay settings.
// Order: [server] address in the ini, then a network search, then the last server found.
type serverLink struct {
	st        *relayState
	pinned    string // [server] address of the ini, as ip:port
	cacheFile string // the last server found
	host      string
	client    *http.Client
	targets   func() []string
	video     *videoWorker
}

func newServerLink(st *relayState, address, cacheFile string) *serverLink {
	host, _ := os.Hostname()
	return &serverLink{
		st:        st,
		pinned:    withPort(address),
		cacheFile: cacheFile,
		host:      host,
		client:    &http.Client{Timeout: 5 * time.Second},
		targets:   broadcastTargets,
		video:     newVideoWorker(),
	}
}

// withPort adds the default web port to an address without a port
func withPort(address string) string {
	address = strings.TrimSpace(address)
	if address == "" {
		return ""
	}
	if _, _, err := net.SplitHostPort(address); err == nil {
		return address
	}
	return net.JoinHostPort(address, defaultWebPort)
}

// findServer gives the server address to use, and how it was found
func (l *serverLink) findServer() (string, string) {
	if l.pinned != "" {
		return l.pinned, "SimDashRelay.ini"
	}
	if f, err := discover(l.targets(), discoverTimeout); err == nil {
		_ = os.WriteFile(l.cacheFile, []byte(f.addr()), 0o644)
		return f.addr(), fmt.Sprintf("network search (%s)", f.Name)
	}
	if b, err := os.ReadFile(l.cacheFile); err == nil && strings.TrimSpace(string(b)) != "" {
		return strings.TrimSpace(string(b)), "last server found"
	}
	return "", ""
}

// heartbeat sends the relay status and gives the settings and the time to the next heartbeat.
// It starts the video work of the answer.
func (l *serverLink) heartbeat(addr string) (*serverSettings, time.Duration, error) {
	v := l.video.report()
	body, _ := json.Marshal(map[string]any{"version": version, "host": l.host, "jobs": l.st.jobs(),
		"deleted": v["deleted"], "failed": v["failed"]})
	resp, err := l.client.Post("http://"+addr+"/relay/heartbeat", "application/json", bytes.NewReader(body))
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, 0, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var answer struct {
		PollSeconds int            `json:"pollSeconds"`
		Settings    serverSettings `json:"settings"`
		Video       videoWork      `json:"video"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&answer); err != nil {
		return nil, 0, err
	}
	l.video.update(addr, answer.Video)
	poll := time.Duration(answer.PollSeconds) * time.Second
	if poll < time.Second || poll > time.Minute {
		poll = retryTime
	}
	return &answer.Settings, poll, nil
}

// step does one link cycle and gives the time to wait before the next one
func (l *serverLink) step(addr *string, fails *int, notFoundLogged *bool) time.Duration {
	if *addr == "" {
		a, how := l.findServer()
		if a == "" {
			if !*notFoundLogged {
				*notFoundLogged = true
				log.Print("No Sim-Dash server found. Set address in [server] of SimDashRelay.ini if this continues.")
			}
			return retryTime
		}
		*notFoundLogged = false
		*addr = a
		log.Printf("Sim-Dash server: %s (%s)", a, how)
	}

	srv, poll, err := l.heartbeat(*addr)
	if err != nil {
		*fails++
		if *fails == 1 {
			log.Printf("Sim-Dash server %s: %v", *addr, err)
		}
		if *fails >= failsToForget && l.pinned == "" {
			*addr, *fails = "", 0
		}
		return retryTime
	}
	if *fails > 0 {
		log.Printf("Sim-Dash server %s: connected again", *addr)
	}
	*fails = 0
	host, _, _ := net.SplitHostPort(*addr)
	l.st.setServer(host, srv)
	return poll
}

func (l *serverLink) run() {
	addr, fails, notFoundLogged := "", 0, false
	for {
		time.Sleep(l.step(&addr, &fails, &notFoundLogged))
	}
}
