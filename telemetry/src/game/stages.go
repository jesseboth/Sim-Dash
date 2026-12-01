package game

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"

	"jesseboth/fdt/src/util"
)

// A stage and its reverse have the same length. The start position tells them apart: each start
// of a stage length gets its own track ID. The starts are kept in stagesFile.
const (
	stagesFile      = "data/stage-starts.json"
	stageStartNear  = 100.0   // metres from the start line where the car stands at the start
	stageStartMatch = 150.0   // metres; starts closer than this are the same start
	stageVariant    = 1000000 // track ID = length in metres + start number × stageVariant
)

type stageTracker struct {
	starts map[string][][2]float32 // stage length in metres → start positions (x, y on the map)
	length int32
	id     int32
}

var stages = loadStages()

func loadStages() *stageTracker {
	s := &stageTracker{starts: map[string][][2]float32{}}
	if b, err := os.ReadFile(stagesFile); err == nil {
		if err := json.Unmarshal(b, &s.starts); err != nil {
			log.Printf("Stage starts: %v", err)
		}
	}
	return s
}

func (s *stageTracker) save() {
	b, err := json.MarshalIndent(s.starts, "", "  ")
	if err == nil {
		_ = os.MkdirAll(filepath.Dir(stagesFile), 0755)
		err = os.WriteFile(stagesFile, b, 0644)
	}
	if err != nil {
		log.Printf("Stage starts: %v", err)
	}
}

// trackID gives the track ID of the stage. It is 0 until the car stands at the start of the stage.
func (s *stageTracker) trackID(length float64, progress, timer float32, sample util.TelemetrySample) int32 {
	base := stageID(length)
	if base <= 0 {
		return 0
	}
	if base != s.length {
		s.length, s.id = base, 0
	}
	atStart := timer == 0 && sample.Speed < launchSpeed && math.Abs(float64(progress)*length) < stageStartNear
	if atStart && (sample.PosX != 0 || sample.PosY != 0) {
		s.id = s.match(base, [2]float32{sample.PosX, sample.PosY})
	}
	return s.id
}

// match gives the track ID of the start at pos, and adds the start when it is new.
func (s *stageTracker) match(base int32, pos [2]float32) int32 {
	key := fmt.Sprint(base)
	for i, p := range s.starts[key] {
		if math.Hypot(float64(p[0]-pos[0]), float64(p[1]-pos[1])) < stageStartMatch {
			return base + int32(i)*stageVariant
		}
	}
	s.starts[key] = append(s.starts[key], pos)
	s.save()
	n := len(s.starts[key]) - 1
	log.Printf("New start for the %d m stage: start %d at (%.0f, %.0f)", base, n+1, pos[0], pos[1])
	return base + int32(n)*stageVariant
}
