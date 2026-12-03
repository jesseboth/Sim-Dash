package main

import (
	"strings"
	"testing"
)

// Files from relay versions before sections have the AC Rally keys without a section
func TestOldConfigWithoutSections(t *testing.T) {
	c := parseConfig(strings.NewReader("; old file\r\nip = 10.0.0.5\r\nport = 9999\r\nrate_hz = 30\r\n"))
	want := acRallyConfig{Enabled: true, IP: "10.0.0.5", Port: 9999, Rate: 30,
		Set: acRallyKeys{IP: true, Port: true, Rate: true}}
	if c.ACRally != want {
		t.Fatalf("got %+v, want %+v", c.ACRally, want)
	}
}

func TestConfigSections(t *testing.T) {
	text := "[server]\naddress = 10.0.0.9\n[acrally]\nenabled = false\nip = 10.0.0.6\n\n[other]\nip = 1.2.3.4\nport = 1\n"
	c := parseConfig(strings.NewReader(text))
	want := acRallyConfig{Enabled: false, IP: "10.0.0.6", Port: 20778, Rate: 60,
		Set: acRallyKeys{Enabled: true, IP: true}}
	if c.ACRally != want {
		t.Fatalf("keys of another section must not change [acrally]: got %+v, want %+v", c.ACRally, want)
	}
	if c.Server.Address != "10.0.0.9" {
		t.Fatalf("server address: got %q", c.Server.Address)
	}
}

// The default file sets nothing, so all settings come from Sim-Dash
func TestDefaultConfigFileSetsNothing(t *testing.T) {
	if c := parseConfig(strings.NewReader(defaultConfigText)); c != defaultConfig() {
		t.Fatalf("got %+v, want %+v", c, defaultConfig())
	}
}

func TestBadValuesKeepDefaults(t *testing.T) {
	c := parseConfig(strings.NewReader("[acrally]\nport = x\nrate_hz = 500\nenabled = maybe\nip =\n"))
	if c.ACRally != defaultConfig().ACRally {
		t.Fatalf("got %+v", c.ACRally)
	}
}

func TestIniWinsOverServer(t *testing.T) {
	on, off, rate := true, false, 30
	srv := &serverSettings{}
	srv.ACRally.Enabled, srv.ACRally.Rate = &off, &rate

	// Nothing set in the ini: the server settings and the server address apply
	got := effectiveACRally(defaultConfig().ACRally, srv, "10.0.0.2")
	if want := (acRallyRun{Enabled: false, Target: "10.0.0.2:20778", Rate: 30}); got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}

	// Set in the ini: the ini applies
	ini := parseConfig(strings.NewReader("[acrally]\nenabled = true\nrate_hz = 50\nip = 10.0.0.7\n")).ACRally
	srv.ACRally.Enabled = &on
	got = effectiveACRally(ini, srv, "10.0.0.2")
	if want := (acRallyRun{Enabled: true, Target: "10.0.0.7:20778", Rate: 50}); got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}

	// No server and no ip: no target
	if got := effectiveACRally(defaultConfig().ACRally, nil, ""); got.Target != "" || !got.Enabled || got.Rate != 60 {
		t.Fatalf("got %+v", got)
	}
}
