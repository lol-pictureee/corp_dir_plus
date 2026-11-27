package api

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Maintain prunes expired operational data while the server is running.
func Maintain(ctx context.Context, db *pgxpool.Pool) {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for {
		prune(ctx, db)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func prune(ctx context.Context, db *pgxpool.Pool) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	queries := []string{
		`WITH expired AS (
			SELECT id FROM employees WHERE avatar_bytes IS NOT NULL AND avatar_expires_at<=now()
			LIMIT 500 FOR UPDATE SKIP LOCKED
		) UPDATE employees e SET avatar_bytes=NULL,avatar_base64=NULL,avatar_expires_at=NULL
		FROM expired WHERE expired.id=e.id AND e.avatar_expires_at<=now()`,
		`WITH expired AS (
			SELECT e.id FROM employees e JOIN biometric_consents c ON c.employee_id=e.id
			WHERE e.face_embedding IS NOT NULL AND c.scope='face_search' AND c.expires_at<=now()
			LIMIT 500 FOR UPDATE OF e SKIP LOCKED
		) UPDATE employees e SET face_embedding=NULL,face_embedding_created_at=NULL,face_embedding_model_version=NULL
		FROM expired WHERE expired.id=e.id AND EXISTS(
			SELECT 1 FROM biometric_consents c WHERE c.employee_id=e.id AND c.scope='face_search'
			AND c.expires_at<=now())`,
		`DELETE FROM biometric_processing_events WHERE request_id IN
			(SELECT request_id FROM biometric_processing_events WHERE created_at<now()-interval '30 days' LIMIT 5000)`,
		`DELETE FROM sessions WHERE token_hash IN
			(SELECT token_hash FROM sessions WHERE expires_at<=now() LIMIT 5000)`,
	}
	for index, query := range queries {
		if _, err := db.Exec(ctx, query); err != nil && ctx.Err() == nil {
			slog.Warn("retention operation failed", "step", index)
		}
	}
}
