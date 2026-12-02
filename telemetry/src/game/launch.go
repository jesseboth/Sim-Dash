package game

import (
	"time"

	"jesseboth/fdt/src/util"
)

const (
	reactionSpeed  = 0.5    // mph; the car moves at this speed
	sixtyFeet      = 18.288 // m
	maxReactionGap = 5.0    // s; a car that moved earlier than this before the timer did not launch from the start
	maxFrameGap    = 0.5    // s; a longer gap between frames is not driven distance
)

// launchTimer finds the reaction time (timer start to the car moving) and the 60 ft time
// (car moving to 60 ft driven) of a standing start. The page shows them; runs do not keep them.
type launchTimer struct {
	prevAt     time.Time
	prevSpeed  float32
	movedAt    time.Time // the car left the start; zero while it stands still
	distance   float64   // m driven since movedAt
	sixtyAt    time.Time // the car passed 60 ft; zero before
	runStarted time.Time // wall clock at timer 0; zero before the run
}

// start is called when the timer starts
func (l *launchTimer) start(runStarted time.Time) {
	l.runStarted = runStarted
	if !l.movedAt.IsZero() && runStarted.Sub(l.movedAt).Seconds() > maxReactionGap {
		l.movedAt = time.Time{} // a rolling start: no launch in this run
	}
	util.SetLaunch(nil, nil)
	l.publish()
}

// frame gives the speed (mph) of one frame
func (l *launchTimer) frame(now time.Time, speed float32) {
	dt := now.Sub(l.prevAt).Seconds()
	known := !l.prevAt.IsZero() && dt > 0 && dt < maxFrameGap
	prevSpeed := l.prevSpeed
	l.prevAt = now
	l.prevSpeed = speed
	if !known {
		return
	}

	switch {
	case l.movedAt.IsZero() && speed >= reactionSpeed && prevSpeed < reactionSpeed:
		frac := float64((reactionSpeed - prevSpeed) / (speed - prevSpeed))
		l.movedAt = now.Add(-time.Duration((1 - frac) * dt * float64(time.Second)))
		l.distance = float64(reactionSpeed+speed) / 2 / 2.23694 * now.Sub(l.movedAt).Seconds()
		l.publish()
	case l.movedAt.IsZero():
		return
	case l.runStarted.IsZero() && speed < reactionSpeed:
		l.movedAt = time.Time{} // stopped again before the timer started
		return
	case l.sixtyAt.IsZero():
		step := float64(prevSpeed+speed) / 2 / 2.23694 * dt
		l.distance += step
		if l.distance < sixtyFeet {
			return
		}
		frac := (l.distance - sixtyFeet) / step
		l.sixtyAt = now.Add(-time.Duration(frac * dt * float64(time.Second)))
		l.publish()
	}
}

// publish gives the times found in the run to the page
func (l *launchTimer) publish() {
	if l.runStarted.IsZero() || l.movedAt.IsZero() {
		return
	}
	reaction := l.movedAt.Sub(l.runStarted).Seconds()
	var sixty *float64
	if !l.sixtyAt.IsZero() {
		s := l.sixtyAt.Sub(l.movedAt).Seconds()
		sixty = &s
	}
	util.SetLaunch(&reaction, sixty)
}
