package main

import (
	"encoding/binary"
	"math"
	"testing"
	"unicode/utf16"
)

func putF(b []byte, off int, v float32) { binary.LittleEndian.PutUint32(b[off:], math.Float32bits(v)) }
func putI(b []byte, off int, v int32)   { binary.LittleEndian.PutUint32(b[off:], uint32(v)) }
func putW(b []byte, off int, s string) {
	for i, c := range utf16.Encode([]rune(s)) {
		binary.LittleEndian.PutUint16(b[off+2*i:], c)
	}
}

func TestStableIDMatchesPlugin(t *testing.T) {
	// Python plugin: stable_id("ks_mazda_mx5_cup")
	h := uint32(0x811C9DC5)
	for _, c := range []byte("ks_mazda_mx5_cup") {
		h = (h ^ uint32(c)) * 0x01000193
	}
	if got := stableID("ks_mazda_mx5_cup"); got != int32(h&0x7FFFFFFF) || got < 0 {
		t.Fatalf("stableID = %d", got)
	}
}

func TestBuildPacket(t *testing.T) {
	phys, gfx, stat := make([]byte, 1024), make([]byte, 2048), make([]byte, 1024)
	putF(phys, physSpeedKmh, 108)
	putI(phys, physRpm, 6500)
	putI(phys, physGear, 3) // 2nd
	putF(phys, physGas, 0.8)
	putF(phys, physClutch, 0.25)
	putI(stat, statMaxRpm, 8000)
	putW(stat, statTrack, "Monte Carlo")
	putI(gfx, gfxStatus, statusLive)
	putI(gfx, gfxCurrentTime, 12345)
	putI(gfx, gfxActiveCars, 2)
	putI(gfx, gfxCarIDs, 7)
	putI(gfx, gfxCarIDs+4, 9)
	putI(gfx, gfxPlayerCarID, 9)
	putF(gfx, gfxCarCoords+12+8, 42) // player Z

	p := buildPacket(phys, gfx, stat, &state{})
	// Offsets of the AC packet format (telemetry/packets/AC_packetformat.dat)
	if len(p) != 230 || int(binary.LittleEndian.Uint32(p[1:])) != len(p) || p[0] != 97 {
		t.Fatalf("length %d, size field %d", len(p), binary.LittleEndian.Uint32(p[1:]))
	}
	get := func(off int) float32 { return math.Float32frombits(binary.LittleEndian.Uint32(p[off:])) }
	geti := func(off int) int32 { return int32(binary.LittleEndian.Uint32(p[off:])) }
	if get(13) != 30 { // Speed m/s
		t.Errorf("speed %v", get(13))
	}
	if geti(30) != 12345 {
		t.Errorf("timer %v", geti(30))
	}
	if get(46) != 0.8 || get(54) != 0.25 || get(58) != 6500 || get(62) != 8000 {
		t.Errorf("gas %v clutch %v rpm %v max %v", get(46), get(54), get(58), get(62))
	}
	if geti(66) != 2 {
		t.Errorf("gear %v", geti(66))
	}
	if get(202) != 42 { // PositionZ
		t.Errorf("position z %v", get(202))
	}
	if geti(210) != stableID("Monte Carlo") || geti(214) != 1 {
		t.Errorf("track %v race on %v", geti(210), geti(214))
	}
}
