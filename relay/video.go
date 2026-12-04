package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

const (
	settleTime     = 2 * time.Second  // a file that does not grow for this time is complete
	uploadRetry    = 30 * time.Second // wait after a failed upload
	maxFailMessage = 300
)

var videoExt = regexp.MustCompile(`(?i)\.(mp4|mkv|mov|flv)$`)

// videoJob is a closed OBS file: upload it, or delete it (a file without runs)
type videoJob struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

type videoWork struct {
	Uploads []videoJob `json:"uploads"`
	Deletes []videoJob `json:"deletes"`
}

// videoWorker uploads the OBS files that Sim-Dash asks for, and deletes each file from this PC
// only after the server has all of it.
type videoWorker struct {
	mu        sync.Mutex
	active    map[string]bool      // uploads in progress
	retryAt   map[string]time.Time // failed uploads: not before this time
	failed    map[string]string    // job ID: the last problem, for the server
	deleted   map[string]bool      // deleted files, until the server stops asking
	client    *http.Client
	settle    time.Duration
	uploadsWG sync.WaitGroup
}

func newVideoWorker() *videoWorker {
	return &videoWorker{
		active:  map[string]bool{},
		retryAt: map[string]time.Time{},
		failed:  map[string]string{},
		deleted: map[string]bool{},
		client:  &http.Client{}, // no time limit: a video can be large
		settle:  settleTime,
	}
}

// report is the video part of the heartbeat
func (w *videoWorker) report() map[string]any {
	w.mu.Lock()
	defer w.mu.Unlock()
	deleted := make([]string, 0, len(w.deleted))
	for id := range w.deleted {
		deleted = append(deleted, id)
	}
	failed := make(map[string]string, len(w.failed))
	for id, msg := range w.failed {
		failed[id] = msg
	}
	return map[string]any{"deleted": deleted, "failed": failed}
}

// checkPath accepts only a video file: the server cannot make the relay read or delete other files
func checkPath(p string) error {
	if !videoExt.MatchString(p) {
		return errors.New("not a video file")
	}
	if !filepath.IsAbs(p) {
		return errors.New("not a full path")
	}
	info, err := os.Stat(p)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("not a file")
	}
	return nil
}

// update starts the work of a heartbeat answer
func (w *videoWorker) update(addr string, work videoWork) {
	w.mu.Lock()
	defer w.mu.Unlock()

	asked := map[string]bool{}
	for _, job := range work.Deletes {
		asked[job.ID] = true
		if w.deleted[job.ID] {
			continue
		}
		err := checkPath(job.Path)
		if err == nil {
			err = os.Remove(job.Path)
		}
		if err == nil || errors.Is(err, os.ErrNotExist) {
			w.deleted[job.ID] = true
			delete(w.failed, job.ID)
			if err == nil {
				log.Printf("Video: deleted %s (no runs)", job.Path)
			}
		} else {
			w.setFailed(job.ID, err)
		}
	}
	for id := range w.deleted {
		if !asked[id] {
			delete(w.deleted, id)
		}
	}

	for _, job := range work.Uploads {
		asked[job.ID] = true
		if w.active[job.ID] || time.Now().Before(w.retryAt[job.ID]) {
			continue
		}
		w.active[job.ID] = true
		w.uploadsWG.Add(1)
		go w.upload(addr, job)
	}
	for id := range w.failed {
		if !asked[id] {
			delete(w.failed, id)
		}
	}
}

func (w *videoWorker) setFailed(id string, err error) {
	msg := err.Error()
	if len(msg) > maxFailMessage {
		msg = msg[:maxFailMessage]
	}
	w.failed[id] = msg
}

func (w *videoWorker) upload(addr string, job videoJob) {
	defer w.uploadsWG.Done()
	err := w.send(addr, job)
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.active, job.ID)
	if err != nil {
		w.retryAt[job.ID] = time.Now().Add(uploadRetry)
		w.setFailed(job.ID, err)
		log.Printf("Video: upload of %s: %v", job.Path, err)
		return
	}
	delete(w.retryAt, job.ID)
	delete(w.failed, job.ID)
}

// waitComplete waits until the file does not grow: OBS can write the end of the file after it stops
func (w *videoWorker) waitComplete(p string) (int64, error) {
	last := int64(-1)
	for {
		info, err := os.Stat(p)
		if err != nil {
			return 0, err
		}
		if info.Size() == last && last > 0 {
			return last, nil
		}
		last = info.Size()
		time.Sleep(w.settle)
	}
}

// send uploads one file and deletes it after the server confirms the full size
func (w *videoWorker) send(addr string, job videoJob) error {
	if err := checkPath(job.Path); err != nil {
		return err
	}
	size, err := w.waitComplete(job.Path)
	if err != nil {
		return err
	}
	f, err := os.Open(job.Path)
	if err != nil {
		return err
	}
	defer f.Close()

	u := fmt.Sprintf("http://%s/relay/upload?id=%s", addr, url.QueryEscape(job.ID))
	req, err := http.NewRequest(http.MethodPut, u, io.LimitReader(f, size))
	if err != nil {
		return err
	}
	req.ContentLength = size
	req.Header.Set("Content-Type", "application/octet-stream")
	start := time.Now()
	resp, err := w.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var answer struct {
		OK    bool   `json:"ok"`
		Size  int64  `json:"size"`
		Error string `json:"error"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&answer)
	if resp.StatusCode != http.StatusOK || !answer.OK {
		if answer.Error != "" {
			return fmt.Errorf("server: %s", answer.Error)
		}
		return fmt.Errorf("server: HTTP %d", resp.StatusCode)
	}
	if answer.Size != size {
		return fmt.Errorf("server has %d of %d bytes", answer.Size, size)
	}
	f.Close()
	if err := os.Remove(job.Path); err != nil {
		log.Printf("Video: uploaded %s, but cannot delete it: %v", job.Path, err)
	} else {
		log.Printf("Video: uploaded %s (%.1f MB in %s) and deleted it", job.Path,
			float64(size)/1e6, time.Since(start).Round(time.Second))
	}
	return nil
}
