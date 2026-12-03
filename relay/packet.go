package main

import (
	"bytes"
	"encoding/binary"
	"math"
	"unicode/utf16"
)

// Offsets in the shared memory pages of AC Rally (the ACC layout).
const (
	physPacketID   = 0
	physGas        = 4
	physBrake      = 8
	physGear       = 16 // 0 = R, 1 = N, 2 = 1st
	physRpm        = 20
	physSteer      = 24
	physSpeedKmh   = 28
	physAccG       = 44  // [3]: lateral, vertical, longitudinal
	physWheelLoad  = 72  // [4]
	physWheelSpeed = 104 // [4] rad/s
	physCamber     = 168 // [4]
	physSuspension = 184 // [4]
	physAngularVel = 296 // [3] rad/s, local
	physClutch     = 364
	physLocalVel   = 568 // [3] m/s, local
	physCurrentMax = 588
	physSlipRatio  = 640 // [4]
	physSlipAngle  = 656 // [4]
	physMinSize    = 672

	gfxStatus      = 4 // 0 off, 1 replay, 2 live, 3 pause
	gfxCompleted   = 132
	gfxCurrentTime = 140 // ms
	gfxLastTime    = 144
	gfxBestTime    = 148
	gfxIsInPit     = 160
	gfxNormalized  = 248
	gfxActiveCars  = 252
	gfxCarCoords   = 256 // [60][3]
	gfxCarIDs      = 976 // [60]
	gfxPlayerCarID = 1216
	gfxMinSize     = 1220

	statCarModel = 68  // wchar[33]
	statTrack    = 134 // wchar[33]
	statMaxRpm   = 412
	statMinSize  = 416

	statusLive = 2
)

func f32(b []byte, off int) float32 {
	return math.Float32frombits(binary.LittleEndian.Uint32(b[off:]))
}

func i32(b []byte, off int) int32 {
	return int32(binary.LittleEndian.Uint32(b[off:]))
}

// wstring reads a zero-ended UTF-16 string of at most n characters.
func wstring(b []byte, off, n int) string {
	u := make([]uint16, 0, n)
	for i := 0; i < n; i++ {
		c := binary.LittleEndian.Uint16(b[off+2*i:])
		if c == 0 {
			break
		}
		u = append(u, c)
	}
	return string(utf16.Decode(u))
}

// stableID is the same name hash as the SimDashUDP AC plugin (FNV-1a, 31 bits).
func stableID(name string) int32 {
	h := uint32(0x811C9DC5)
	for _, c := range []byte(name) {
		h = (h ^ uint32(c)) * 0x01000193
	}
	return int32(h & 0x7FFFFFFF)
}

// state keeps values that change slowly between packets.
type state struct {
	peakRpm    float32
	tyreRadius float32
}

// buildPacket makes the AC packet of the SimDashUDP plugin from the three pages.
func buildPacket(phys, gfx, stat []byte, st *state) []byte {
	speedKmh := f32(phys, physSpeedKmh)
	speedMs := speedKmh / 3.6
	rpm := float32(i32(phys, physRpm))

	maxRpm := float32(i32(stat, statMaxRpm))
	if maxRpm <= 0 {
		maxRpm = float32(i32(phys, physCurrentMax))
	}
	if rpm > st.peakRpm {
		st.peakRpm = rpm
	}
	if maxRpm <= 0 {
		maxRpm = st.peakRpm
	}

	var omega [4]float32
	var sum float32
	for i := range omega {
		omega[i] = f32(phys, physWheelSpeed+4*i)
		sum += float32(math.Abs(float64(omega[i])))
	}
	// The pages give no tyre radius: estimate it from speed and wheel rotation when rolling
	if speedMs > 5 && sum > 4 {
		r := speedMs / (sum / 4)
		if st.tyreRadius == 0 {
			st.tyreRadius = r
		} else {
			st.tyreRadius += (r - st.tyreRadius) * 0.02
		}
	}

	// Player position: the car coordinates entry of the player car
	idx := 0
	player := i32(gfx, gfxPlayerCarID)
	cars := int(i32(gfx, gfxActiveCars))
	for i := 0; i < cars && i < 60; i++ {
		if i32(gfx, gfxCarIDs+4*i) == player {
			idx = i
			break
		}
	}
	pos := gfxCarCoords + 12*idx

	angY := f32(phys, physAngularVel+4)
	lvX, lvZ := f32(phys, physLocalVel), f32(phys, physLocalVel+8)
	bodySlip := float32(0)
	if lvZ > 0 && math.Hypot(float64(lvX), float64(lvZ)) > 2 {
		bodySlip = float32(math.Atan2(float64(lvX), float64(lvZ)) * 180 / math.Pi)
	}

	raceOn := int32(0)
	if i32(gfx, gfxStatus) == statusLive {
		raceOn = 1
	}

	var buf bytes.Buffer
	w := func(v any) { _ = binary.Write(&buf, binary.LittleEndian, v) }
	w(uint8(97))
	w(int32(0)) // size, set below
	w([3]float32{speedKmh, speedKmh * 0.621371, speedMs})
	w(uint8(i32(gfx, gfxIsInPit) & 1))
	w([3]float32{f32(phys, physAccG+4), f32(phys, physAccG), f32(phys, physAccG+8)})
	w([4]int32{i32(gfx, gfxCurrentTime), i32(gfx, gfxLastTime), i32(gfx, gfxBestTime), i32(gfx, gfxCompleted)})
	w([5]float32{f32(phys, physGas), f32(phys, physBrake), f32(phys, physClutch), rpm, maxRpm})
	w(i32(phys, physGear) - 1)
	w(f32(phys, physSteer))
	for _, base := range []int{physWheelSpeed, physSlipAngle, physSlipRatio, physWheelLoad, physCamber} {
		for i := 0; i < 4; i++ {
			w(f32(phys, base+4*i))
		}
	}
	w([4]float32{st.tyreRadius, st.tyreRadius, st.tyreRadius, st.tyreRadius})
	for i := 0; i < 4; i++ {
		w(f32(phys, physSuspension+4*i))
	}
	w([2]float32{f32(gfx, gfxNormalized), 0})
	w([3]float32{f32(gfx, pos), f32(gfx, pos+4), f32(gfx, pos+8)})
	w([2]int32{stableID(wstring(stat, statCarModel, 33)), stableID(wstring(stat, statTrack, 33))})
	w(raceOn)
	w([2]float32{angY * 180 / math.Pi, bodySlip})
	w(int32(0)) // cones

	out := buf.Bytes()
	binary.LittleEndian.PutUint32(out[1:], uint32(len(out)))
	return out
}
