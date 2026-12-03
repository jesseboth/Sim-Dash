// The AC Rally job: reads the AC Rally shared memory and sends it to Sim-Dash over UDP,
// as the same packet as the SimDashUDP Assetto Corsa plugin.
package main

import (
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const idleTime = 2 * time.Second // no new physics packet for this long: the game is paused or closed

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

// runACRally sends the AC Rally data while the game drives. It follows the settings in use:
// on or off, target and rate can change while it runs.
func runACRally(st *relayState, dir string, debug bool) {
	var conn net.Conn
	var cur acRallyRun
	var phys, gfx, stat *page
	var pb, gb, sb []byte
	var gs state
	var lastID int32 = -1
	var lastChange, lastDebug time.Time
	dumped, sending := false, false
	status := ""
	setStatus := func(s string) {
		if s != status {
			status = s
			st.setACStatus(s)
			log.Printf("AC Rally: %s", s)
		}
	}
	closeConn := func() {
		if conn != nil {
			conn.Close()
			conn = nil
		}
	}

	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for range tick.C {
		want := st.acRally()
		if want.Rate != cur.Rate {
			tick.Reset(time.Second / time.Duration(want.Rate))
		}
		if want.Target != cur.Target || !want.Enabled {
			closeConn()
		}
		cur = want
		if !cur.Enabled {
			setStatus("off")
			continue
		}
		if cur.Target == "" {
			setStatus("no Sim-Dash server")
			continue
		}
		if conn == nil {
			var err error
			if conn, err = net.Dial("udp", cur.Target); err != nil {
				setStatus(fmt.Sprintf("UDP to %s: %v", cur.Target, err))
				conn = nil
				continue
			}
			sending = false
		}

		if phys == nil {
			// The pages exist while the game runs
			var err error
			if phys, err = openPage(`Local\acpmf_physics`, physMinSize); err != nil {
				phys = nil
				setStatus("waiting for AC Rally")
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
			gs = state{}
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
				gs.peakRpm = 0
			}
		}
		if !live {
			setStatus("game paused or closed")
			continue
		}
		setStatus(fmt.Sprintf("sending to %s at %d Hz", cur.Target, cur.Rate))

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

		if _, err := conn.Write(buildPacket(pb, gb, sb, &gs)); err != nil && debug {
			log.Printf("Send: %v", err)
		}
	}
}
