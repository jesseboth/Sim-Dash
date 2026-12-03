package main

import (
	"bufio"
	"io"
	"os"
	"strconv"
	"strings"
)

// acRallyConfig is the [acrally] section: AC Rally shared memory to Sim-Dash over UDP.
// Set tells which keys the file sets: those keys win over the settings from Sim-Dash.
type acRallyConfig struct {
	Enabled bool
	IP      string // empty: the Sim-Dash server that the relay found
	Port    int
	Rate    int
	Set     acRallyKeys
}

type acRallyKeys struct {
	Enabled, IP, Port, Rate bool
}

// serverConfig is the [server] section. An empty address: the relay finds the server on the network.
type serverConfig struct {
	Address string // ip or ip:port of the Sim-Dash web server
}

// config holds the [server] section and one section for each job of the relay
type config struct {
	Server  serverConfig
	ACRally acRallyConfig
}

func defaultConfig() config {
	return config{
		ACRally: acRallyConfig{Enabled: true, Port: 20778, Rate: 60},
	}
}

const defaultConfigText = "; SimDashRelay settings.\r\n" +
	"; A setting that is not set here comes from Sim-Dash (autocross page, video settings).\r\n" +
	"; A setting that is set here is always used. Remove the ; at the start of a line to set it.\r\n" +
	"\r\n" +
	"[server]\r\n" +
	"; Sim-Dash server: ip or ip:port (web port, default 3000).\r\n" +
	"; Empty: the relay finds the server on the network.\r\n" +
	"address =\r\n" +
	"\r\n" +
	"[acrally]\r\n" +
	"; AC Rally telemetry to Sim-Dash\r\n" +
	"; enabled = true\r\n" +
	"; Address and UDP port of Sim-Dash telemetry. Default: the Sim-Dash server, port 20778.\r\n" +
	"; ip = 192.168.4.199\r\n" +
	"; port = 20778\r\n" +
	"; Packets per second\r\n" +
	"; rate_hz = 60\r\n"

// loadConfig reads SimDashRelay.ini next to the program, and writes one with the defaults if there is none
func loadConfig(path string) config {
	f, err := os.Open(path)
	if err != nil {
		_ = os.WriteFile(path, []byte(defaultConfigText), 0o644)
		return defaultConfig()
	}
	defer f.Close()
	return parseConfig(f)
}

// parseConfig reads the settings. Keys before the first section are [acrally] keys:
// files from the relay versions before sections have only those.
func parseConfig(r io.Reader) config {
	c := defaultConfig()
	section := "acrally"
	s := bufio.NewScanner(r)
	for s.Scan() {
		line := strings.TrimSpace(s.Text())
		if line == "" || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = strings.ToLower(strings.TrimSpace(line[1 : len(line)-1]))
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k, v = strings.ToLower(strings.TrimSpace(k)), strings.TrimSpace(v)
		if v == "" {
			continue
		}
		switch section {
		case "acrally":
			c.ACRally.set(k, v)
		case "server":
			if k == "address" {
				c.Server.Address = v
			}
		}
	}
	return c
}

func (c *acRallyConfig) set(k, v string) {
	switch k {
	case "enabled":
		if b, err := strconv.ParseBool(v); err == nil {
			c.Enabled, c.Set.Enabled = b, true
		}
	case "ip":
		c.IP, c.Set.IP = v, true
	case "port":
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n < 65536 {
			c.Port, c.Set.Port = n, true
		}
	case "rate_hz":
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 200 {
			c.Rate, c.Set.Rate = n, true
		}
	}
}
