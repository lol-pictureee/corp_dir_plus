package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

const callAppID = "corp_dir_plus"
const callXMPPDomain = "meet.jitsi"
const callTokenLifetime = 2 * time.Minute

type callConfig struct {
	origin, signingKey, attendanceKey, importKey string
}

func loadCallConfig() (callConfig, error) {
	cfg := callConfig{
		origin: os.Getenv("CALLS_JITSI_ORIGIN"), signingKey: os.Getenv("CALLS_JWT_SECRET"),
		attendanceKey: os.Getenv("CALLS_ATTENDANCE_SECRET"),
		importKey:     os.Getenv("CALLS_IMPORT_SECRET"),
	}
	if cfg.origin == "" {
		return callConfig{}, nil
	}
	u, err := url.Parse(cfg.origin)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Path != "" ||
		u.RawQuery != "" || u.Fragment != "" || u.ForceQuery {
		return callConfig{}, errors.New("invalid calls origin")
	}
	isLoopback := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"
	if u.Scheme != "https" && !(u.Scheme == "http" && isLoopback) {
		return callConfig{}, errors.New("calls require https outside localhost")
	}
	if len(cfg.signingKey) < 32 || len(cfg.attendanceKey) < 32 || cfg.signingKey == cfg.attendanceKey {
		return callConfig{}, errors.New("calls require distinct signing and attendance secrets of at least 32 bytes")
	}
	if cfg.importKey != "" && (len(cfg.importKey) < 32 || cfg.importKey == cfg.signingKey || cfg.importKey == cfg.attendanceKey) {
		return callConfig{}, errors.New("recording importer requires a separate secret of at least 32 bytes")
	}
	return cfg, nil
}

func (s *server) registerCalls(a *gin.RouterGroup) {
	g := a.Group("/calls")
	g.GET("", s.listCalls)
	g.POST("", requireHR, s.createCall)
	g.GET("/:id", s.getCall)
	g.POST("/:id/join", s.joinCall)
	g.POST("/:id/end", s.endCall)
	g.GET("/:id/attendance", s.callAttendance)
	g.GET("/:id/recordings", s.listCallRecordings)
	g.GET("/:id/recordings/:recording/:action", s.forwardCallRecording)
	g.POST("/:id/recordings/:recording/:action", s.forwardCallRecording)
	g.DELETE("/:id/recordings/:recording/:action", s.forwardCallRecording)
}

type call struct {
	ID          string     `json:"id"`
	OrganizerID string     `json:"organizer_id"`
	Title       string     `json:"title"`
	CreatedAt   time.Time  `json:"created_at"`
	EndedAt     *time.Time `json:"ended_at"`
}

const visibleCall = `(m.organizer_id=$1 OR EXISTS (
	SELECT 1 FROM call_invites i WHERE i.call_id=m.id AND i.user_id=$1))`

func (s *server) listCalls(c *gin.Context) {
	rows, err := s.db.Query(c.Request.Context(), `
		SELECT m.id,m.organizer_id,m.title,m.created_at,m.ended_at FROM calls m
		WHERE `+visibleCall+` ORDER BY m.created_at DESC,m.id DESC LIMIT 100`, current(c).ID)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer rows.Close()
	calls := []call{}
	for rows.Next() {
		var m call
		if err := rows.Scan(&m.ID, &m.OrganizerID, &m.Title, &m.CreatedAt, &m.EndedAt); err != nil {
			dbFailure(c, err)
			return
		}
		calls = append(calls, m)
	}
	if err := rows.Err(); err != nil {
		dbFailure(c, err)
		return
	}
	c.JSON(200, gin.H{"calls": calls, "conference_enabled": s.cfg.Calls.origin != ""})
}

