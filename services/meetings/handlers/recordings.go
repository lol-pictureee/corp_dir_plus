package handlers

import (
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"

	"meeting-summarizer/store"

	"github.com/gorilla/mux"
)

var recordingCallID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
var recordingSourceID = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (h *Handler) importOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if len(h.importSecret) < 32 || subtle.ConstantTimeCompare(
			[]byte(r.Header.Get("Authorization")), []byte("Bearer "+h.importSecret)) != 1 {
			http.Error(w, "service authorization required", http.StatusUnauthorized)
			return
		}
		if !recordingCallID.MatchString(mux.Vars(r)["call"]) {
			http.Error(w, "invalid call", http.StatusBadRequest)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		next(w, r)
	}
}

func (h *Handler) manualOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(mux.Vars(r)["id"], 10, 64)
		if err != nil || id < 1 {
			http.Error(w, "invalid meeting", http.StatusBadRequest)
			return
		}
		linked, err := h.store.IsCallRecording(r.Context(), id)
		switch {
		case err != nil:
			http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		case linked:
			http.NotFound(w, r)
		default:
			next(w, r)
		}
	}
}

func (h *Handler) importRecording(w http.ResponseWriter, r *http.Request) {
	callID, source := mux.Vars(r)["call"], mux.Vars(r)["source"]
	if !recordingSourceID.MatchString(source) || r.Header.Get("Content-Type") != "audio/mp4" || r.ContentLength <= 0 {
		http.Error(w, "invalid recording upload", http.StatusBadRequest)
		return
	}
	if r.ContentLength > maxUploadSize {
		http.Error(w, "recording too large", http.StatusRequestEntityTooLarge)
		return
	}
	id, err := h.store.FindImport(r.Context(), callID, source)
	switch {
	case err == nil:
		writeRecordingID(w, http.StatusOK, id)
		return
	case errors.Is(err, store.ErrRecordingRemoved):
		w.WriteHeader(http.StatusGone)
		return
	case !errors.Is(err, sql.ErrNoRows):
		http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		return
	}
	file, err := os.CreateTemp(h.uploadsDir, "call-recording-*.m4a")
	if err != nil {
		http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		return
	}
	name := file.Name()
	keep := false
	defer func() {
		if !keep {
			os.Remove(name)
		}
	}()
	ltd := http.MaxBytesReader(w, r.Body, maxUploadSize)
	size, copyErr := io.Copy(file, ltd)
	closeErr := file.Close()
	if copyErr != nil || closeErr != nil || size != r.ContentLength {
		http.Error(w, "incomplete recording", http.StatusBadRequest)
		return
	}
	audio, err := os.ReadFile(name)
	if err != nil {
		http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		return
	}
	id, created, err := h.store.ImportRecording(r.Context(), callID, source, filepath.Base(name), size)
	if errors.Is(err, store.ErrRecordingRemoved) {
		w.WriteHeader(http.StatusGone)
		return
	}
	if err != nil {
		http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		return
	}
	if !created {
		writeRecordingID(w, http.StatusOK, id)
		return
	}
	keep = true
	h.StartProcessing(id, filepath.Base(name), audio)
	writeRecordingID(w, http.StatusCreated, id)
}

func writeRecordingID(w http.ResponseWriter, code int, id int64) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]int64{"id": id})
}

func isRecordingManager(r *http.Request) bool {
	return r.Header.Get("X-Call-Recording-View") == "organizer"
}

func (h *Handler) listCallRecordings(w http.ResponseWriter, r *http.Request) {
	items, err := h.store.CallRecordings(r.Context(), mux.Vars(r)["call"], !isRecordingManager(r))
	if err != nil {
		http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(items)
}

func (h *Handler) callRecording(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	id, err := strconv.ParseInt(vars["id"], 10, 64)
	if err != nil || id < 1 {
		http.Error(w, "invalid recording", http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	item, err := h.store.CallRecording(ctx, vars["call"], id)
	if errors.Is(err, sql.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		return
	}
	action := r.Method + ":" + vars["action"]
	if !isRecordingManager(r) {
		if action != "GET:protocol" || item.PublishedAt == nil {
			http.NotFound(w, r)
			return
		}
	}
	switch action {
	case "GET:detail":
		h.GetMeeting(w, r)
	case "GET:export":
		if item.Status != "completed" {
			http.NotFound(w, r)
			return
		}
		h.ExportSummary(w, r)
	case "GET:protocol":
		summary, err := h.store.GetSummary(ctx, id)
		if err != nil {
			http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
			return
		}
		if item.Status != "completed" || summary == nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, summary.JSON)
	case "GET:audio":
		h.recordingAudio(w, r, id)
	case "POST:publish":
		published, err := h.store.PublishRecording(ctx, vars["call"], id)
		if err != nil {
			http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		} else if !published {
			http.Error(w, "protocol not complete", http.StatusConflict)
		} else {
			w.WriteHeader(http.StatusNoContent)
		}
	case "POST:retry":
		if item.PublishedAt != nil {
			http.Error(w, "published protocol cannot be reprocessed", http.StatusConflict)
			return
		}
		h.Reprocess(w, r)
	case "DELETE:item":
		h.DeleteMeeting(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (h *Handler) recordingAudio(w http.ResponseWriter, r *http.Request, id int64) {
	m, err := h.store.GetMeeting(r.Context(), id)
	if err != nil || m == nil || filepath.Base(m.Filename) != m.Filename {
		http.NotFound(w, r)
		return
	}
	root, err := os.OpenRoot(h.uploadsDir)
	if err != nil {
		http.Error(w, "storage unavailable", http.StatusServiceUnavailable)
		return
	}
	defer root.Close()
	file, err := root.Open(m.Filename)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", "audio/mp4")
	w.Header().Set("Content-Disposition", `attachment; filename="recording.m4a"`)
	http.ServeContent(w, r, "recording.m4a", m.CreatedAt, file)
}
