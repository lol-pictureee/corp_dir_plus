package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gorilla/mux"
	"meeting-summarizer/models"
)

func TestDeleteMeetingRemovesDataAndAudio(t *testing.T) {
	h, cleanup := setupTestHandler(t)
	defer cleanup()
	ctx := context.Background()
	h.uploadsDir = t.TempDir()
	file := filepath.Join(h.uploadsDir, "fixture.wav")
	if err := os.WriteFile(file, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	m := &models.Meeting{Filename: "fixture.wav", OriginalName: "fixture.wav", SizeBytes: 7, Status: models.StatusTranscribing}
	if err := h.store.CreateMeeting(ctx, m); err != nil {
		t.Fatal(err)
	}
	if err := h.store.SaveTranscriptSegments(ctx, m.ID, models.Transcript{
		Segments:       []models.TranscriptSegment{{Text: "Test"}},
		SpeechOverlaps: []models.SpeechOverlap{{StartTime: 1.25, EndTime: 2.5}},
	}); err != nil {
		t.Fatal(err)
	}
	if rows, err := h.store.GetTranscriptSegments(ctx, m.ID); err != nil || len(rows.Segments) != 1 ||
		len(rows.SpeechOverlaps) != 1 || rows.SpeechOverlaps[0].StartTime != 1.25 || rows.SpeechOverlaps[0].EndTime != 2.5 {
		t.Fatalf("unexpected transcript=%+v, err=%v", rows, err)
	}
	if text, err := h.store.FullText(ctx, m.ID); err != nil || text != "[0.0 — 0.0] Test\n" {
		t.Fatalf("text must only contain speech, got %q, err=%v", text, err)
	}
	if err := h.store.SaveSummary(ctx, m.ID, `{"summary":"Test"}`, "Test"); err != nil {
		t.Fatal(err)
	}

	router := mux.NewRouter()
	SetupRoutes(router, h)
	path := fmt.Sprintf("/api/meetings/%d", m.ID)
	remove := func(expected int) {
		t.Helper()
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodDelete, path, nil))
		if response.Code != expected {
			t.Fatalf("delete status=%d, want %d", response.Code, expected)
		}
	}
	remove(http.StatusConflict)
	if _, err := os.Stat(file); err != nil {
		t.Fatal(err)
	}
	if err := h.store.UpdateMeetingStatus(ctx, m.ID, models.StatusCompleted, nil); err != nil {
		t.Fatal(err)
	}
	remove(http.StatusNoContent)
	if _, err := h.store.GetMeeting(ctx, m.ID); err == nil {
		t.Fatal("meeting still exists")
	}
	if rows, err := h.store.GetTranscriptSegments(ctx, m.ID); err != nil || len(rows.Segments) != 0 || len(rows.SpeechOverlaps) != 0 {
		t.Fatalf("remaining segments=%v, err=%v", rows, err)
	}
	if summary, err := h.store.GetSummary(ctx, m.ID); err != nil || summary != nil {
		t.Fatalf("remaining summary=%v, err=%v", summary, err)
	}
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("audio file still exists: %v", err)
	}
	remove(http.StatusNotFound)
}
