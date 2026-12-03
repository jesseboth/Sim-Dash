package main

import (
	"net"
	"strconv"
	"sync"
)

const version = "1.1.0"

// serverSettings is the relay settings from Sim-Dash. A missing value keeps the default.
type serverSettings struct {
	ACRally struct {
		Enabled *bool `json:"enabled"`
		Rate    *int  `json:"rate"`
	} `json:"acrally"`
}

// acRallyRun is the AC Rally setting in use: the ini, else Sim-Dash, else the default
type acRallyRun struct {
	Enabled bool
	Target  string // ip:port; empty while no Sim-Dash server is known
	Rate    int
}

func effectiveACRally(ini acRallyConfig, srv *serverSettings, serverIP string) acRallyRun {
	r := acRallyRun{Enabled: ini.Enabled, Rate: ini.Rate}
	if srv != nil {
		if !ini.Set.Enabled && srv.ACRally.Enabled != nil {
			r.Enabled = *srv.ACRally.Enabled
		}
		if !ini.Set.Rate && srv.ACRally.Rate != nil && *srv.ACRally.Rate > 0 && *srv.ACRally.Rate <= 200 {
			r.Rate = *srv.ACRally.Rate
		}
	}
	ip := ini.IP
	if !ini.Set.IP {
		ip = serverIP
	}
	if ip != "" {
		r.Target = net.JoinHostPort(ip, strconv.Itoa(ini.Port))
	}
	return r
}

// relayState is shared by the server link and the jobs
type relayState struct {
	mu       sync.Mutex
	ini      config
	srv      *serverSettings
	serverIP string
	acStatus string
}

func newRelayState(ini config) *relayState {
	return &relayState{ini: ini, acStatus: "starting"}
}

func (s *relayState) setServer(ip string, srv *serverSettings) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.serverIP = ip
	if srv != nil {
		s.srv = srv
	}
}

func (s *relayState) acRally() acRallyRun {
	s.mu.Lock()
	defer s.mu.Unlock()
	return effectiveACRally(s.ini.ACRally, s.srv, s.serverIP)
}

func (s *relayState) setACStatus(status string) {
	s.mu.Lock()
	s.acStatus = status
	s.mu.Unlock()
}

// jobs is the job status for the heartbeat
func (s *relayState) jobs() map[string]any {
	s.mu.Lock()
	status := s.acStatus
	s.mu.Unlock()
	ac := s.acRally()
	return map[string]any{
		"acrally": map[string]any{"enabled": ac.Enabled, "target": ac.Target, "rate": ac.Rate, "status": status},
	}
}
