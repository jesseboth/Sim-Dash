package game

import (
	"encoding/json"
	"testing"
	"time"

	"jesseboth/fdt/src/util"
)

// A max RPM that comes from the limiter grows during the run: the run keeps the last value
func TestRunKeepsDashAndLastRunData(t *testing.T) {
	util.SetDash("rally")
	util.SetJson(`{"EngineMaxRpm":6900,"GearMax":5}`)
	defer util.SetDash("")

	r := NewRecorder("DR2", false)
	r.startRun(0.01, time.Now())
	util.SetJson(`{"EngineMaxRpm":7800,"GearMax":5}`)
	r.keepDashData()
	util.SetJson("")
	r.keepDashData()

	run := r.prepareRunData(nil, 60, 0, true)
	if run.Dash == nil || run.Dash.Name != "rally" {
		t.Fatalf("dash name: got %+v", run.Dash)
	}
	var data map[string]float64
	if err := json.Unmarshal(run.Dash.Data, &data); err != nil || data["EngineMaxRpm"] != 7800 {
		t.Fatalf("dash data must be the last data of the run: got %s (%v)", run.Dash.Data, err)
	}
}

func TestRunWithoutDashHasNoDashField(t *testing.T) {
	util.SetDash("")
	util.SetJson("not json")

	r := NewRecorder("DR2", false)
	r.startRun(0.01, time.Now())
	if run := r.prepareRunData(nil, 60, 0, true); run.Dash != nil {
		t.Fatalf("expected no dash, got %+v", run.Dash)
	}
}

// Only a game that sends the handbrake gives the run a handbrake channel
func TestHandbrakeChannelOnlyWhenTheGameSendsIt(t *testing.T) {
	util.SetDash("")
	r := NewRecorder("FM", false)
	r.startRun(0.01, time.Now())
	samples := []util.TelemetrySample{{HandBrake: 0, HasHandBrake: true}, {HandBrake: 1, HasHandBrake: true}}
	if run := r.prepareRunData(samples, 60, 0, true); len(run.Telemetry.HandBrake) != 2 || run.Telemetry.HandBrake[1] != 1 {
		t.Fatalf("handbrake: got %v", run.Telemetry.HandBrake)
	}
	if run := r.prepareRunData([]util.TelemetrySample{{}, {}}, 60, 0, true); run.Telemetry.HandBrake != nil {
		t.Fatalf("expected no handbrake channel, got %v", run.Telemetry.HandBrake)
	}
}
