package main

import (
	"errors"
	"net"
	"strconv"
	"strings"
	"time"
)

const (
	discoveryPort = 9998
	discoverMsg   = "SIMDASH-DISCOVER 1"
)

// foundServer is a Sim-Dash server that answered the discovery broadcast
type foundServer struct {
	IP      string
	WebPort int
	Name    string
}

func (f foundServer) addr() string { return net.JoinHostPort(f.IP, strconv.Itoa(f.WebPort)) }

// broadcastTargets gives the broadcast address of each IPv4 network adapter, and 255.255.255.255.
// Windows sends 255.255.255.255 on one adapter only.
func broadcastTargets() []string {
	targets := []string{"255.255.255.255"}
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 || iface.Flags&net.FlagBroadcast == 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil {
				continue
			}
			ip, mask := n.IP.To4(), net.IP(n.Mask).To4()
			if mask == nil {
				continue
			}
			b := make(net.IP, 4)
			for i := range b {
				b[i] = ip[i] | ^mask[i]
			}
			targets = append(targets, b.String())
		}
	}
	for i, t := range targets {
		targets[i] = net.JoinHostPort(t, strconv.Itoa(discoveryPort))
	}
	return targets
}

// parseHere reads the answer "SIMDASH-HERE 1 <web port> <server name>"
func parseHere(msg string, from net.IP) (foundServer, bool) {
	f := strings.Fields(msg)
	if len(f) < 3 || f[0] != "SIMDASH-HERE" || f[1] != "1" {
		return foundServer{}, false
	}
	port, err := strconv.Atoi(f[2])
	if err != nil || port <= 0 || port > 65535 {
		return foundServer{}, false
	}
	return foundServer{IP: from.String(), WebPort: port, Name: strings.Join(f[3:], " ")}, true
}

// discover sends the discovery message to the targets and gives the first server that answers
func discover(targets []string, timeout time.Duration) (foundServer, error) {
	conn, err := net.ListenUDP("udp4", nil)
	if err != nil {
		return foundServer{}, err
	}
	defer conn.Close()
	sent := false
	for _, t := range targets {
		if a, err := net.ResolveUDPAddr("udp4", t); err == nil {
			if _, err := conn.WriteToUDP([]byte(discoverMsg), a); err == nil {
				sent = true
			}
		}
	}
	if !sent {
		return foundServer{}, errors.New("no network for the discovery broadcast")
	}
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	buf := make([]byte, 512)
	for {
		n, from, err := conn.ReadFromUDP(buf)
		if err != nil {
			return foundServer{}, errors.New("no Sim-Dash server answered")
		}
		if f, ok := parseHere(string(buf[:n]), from.IP); ok {
			return f, nil
		}
	}
}
