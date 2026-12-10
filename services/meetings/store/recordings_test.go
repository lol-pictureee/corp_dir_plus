package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func TestRecordingImportLifecycle(t *testing.T) {
	ctx := context.Background()
	db, err := New(filepath.Join(t.TempDir(), "meetings.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Open(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	const call = "8d6fd0d4-40ce-4595-8357-20e59aea0aff"
	id, created, err := db.ImportRecording(ctx, call, "source", "record-test.m4a", 123)
	if err != nil || !created || id < 1 {
		t.Fatalf("first import: id=%d created=%v err=%v", id, created, err)
	}
	again, created, err := db.ImportRecording(ctx, call, "source", "retry.m4a", 123)
	if err != nil || created || again != id {
		t.Fatalf("replayed import: id=%d created=%v err=%v", again, created, err)
	}
	if manual, err := db.ListMeetings(ctx, 10, 0); err != nil || len(manual) != 0 {
		t.Fatalf("private recording leaked into manual archive: %v, %v", manual, err)
	}
	if published, err := db.CallRecordings(ctx, call, true); err != nil || len(published) != 0 {
		t.Fatalf("draft leaked to participant: %v, %v", published, err)
	}
	if done, err := db.PublishRecording(ctx, call, id); err != nil || done {
		t.Fatalf("unfinished draft published: %v, %v", done, err)
	}
	if err := db.SaveSummary(ctx, id, `{"summary":"Test"}`, "Test"); err != nil {
		t.Fatal(err)
	}
	if err := db.UpdateMeetingStatus(ctx, id, "completed", nil); err != nil {
		t.Fatal(err)
	}
	if done, err := db.PublishRecording(ctx, call, id); err != nil || !done {
		t.Fatalf("completed draft not published: %v, %v", done, err)
	}
	if published, err := db.CallRecordings(ctx, call, true); err != nil || len(published) != 1 || published[0].ID != id {
		t.Fatalf("published result missing: %v, %v", published, err)
	}
	if err := db.ClaimProcessing(ctx, id); !errors.Is(err, ErrMeetingBusy) {
		t.Fatalf("published recording can be changed: %v", err)
	}
	if err := db.QueueDeletion(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.ImportRecording(ctx, call, "source", "resurrect.m4a", 123); !errors.Is(err, ErrRecordingRemoved) {
		t.Fatalf("removed recording did not retain its replay key: %v", err)
	}
}
