package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

var ErrRecordingRemoved = errors.New("recording was removed")

type Recording struct {
	ID          int64   `json:"id"`
	Status      string  `json:"status"`
	CreatedAt   string  `json:"created_at"`
	PublishedAt *string `json:"published_at"`
}

func (s *Store) FindImport(ctx context.Context, callID, sourceID string) (int64, error) {
	return findImport(ctx, s.db, callID, sourceID)
}

type importLookup interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func findImport(ctx context.Context, db importLookup, callID, sourceID string) (int64, error) {
	var id int64
	var exists bool
	err := db.QueryRowContext(ctx, `
		SELECT r.meeting_id,m.id IS NOT NULL FROM recording_imports r
		LEFT JOIN meetings m ON m.id=r.meeting_id WHERE r.source_id=? AND r.call_id=?`,
		sourceID, callID).Scan(&id, &exists)
	if err != nil {
		return 0, fmt.Errorf("lookup recording import: %w", err)
	}
	if !exists {
		return 0, ErrRecordingRemoved
	}
	return id, nil
}

// ImportRecording stores the meeting and stable replay key atomically.
func (s *Store) ImportRecording(ctx context.Context, callID, sourceID, filename string, size int64) (int64, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, fmt.Errorf("start recording import: %w", err)
	}
	defer tx.Rollback()
	if id, err := findImport(ctx, tx, callID, sourceID); !errors.Is(err, sql.ErrNoRows) {
		return id, false, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	var id int64
	err = tx.QueryRowContext(ctx, `
		INSERT INTO meetings (filename,original_name,size_bytes,status,created_at,updated_at)
		VALUES (?,'Запись созвона.m4a',?,'transcribing',?,?) RETURNING id`, filename, size, now, now).Scan(&id)
	if err != nil {
		return 0, false, fmt.Errorf("insert recording: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO recording_imports (source_id,call_id,meeting_id) VALUES (?,?,?)`,
		sourceID, callID, id); err != nil {
		return 0, false, fmt.Errorf("attach recording to call: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, false, fmt.Errorf("commit recording import: %w", err)
	}
	return id, true, nil
}

func (s *Store) IsCallRecording(ctx context.Context, id int64) (bool, error) {
	var linked bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM recording_imports WHERE meeting_id=?)`,
		id).Scan(&linked)
	return linked, err
}

func (s *Store) CallRecordings(ctx context.Context, callID string, publishedOnly bool) ([]Recording, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT m.id,m.status,m.created_at,r.published_at FROM recording_imports r
		JOIN meetings m ON m.id=r.meeting_id WHERE r.call_id=? AND (NOT ? OR r.published_at IS NOT NULL)
		ORDER BY m.id DESC LIMIT 100`, callID, publishedOnly)
	if err != nil {
		return nil, fmt.Errorf("list call recordings: %w", err)
	}
	defer rows.Close()
	items := []Recording{}
	for rows.Next() {
		var item Recording
		if err := rows.Scan(&item.ID, &item.Status, &item.CreatedAt, &item.PublishedAt); err != nil {
			return nil, fmt.Errorf("scan call recording: %w", err)
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) CallRecording(ctx context.Context, callID string, id int64) (Recording, error) {
	var item Recording
	err := s.db.QueryRowContext(ctx, `
		SELECT m.id,m.status,m.created_at,r.published_at FROM recording_imports r
		JOIN meetings m ON m.id=r.meeting_id WHERE r.call_id=? AND m.id=?`, callID, id).
		Scan(&item.ID, &item.Status, &item.CreatedAt, &item.PublishedAt)
	return item, err
}

func (s *Store) PublishRecording(ctx context.Context, callID string, id int64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `
		UPDATE recording_imports SET published_at=coalesce(published_at,?)
		WHERE call_id=? AND meeting_id=? AND EXISTS (
			SELECT 1 FROM meetings m JOIN meeting_summary s ON s.meeting_id=m.id
			WHERE m.id=? AND m.status='completed' AND s.summary_json IS NOT NULL)`,
		time.Now().UTC().Format(time.RFC3339), callID, id, id)
	if err != nil {
		return false, fmt.Errorf("publish call recording: %w", err)
	}
	count, err := res.RowsAffected()
	return count == 1, err
}
