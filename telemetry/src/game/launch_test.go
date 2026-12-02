package game

import (
	"math"
	"testing"
	"time"

	"jesseboth/fdt/src/util"
)

// drive feeds frames at 100 Hz from t0: still until moveAt (s), then 1 g of acceleration
func drive(l *launchTimer, t0 time.Time, moveAt, until float64, startAt float64) {
	started := false
	for t := 0.0; t <= until; t += 0.01 {
		now := t0.Add(time.Duration(t * float64(time.Second)))
		if !started && t >= startAt {
			l.start(t0.Add(time.Duration(startAt * float64(time.Second))))
			started = true
		}
		var mps float64
		if t > moveAt {
			mps = 9.81 * (t - moveAt)
		}
		l.frame(now, float32(mps*2.23694))
	}
}

func TestLaunchTimes(t *testing.T) {
	cases := []struct {
		name                string
		moveAt, startAt     float64
		reaction, sixtyFoot float64
	}{
		{"reaction", 2.3, 2.0, 0.3, math.Sqrt(2 * sixtyFeet / 9.81)},
		{"jump start", 1.8, 2.0, -0.2, math.Sqrt(2 * sixtyFeet / 9.81)},
	}
	for _, c := range cases {
		var l launchTimer
		drive(&l, time.Unix(0, 0), c.moveAt, 6, c.startAt)
		s := util.GetRecordingState()
		if s.Reaction == nil || s.SixtyFoot == nil {
			t.Fatalf("%s: times not found", c.name)
		}
		// The car moves at reactionSpeed a moment after it starts to accelerate
		if math.Abs(*s.Reaction-c.reaction) > 0.03 {
			t.Errorf("%s: reaction %.3f, want %.3f", c.name, *s.Reaction, c.reaction)
		}
		if math.Abs(*s.SixtyFoot-c.sixtyFoot) > 0.03 {
			t.Errorf("%s: 60 ft %.3f, want %.3f", c.name, *s.SixtyFoot, c.sixtyFoot)
		}
	}
}

func TestRollingStartHasNoLaunch(t *testing.T) {
	var l launchTimer
	drive(&l, time.Unix(0, 0), 0.5, 10, 8)
	if s := util.GetRecordingState(); s.Reaction != nil {
		t.Errorf("reaction %.3f for a rolling start", *s.Reaction)
	}
}
