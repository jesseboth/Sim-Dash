package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func writeFile(t *testing.T, name string, data []byte) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, data, 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func fastWorker() *videoWorker {
	w := newVideoWorker()
	w.settle = 10 * time.Millisecond
	return w
}

// A server that keeps the upload and answers with the size it got, or with a size of its own
func uploadServer(t *testing.T, got *[]byte, answerSize int64) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut || r.URL.Path != "/relay/upload" || r.URL.Query().Get("id") != "job1" {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		b, _ := io.ReadAll(r.Body)
		*got = b
		size := int64(len(b))
		if answerSize >= 0 {
			size = answerSize
		}
		json.NewEncoder(w).Encode(map[string]any{"ok": true, "size": size})
	}))
}

func TestUploadSendsTheFileAndDeletesIt(t *testing.T) {
	data := bytes.Repeat([]byte("video"), 1000)
	p := writeFile(t, "run.mp4", data)
	var got []byte
	srv := uploadServer(t, &got, -1)
	defer srv.Close()

	w := fastWorker()
	w.update(strings.TrimPrefix(srv.URL, "http://"), videoWork{Uploads: []videoJob{{ID: "job1", Path: p}}})
	w.uploadsWG.Wait()
	if !bytes.Equal(got, data) {
		t.Fatalf("server got %d bytes, want %d", len(got), len(data))
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatalf("the file must be deleted after the upload: %v", err)
	}
	if len(w.report()["failed"].(map[string]string)) != 0 {
		t.Fatalf("no failure expected: %v", w.report())
	}
}

func TestUploadKeepsTheFileWhenTheServerHasNotAllOfIt(t *testing.T) {
	p := writeFile(t, "run.mkv", []byte("0123456789"))
	var got []byte
	srv := uploadServer(t, &got, 5)
	defer srv.Close()

	w := fastWorker()
	w.update(strings.TrimPrefix(srv.URL, "http://"), videoWork{Uploads: []videoJob{{ID: "job1", Path: p}}})
	w.uploadsWG.Wait()
	if _, err := os.Stat(p); err != nil {
		t.Fatalf("the file must stay: %v", err)
	}
	if msg := w.report()["failed"].(map[string]string)["job1"]; !strings.Contains(msg, "5 of 10") {
		t.Fatalf("failure message: %q", msg)
	}
	// No second try before the retry time
	w.update(strings.TrimPrefix(srv.URL, "http://"), videoWork{Uploads: []videoJob{{ID: "job1", Path: p}}})
	if w.active["job1"] {
		t.Fatal("upload started again before the retry time")
	}
}

func TestDeleteOnlyVideoFiles(t *testing.T) {
	vid := writeFile(t, "empty.mp4", []byte("x"))
	doc := writeFile(t, "notes.txt", []byte("x"))
	w := fastWorker()
	w.update("unused:1", videoWork{Deletes: []videoJob{{ID: "a", Path: vid}, {ID: "b", Path: doc}}})
	if _, err := os.Stat(vid); !os.IsNotExist(err) {
		t.Fatal("the video file must be deleted")
	}
	if _, err := os.Stat(doc); err != nil {
		t.Fatal("a file that is not a video must stay")
	}
	r := w.report()
	if d := r["deleted"].([]string); len(d) != 1 || d[0] != "a" {
		t.Fatalf("deleted: %v", d)
	}
	if r["failed"].(map[string]string)["b"] == "" {
		t.Fatal("the refused delete must be reported")
	}
	// The server stops asking: the report forgets the job
	w.update("unused:1", videoWork{})
	if d := w.report()["deleted"].([]string); len(d) != 0 {
		t.Fatalf("deleted after the server stopped asking: %v", d)
	}
}

func TestDeleteOfAMissingFileIsDone(t *testing.T) {
	w := fastWorker()
	missing := filepath.Join(t.TempDir(), "gone.mp4")
	w.update("unused:1", videoWork{Deletes: []videoJob{{ID: "a", Path: missing}}})
	if d := w.report()["deleted"].([]string); len(d) != 1 {
		t.Fatalf("a missing file counts as deleted: %v", d)
	}
}
