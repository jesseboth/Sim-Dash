// SimDashRelay reads the AC Rally shared memory on the gaming PC and sends it to Sim-Dash over UDP,
// as the same packet as the SimDashUDP Assetto Corsa plugin. It runs in the background without a window.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	appName  = "SimDashRelay"
	runKey   = `Software\Microsoft\Windows\CurrentVersion\Run`
	idleTime = 2 * time.Second // no new physics packet for this long: the game is paused or closed
)

type config struct {
	IP   string
	Port int
	Rate int
}

var openFileMapping = windows.NewLazySystemDLL("kernel32.dll").NewProc("OpenFileMappingW")

// page is a read-only view of one shared memory page of the game.
type page struct {
	name string
	addr uintptr
	data []byte
}

func openPage(name string, minSize int) (*page, error) {
	n, _ := windows.UTF16PtrFromString(name)
	h, _, err := openFileMapping.Call(windows.FILE_MAP_READ, 0, uintptr(unsafe.Pointer(n)))
	if h == 0 {
		return nil, err
	}
	defer windows.CloseHandle(windows.Handle(h))
	addr, err := windows.MapViewOfFile(windows.Handle(h), windows.FILE_MAP_READ, 0, 0, 0)
	if err != nil {
		return nil, err
	}
	var mbi windows.MemoryBasicInformation
	if err := windows.VirtualQuery(addr, &mbi, unsafe.Sizeof(mbi)); err != nil || int(mbi.RegionSize) < minSize {
		windows.UnmapViewOfFile(addr)
		return nil, fmt.Errorf("%s is smaller than %d bytes", name, minSize)
	}
	return &page{name, addr, unsafe.Slice((*byte)(unsafe.Pointer(addr)), mbi.RegionSize)}, nil
}

func (p *page) close() { windows.UnmapViewOfFile(p.addr) }

// snapshot copies the page, so a packet is built from one moment.
func (p *page) snapshot(dst []byte) []byte {
	return append(dst[:0], p.data...)
}

func exeDir() string {
	p, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(p)
}

// loadConfig reads SimDashRelay.ini next to the program, and writes one with the defaults if there is none.
func loadConfig(path string) config {
	c := config{IP: "192.168.4.199", Port: 20778, Rate: 60}
	f, err := os.Open(path)
	if err != nil {
		_ = os.WriteFile(path, []byte(fmt.Sprintf(
			"; Sim-Dash server (plex) address and the UDP port its telemetry listens on\r\nip = %s\r\nport = %d\r\n; Packets per second\r\nrate_hz = %d\r\n",
			c.IP, c.Port, c.Rate)), 0o644)
		return c
	}
	defer f.Close()
	s := bufio.NewScanner(f)
	for s.Scan() {
		k, v, ok := strings.Cut(s.Text(), "=")
		if !ok || strings.HasPrefix(strings.TrimSpace(k), ";") {
			continue
		}
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		switch k {
		case "ip":
			c.IP = v
		case "port":
			if n, err := strconv.Atoi(v); err == nil {
				c.Port = n
			}
		case "rate_hz":
			if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 200 {
				c.Rate = n
			}
		}
	}
	return c
}

func setAutostart(on bool) error {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if !on {
		if err := k.DeleteValue(appName); err != nil && err != registry.ErrNotExist {
			return err
		}
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	return k.SetStringValue(appName, `"`+exe+`"`)
}

func main() {
	debug := flag.Bool("debug", false, "write the values to the log every second, and the raw pages to .bin files once")
	autostart := flag.String("autostart", "", "on: start with Windows; off: do not start with Windows")
	flag.Parse()

	dir := exeDir()
	logFile, err := os.Create(filepath.Join(dir, appName+".log"))
	if err == nil {
		log.SetOutput(logFile)
	}

	if *autostart != "" {
		if err := setAutostart(*autostart == "on"); err != nil {
			log.Printf("autostart: %v", err)
			os.Exit(1)
		}
		log.Printf("Start with Windows: %s", *autostart)
		if *autostart != "on" {
			return
		}
	}

	// One relay at a time
	name, _ := windows.UTF16PtrFromString(`Local\` + appName)
	if _, err := windows.CreateMutex(nil, false, name); err == windows.ERROR_ALREADY_EXISTS {
		log.Print("Another SimDashRelay is running")
		return
	}

	cfg := loadConfig(filepath.Join(dir, appName+".ini"))
	conn, err := net.Dial("udp", net.JoinHostPort(cfg.IP, strconv.Itoa(cfg.Port)))
	if err != nil {
		log.Fatalf("UDP to %s:%d: %v", cfg.IP, cfg.Port, err)
	}
	log.Printf("Sending to %s:%d at %d Hz", cfg.IP, cfg.Port, cfg.Rate)

	run(conn, cfg, dir, *debug)
}

func run(conn net.Conn, cfg config, dir string, debug bool) {
	var phys, gfx, stat *page
	var pb, gb, sb []byte
	var st state
	var lastID int32 = -1
	var lastChange, lastDebug time.Time
	dumped, sending := false, false

	tick := time.NewTicker(time.Second / time.Duration(cfg.Rate))
	defer tick.Stop()
	for range tick.C {
		if phys == nil {
			// The pages exist while the game runs
			var err error
			if phys, err = openPage(`Local\acpmf_physics`, physMinSize); err != nil {
				phys = nil
				time.Sleep(2 * time.Second)
				continue
			}
			gfx, err = openPage(`Local\acpmf_graphics`, gfxMinSize)
			if err == nil {
				stat, err = openPage(`Local\acpmf_static`, statMinSize)
			}
			if err != nil {
				log.Printf("Game memory: %v", err)
				phys.close()
				if gfx != nil {
					gfx.close()
				}
				phys, gfx, stat = nil, nil, nil
				time.Sleep(2 * time.Second)
				continue
			}
			log.Print("Game memory found")
			st = state{}
		}

		pb, gb, sb = phys.snapshot(pb), gfx.snapshot(gb), stat.snapshot(sb)
		now := time.Now()
		if id := i32(pb, physPacketID); id != lastID {
			lastID, lastChange = id, now
		}
		live := now.Sub(lastChange) < idleTime && i32(gb, gfxStatus) != 0
		if live != sending {
			sending = live
			if live {
				log.Printf("Sending: car %q, track %q", wstring(sb, statCarModel, 33), wstring(sb, statTrack, 33))
			} else {
				log.Print("Game paused or closed: not sending")
				st.peakRpm = 0
			}
		}
		if !live {
			continue
		}

		if debug && !dumped {
			dumped = true
			for n, b := range map[string][]byte{"physics": pb, "graphics": gb, "static": sb} {
				_ = os.WriteFile(filepath.Join(dir, appName+"-"+n+".bin"), b, 0o644)
			}
		}
		if debug && now.Sub(lastDebug) >= time.Second {
			lastDebug = now
			log.Printf("status %d rpm %d/%d gear %d speed %.1f km/h timer %d ms last %d ms gas %.2f brake %.2f clutch %.2f",
				i32(gb, gfxStatus), i32(pb, physRpm), i32(sb, statMaxRpm), i32(pb, physGear)-1, f32(pb, physSpeedKmh),
				i32(gb, gfxCurrentTime), i32(gb, gfxLastTime), f32(pb, physGas), f32(pb, physBrake), f32(pb, physClutch))
		}

		if _, err := conn.Write(buildPacket(pb, gb, sb, &st)); err != nil && debug {
			log.Printf("Send: %v", err)
		}
	}
}