func (s *server) createCall(c *gin.Context) {
	if s.cfg.Calls.origin == "" {
		fail(c, 503, "CALLS_DISABLED", "Сервис созвонов не настроен")
		return
	}
	var input struct {
		Title        string   `json:"title"`
		InviteEmails []string `json:"invite_emails"`
	}
	if !decodeJSON(c, &input) {
		return
	}
	input.Title = strings.TrimSpace(input.Title)
	if input.Title == "" || utf8.RuneCountInString(input.Title) > 120 ||
		strings.ContainsFunc(input.Title, unicode.IsControl) || len(input.InviteEmails) > 50 {
		fail(c, 400, "VALIDATION", "Проверьте название и список приглашённых (до 50)")
		return
	}
	actor := current(c)
	emails := make([]string, 0, len(input.InviteEmails))
	seen := map[string]bool{actor.Email: true}
	for _, email := range input.InviteEmails {
		email = strings.ToLower(strings.TrimSpace(email))
		if !validEmail(email) {
			fail(c, 400, "VALIDATION", "Проверьте адреса приглашённых")
			return
		}
		if !seen[email] {
			emails = append(emails, email)
			seen[email] = true
		}
	}
	ctx := c.Request.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer tx.Rollback(ctx)
	m := call{OrganizerID: actor.ID, Title: input.Title}
	err = tx.QueryRow(ctx, `INSERT INTO calls (organizer_id,title) VALUES ($1,$2) RETURNING id,created_at`,
		m.OrganizerID, m.Title).Scan(&m.ID, &m.CreatedAt)
	if err != nil {
		dbFailure(c, err)
		return
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO call_invites (call_id,user_id)
		SELECT $1,id FROM users WHERE lower(email)=ANY($2) AND is_active`, m.ID, emails)
	if err != nil {
		dbFailure(c, err)
		return
	}
	if tag.RowsAffected() != int64(len(emails)) {
		fail(c, 400, "UNKNOWN_INVITEE", "Одна или несколько учётных записей не найдены или отключены")
		return
	}
	if err := audit(c, tx, "call.create", m.ID); err != nil {
		dbFailure(c, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		dbFailure(c, err)
		return
	}
	c.JSON(201, m)
}

func (s *server) visibleCall(c *gin.Context) (call, bool) {
	id, ok := recordID(c)
	if !ok {
		return call{}, false
	}
	var m call
	err := s.db.QueryRow(c.Request.Context(), `
		SELECT m.id,m.organizer_id,m.title,m.created_at,m.ended_at FROM calls m
		WHERE m.id=$2 AND `+visibleCall, current(c).ID, id).
		Scan(&m.ID, &m.OrganizerID, &m.Title, &m.CreatedAt, &m.EndedAt)
	if err != nil {
		dbFailure(c, err)
		return call{}, false
	}
	return m, true
}

func (s *server) getCall(c *gin.Context) {
	if m, ok := s.visibleCall(c); ok {
		c.JSON(200, struct {
			call
			RecordingEnabled bool `json:"recording_enabled"`
		}{call: m, RecordingEnabled: s.cfg.Calls.importKey != ""})
	}
}

func (s *server) joinCall(c *gin.Context) {
	m, ok := s.visibleCall(c)
	if !ok {
		return
	}
	if m.EndedAt != nil {
		fail(c, 409, "CALL_ENDED", "Встреча уже завершена")
		return
	}
	if s.cfg.Calls.origin == "" {
		fail(c, 503, "CALLS_DISABLED", "Сервис созвонов не настроен")
		return
	}
	actor := current(c)
	displayName := actor.Email
	if actor.EmployeeID != nil {
		err := s.db.QueryRow(c.Request.Context(), `
			SELECT concat_ws(' ', first_name,last_name) FROM employees WHERE id=$1`, *actor.EmployeeID).
			Scan(&displayName)
		if err != nil {
			dbFailure(c, err)
			return
		}
	}
	room := "call-" + m.ID
	token, err := s.cfg.Calls.joinToken(time.Now(), room, actor.ID, displayName, actor.ID == m.OrganizerID)
	if err != nil {
		fail(c, 500, "CALL_TOKEN_ERROR", "Не удалось подготовить подключение")
		return
	}
	c.JSON(200, gin.H{"origin": s.cfg.Calls.origin, "room": room, "token": token})
}

func (cfg callConfig) joinToken(now time.Time, room, userID, name string, moderator bool) (string, error) {
	body, err := json.Marshal(gin.H{
		"iss": callAppID, "aud": callAppID, "sub": callXMPPDomain, "room": room,
		"exp": now.Add(callTokenLifetime).Unix(), "nbf": now.Add(-10 * time.Second).Unix(),
		"context": gin.H{
			"user":     gin.H{"id": userID, "name": name, "moderator": moderator},
			"features": gin.H{"recording": moderator && cfg.importKey != ""},
		},
	})
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding
	input := enc.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + enc.EncodeToString(body)
	mac := hmac.New(sha256.New, []byte(cfg.signingKey))
	_, _ = mac.Write([]byte(input))
	return input + "." + enc.EncodeToString(mac.Sum(nil)), nil
}

func (s *server) endCall(c *gin.Context) {
	m, ok := s.visibleCall(c)
	if !ok {
		return
	}
	if m.OrganizerID != current(c).ID {
		forbidden(c)
		return
	}
	ctx := c.Request.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `UPDATE calls SET ended_at=now() WHERE id=$1 AND ended_at IS NULL`, m.ID)
	if err != nil {
		dbFailure(c, err)
		return
	}
	if tag.RowsAffected() > 0 {
		if err := audit(c, tx, "call.end", m.ID); err != nil {
			dbFailure(c, err)
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		dbFailure(c, err)
		return
	}
	c.Status(204)
}

type attendanceEvent struct {
	Room         string `json:"room"`
	UserID       string `json:"user_id"`
	ConnectionID string `json:"connection_id"`
	JoinedAt     int64  `json:"joined_at"`
	LeftAt       *int64 `json:"left_at,omitempty"`
}

func (e attendanceEvent) callID(now time.Time) (string, bool) {
	id, hasPrefix := strings.CutPrefix(e.Room, "call-")
	if !hasPrefix || !isCanonicalUUID(id) || !isCanonicalUUID(e.UserID) || !isCanonicalUUID(e.ConnectionID) {
		return "", false
	}
	if e.JoinedAt <= 0 || e.JoinedAt > now.Add(time.Minute).Unix() {
		return "", false
	}
	if e.LeftAt != nil && (*e.LeftAt < e.JoinedAt || *e.LeftAt > now.Add(time.Minute).Unix()) {
		return "", false
	}
	return id, true
}

func isCanonicalUUID(s string) bool {
	id, err := uuid.Parse(s)
	return err == nil && id != uuid.Nil && id.String() == s
}

func (s *server) receiveCallAttendance(c *gin.Context) {
	if s.cfg.Calls.attendanceKey == "" ||
		subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")),
			[]byte("Bearer "+s.cfg.Calls.attendanceKey)) != 1 {
		fail(c, 401, "INVALID_SERVICE", "Недействительная служебная авторизация")
		return
	}
	var event attendanceEvent
	if !decodeJSON(c, &event) {
		return
	}
	id, ok := event.callID(time.Now())
	if !ok {
		fail(c, 400, "INVALID_EVENT", "Некорректное событие посещаемости")
		return
	}
	var left *time.Time
	if event.LeftAt != nil {
		value := time.Unix(*event.LeftAt, 0).UTC()
		left = &value
	}
	_, err := s.db.Exec(c.Request.Context(), `
		INSERT INTO call_attendance AS p (call_id,connection_id,user_id,joined_at,left_at)
		SELECT m.id,$3,$1,$4,$5 FROM calls m WHERE m.id=$2 AND `+visibleCall+`
		ON CONFLICT (call_id,connection_id) DO UPDATE SET left_at=excluded.left_at
		WHERE p.user_id=excluded.user_id AND p.joined_at=excluded.joined_at
		  AND p.left_at IS NULL AND excluded.left_at IS NOT NULL`,
		event.UserID, id, event.ConnectionID, time.Unix(event.JoinedAt, 0).UTC(), left)
	if err != nil {
		dbFailure(c, err)
		return
	}
	c.Status(204)
}

func (s *server) callAttendance(c *gin.Context) {
	m, ok := s.visibleCall(c)
	if !ok {
		return
	}
	if m.OrganizerID != current(c).ID {
		forbidden(c)
		return
	}
	var data []byte
	err := s.db.QueryRow(c.Request.Context(), `
		SELECT coalesce(jsonb_agg(jsonb_build_object(
		  'user_id', p.user_id, 'email',u.email, 'joined_at',p.joined_at,'left_at',p.left_at
		) ORDER BY p.joined_at,p.connection_id),'[]'::jsonb)
		FROM call_attendance p JOIN users u ON u.id=p.user_id WHERE p.call_id=$1`, m.ID).Scan(&data)
	if err != nil {
		dbFailure(c, err)
		return
	}
	c.Data(200, "application/json", data)
}
