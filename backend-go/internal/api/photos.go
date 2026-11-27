package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

const maxPhoto = 5 << 20

type photoInput struct {
	image  []byte
	mime   string
	fields map[string]string
}

func readPhoto(c *gin.Context) (photoInput, bool) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxPhoto+(16<<10))
	input := photoInput{fields: map[string]string{}}
	reader, err := c.Request.MultipartReader()
	if err != nil {
		fail(c, 415, "INVALID_MULTIPART", "Загрузите изображение в поле photo")
		return input, false
	}
	for count := 0; ; count++ {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil || count >= 5 {
			var sizeError *http.MaxBytesError
			if errors.As(err, &sizeError) {
				fail(c, 413, "FILE_TOO_LARGE", "Максимальный размер файла — 5 МБ")
			} else {
				fail(c, 400, "INVALID_MULTIPART", "Проверьте запрос загрузки")
			}
			return input, false
		}
		name := part.FormName()
		if name == "photo" && input.image == nil {
			data, err := io.ReadAll(io.LimitReader(part, maxPhoto+1))
			if len(data) > maxPhoto {
				fail(c, 413, "FILE_TOO_LARGE", "Максимальный размер файла — 5 МБ")
				return input, false
			}
			if err != nil {
				fail(c, 400, "INVALID_IMAGE", "Не удалось прочитать изображение")
				return input, false
			}
			input.image = data
			input.mime = http.DetectContentType(data)
		} else if name == "threshold" || name == "max_results" || name == "method" {
			value, err := io.ReadAll(io.LimitReader(part, 65))
			_, duplicate := input.fields[name]
			if err != nil || len(value) > 64 || duplicate {
				fail(c, 400, "VALIDATION", "Проверьте параметры поиска")
				return input, false
			}
			input.fields[name] = string(value)
		} else {
			fail(c, 400, "INVALID_MULTIPART", "Недопустимое поле загрузки")
			return input, false
		}
	}
	if len(input.image) == 0 {
		fail(c, 400, "PHOTO_REQUIRED", "Выберите фотографию")
		return input, false
	}
	switch input.mime {
	case "image/jpeg", "image/png", "image/webp":
		return input, true
	default:
		fail(c, 415, "UNSUPPORTED_IMAGE", "Поддерживаются JPEG, PNG и WebP")
		return input, false
	}
}

var photoErrors = map[string]string{
	"CONSENT_REQUIRED":        "Требуется действующее основание обработки",
	"FILE_TOO_LARGE":          "Максимальный размер файла — 5 МБ",
	"IMAGE_TOO_LARGE":         "Слишком большое разрешение изображения",
	"UNSUPPORTED_IMAGE":       "Формат изображения не поддерживается",
	"INVALID_IMAGE":           "Файл повреждён или не является изображением",
	"FACE_NOT_FOUND":          "На фотографии не найдено лицо",
	"MULTIPLE_FACES_DETECTED": "На фотографии несколько лиц. Загрузите снимок с одним лицом",
	"INVALID_EMBEDDING":       "Не удалось обработать лицо",
}

func (s *server) callPhoto(c *gin.Context, path string, input photoInput) ([]byte, bool) {
	request, err := http.NewRequestWithContext(c.Request.Context(), "POST",
		s.cfg.BiometricURL+path, bytes.NewReader(input.image))
	if err != nil {
		fail(c, 502, "PHOTO_UNAVAILABLE", "Сервис обработки фото недоступен")
		return nil, false
	}
	request.Header.Set("Content-Type", input.mime)
	request.Header.Set("Authorization", "Bearer "+s.cfg.BiometricToken)
	request.Header.Set("X-Request-Id", c.GetString("request_id"))
	response, err := s.client.Do(request)
	if err != nil {
		var timeout net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout()) {
			fail(c, 504, "PHOTO_TIMEOUT", "Сервис обработки фото не ответил вовремя")
		} else {
			fail(c, 502, "PHOTO_UNAVAILABLE", "Сервис обработки фото недоступен")
		}
		return nil, false
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 2<<20))
	if err == nil && response.StatusCode == 200 {
		return data, true
	}
	var body struct {
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(data, &body); err == nil {
		if message, ok := photoErrors[body.Detail]; ok {
			fail(c, response.StatusCode, body.Detail, message)
			return nil, false
		}
	}
	fail(c, 502, "PHOTO_UNAVAILABLE", "Сервис обработки фото недоступен")
	return nil, false
}

func (s *server) getAvatar(c *gin.Context) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	var photo []byte
	err := s.db.QueryRow(c.Request.Context(), `SELECT e.avatar_bytes FROM employees e WHERE `+visibleEmployee+
		` AND e.id=$4 AND e.avatar_bytes IS NOT NULL AND e.avatar_expires_at>now() AND EXISTS(
		SELECT 1 FROM biometric_consents WHERE employee_id=e.id AND scope='avatar'
		AND status='granted' AND expires_at>now())`, append(rowScope(current(c)), id)...).Scan(&photo)
	if err != nil {
		dbFailure(c, err)
		return
	}
	c.Data(200, "image/jpeg", photo)
}

func consentRequired(c *gin.Context) {
	fail(c, 403, "CONSENT_REQUIRED", photoErrors["CONSENT_REQUIRED"])
}

func (s *server) checkConsent(c *gin.Context, id, scope string) bool {
	var valid bool
	err := s.db.QueryRow(c.Request.Context(), `SELECT EXISTS(
		SELECT 1 FROM employees e JOIN biometric_consents b ON b.employee_id=e.id
		WHERE e.id=$1 AND e.is_active AND b.scope=$2 AND b.status='granted' AND b.expires_at>now())`,
		id, scope).Scan(&valid)
	if err != nil {
		dbFailure(c, err)
		return false
	}
	if !valid {
		consentRequired(c)
	}
	return valid
}

func (s *server) setAvatar(c *gin.Context) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	ctx := c.Request.Context()
	var consentVersion time.Time
	err := s.db.QueryRow(ctx, `SELECT b.updated_at FROM employees e
		JOIN biometric_consents b ON b.employee_id=e.id
		WHERE e.id=$1 AND e.is_active AND b.scope='avatar'
		AND b.status='granted' AND b.expires_at>clock_timestamp()`, id).Scan(&consentVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		consentRequired(c)
		return
	}
	if err != nil {
		dbFailure(c, err)
		return
	}
	input, ok := readPhoto(c)
	if !ok {
		return
	}
	clean, ok := s.callPhoto(c, "/internal/avatar", input)
	if !ok {
		return
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer tx.Rollback(ctx)
	if err := lockEmployee(c, tx, id); err != nil {
		dbFailure(c, err)
		return
	}
	tag, err := tx.Exec(ctx, `UPDATE employees e SET avatar_bytes=$2,avatar_base64=NULL,
		avatar_expires_at=b.expires_at,updated_at=now()
		FROM biometric_consents b WHERE e.id=$1 AND e.is_active AND b.employee_id=e.id
			AND b.scope='avatar' AND b.status='granted' AND b.expires_at>clock_timestamp()
			AND b.updated_at=$3`, id, clean, consentVersion)
	if err == nil && tag.RowsAffected() == 0 {
		consentRequired(c)
		return
	}
	finishPhotoWrite(c, tx, err, "avatar.save", id)
}

func (s *server) deleteAvatar(c *gin.Context) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	s.removeStoredPhoto(c, id, "avatar")
}

func (s *server) deleteTemplate(c *gin.Context) {
	if !canManageBio(current(c)) {
		forbidden(c)
		return
	}
	id, ok := recordID(c)
	if !ok {
		return
	}
	s.removeStoredPhoto(c, id, "face_search")
}

func (s *server) removeStoredPhoto(c *gin.Context, id, scope string) {
	ctx := c.Request.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer tx.Rollback(ctx)
	if err := lockEmployee(c, tx, id); err != nil {
		dbFailure(c, err)
		return
	}
	err = clearPhoto(c, tx, id, scope)
	finishPhotoWrite(c, tx, err, scope+".delete", id)
}

func clearPhoto(c *gin.Context, tx pgx.Tx, id, scope string) error {
	fields := "avatar_bytes=NULL,avatar_base64=NULL,avatar_expires_at=NULL"
	if scope == "face_search" {
		fields = "face_embedding=NULL,face_embedding_created_at=NULL,face_embedding_model_version=NULL"
	}
	if _, err := tx.Exec(c.Request.Context(),
		"UPDATE employees SET "+fields+",updated_at=now() WHERE id=$1", id); err != nil {
		return err
	}
	_, err := tx.Exec(c.Request.Context(),
		"UPDATE biometric_consents SET updated_at=clock_timestamp() WHERE employee_id=$1 AND scope=$2", id, scope)
	return err
}

func lockEmployee(c *gin.Context, tx pgx.Tx, id string) error {
	var exists string
	return tx.QueryRow(c.Request.Context(), "SELECT id::text FROM employees WHERE id=$1 FOR UPDATE", id).Scan(&exists)
}

func finishPhotoWrite(c *gin.Context, tx pgx.Tx, err error, action, id string) {
	if err == nil {
		err = audit(c, tx, action, id)
	}
	if err == nil {
		err = tx.Commit(c.Request.Context())
	}
	if err != nil {
		dbFailure(c, err)
		return
	}
	c.Status(204)
}

func canManageBio(actor principal) bool { return actor.isHR() && actor.BioManage }

func (s *server) bioStatus(c *gin.Context) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	actor := current(c)
	if !actor.isSelf(id) && !actor.isHR() {
		forbidden(c)
		return
	}
	s.jsonQuery(c, `SELECT jsonb_build_object(
		'has_template',$2::boolean AND e.face_embedding IS NOT NULL AND EXISTS (
			SELECT 1 FROM biometric_consents b WHERE b.employee_id=e.id AND b.scope='face_search'
			AND b.status='granted' AND b.expires_at>now()),
		'face_embedding_created_at',CASE WHEN $2 THEN e.face_embedding_created_at END,
		'face_embedding_model_version',CASE WHEN $2 THEN e.face_embedding_model_version END,
		'consents',coalesce((SELECT jsonb_agg(jsonb_build_object('scope',scope,'status',
			CASE WHEN status='granted' AND expires_at<=now() THEN 'expired' ELSE status END,
			'expires_at',expires_at,'granted_at',granted_at,'revoked_at',revoked_at))
			FROM biometric_consents WHERE employee_id=e.id AND ($2 OR scope='avatar')),'[]'::jsonb))
		FROM employees e WHERE e.id=$1`, id, actor.isSelf(id) || canManageBio(actor))
}

type consentInput struct {
	Scope     string `json:"scope"`
	Reference string `json:"legal_basis"`
	ExpiresAt string `json:"expires_at"`
}

func (s *server) grantConsent(c *gin.Context)  { s.writeConsent(c, true) }
func (s *server) revokeConsent(c *gin.Context) { s.writeConsent(c, false) }

func (s *server) writeConsent(c *gin.Context, grant bool) {
	id, ok := recordID(c)
	if !ok {
		return
	}
	var input consentInput
	if !decodeJSON(c, &input) {
		return
	}
	if input.Scope != "avatar" && input.Scope != "face_search" {
		fail(c, 400, "VALIDATION", "Выберите область действия основания")
		return
	}
	actor := current(c)
	manage := (input.Scope == "avatar" && actor.isHR()) || (input.Scope == "face_search" && canManageBio(actor))
	if !manage && (grant || !actor.isSelf(id)) {
		forbidden(c)
		return
	}
	var expiry time.Time
	if grant {
		var err error
		expiry, err = time.Parse(time.RFC3339, input.ExpiresAt)
		if err != nil || !expiry.After(time.Now()) || expiry.After(time.Now().AddDate(1, 0, 0)) ||
			strings.TrimSpace(input.Reference) == "" || len(input.Reference) > 1000 {
			fail(c, 400, "VALIDATION", "Укажите основание и срок действия до одного года")
			return
		}
	}
	ctx := c.Request.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		dbFailure(c, err)
		return
	}
	defer tx.Rollback(ctx)
	if err := lockEmployee(c, tx, id); err != nil {
		dbFailure(c, err)
		return
	}
	op := "consent.revoke"
	if grant {
		op = "consent.grant"
		var active bool
		err = tx.QueryRow(ctx, "SELECT is_active FROM employees WHERE id=$1", id).Scan(&active)
		if err == nil && !active {
			fail(c, 409, "INACTIVE_EMPLOYEE", "Профиль деактивирован")
			return
		}
		if err == nil {
			err = clearPhoto(c, tx, id, input.Scope)
		}
		if err == nil {
			_, err = tx.Exec(ctx, `INSERT INTO biometric_consents(employee_id,scope,legal_basis,status,granted_at,expires_at)
				VALUES($1,$2,$3,'granted',now(),$4) ON CONFLICT (employee_id,scope) DO UPDATE SET
				legal_basis=excluded.legal_basis,status='granted',granted_at=now(),
				revoked_at=NULL,expires_at=excluded.expires_at,updated_at=clock_timestamp()`,
				id, input.Scope, input.Reference, expiry)
		}
	} else {
		_, err = tx.Exec(ctx, `UPDATE biometric_consents SET status='revoked',revoked_at=now(),updated_at=clock_timestamp()
			WHERE employee_id=$1 AND scope=$2 AND status='granted'`, id, input.Scope)
		if err == nil {
			err = clearPhoto(c, tx, id, input.Scope)
		}
	}
	finishPhotoWrite(c, tx, err, op+"."+input.Scope, id)
}

func (s *server) allowPhoto(c *gin.Context) bool {
	if s.photoCap.Allow() {
		return true
	}
	c.Header("Retry-After", "2")
	fail(c, 429, "RATE_LIMIT", "Слишком много запросов. Повторите позже")
	return false
}

func (s *server) trackPhoto(c *gin.Context, action string) bool {
	if _, err := s.db.Exec(c.Request.Context(), `INSERT INTO biometric_processing_events
		(request_id,actor_id,operation,outcome) VALUES($1,$2,$3,'started')`,
		c.GetString("request_id"), current(c).ID, action); err != nil {
		dbFailure(c, err)
		return false
	}
	return true
}

func (s *server) markPhoto(c *gin.Context, outcome string) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 2*time.Second)
	defer cancel()
	_, err := s.db.Exec(ctx, "UPDATE biometric_processing_events SET outcome=$2 WHERE request_id=$1",
		c.GetString("request_id"), outcome)
	return err
}

func (s *server) completePhoto(c *gin.Context, ok bool) bool {
	outcome := "error"
	if ok {
		outcome = "success"
	}
	if err := s.markPhoto(c, outcome); err != nil && ok {
		dbFailure(c, err)
		return false
	}
	return ok
}

func (s *server) createEmbedding(c *gin.Context) {
	if !canManageBio(current(c)) {
		forbidden(c)
		return
	}
	id, ok := recordID(c)
	if !ok || !s.checkConsent(c, id, "face_search") || !s.allowPhoto(c) {
		return
	}
	input, ok := readPhoto(c)
	if !ok || !s.trackPhoto(c, "template.write") {
		return
	}
	_, ok = s.callPhoto(c, "/api/v1/employees/create-embedding?employee_id="+id, input)
	if !s.completePhoto(c, ok) {
		return
	}
	c.JSON(200, gin.H{"success": true, "request_id": c.GetString("request_id")})
}

type candidate struct {
	EmployeeID      string  `json:"employee_id"`
	FullName        string  `json:"full_name"`
	Department      string  `json:"department"`
	Position        string  `json:"position"`
	Email           string  `json:"email"`
	AvatarURL       *string `json:"avatar_url"`
	Similarity      float64 `json:"similarity"`
	MatchPercentage float64 `json:"match_percentage"`
	Metric          string  `json:"metric"`
}

func (s *server) searchPhoto(c *gin.Context) {
	actor := current(c)
	if !actor.BioSearch || actor.Role == "employee" || (actor.Role == "manager" && actor.DepartmentID == nil) {
		forbidden(c)
		return
	}
	if !s.allowPhoto(c) {
		return
	}
	input, ok := readPhoto(c)
	if !ok {
		return
	}
	params := url.Values{}
	threshold := 0.8
	limit := 5
	var err error
	if value := input.fields["threshold"]; value != "" {
		threshold, err = strconv.ParseFloat(value, 64)
		if err != nil || math.IsNaN(threshold) || threshold < 0 || threshold > 1 {
			fail(c, 400, "VALIDATION", "Порог сходства должен быть от 0 до 1")
			return
		}
	}
	if value := input.fields["max_results"]; value != "" {
		limit, err = strconv.Atoi(value)
		if err != nil || limit < 1 || limit > 20 {
			fail(c, 400, "VALIDATION", "Число результатов должно быть от 1 до 20")
			return
		}
	}
	if method := input.fields["method"]; method != "" && method != "cosine" {
		fail(c, 400, "VALIDATION", "Поддерживается косинусное сходство")
		return
	}
	params.Set("threshold", strconv.FormatFloat(threshold, 'g', -1, 64))
	params.Set("max_results", strconv.Itoa(limit))
	if actor.Role == "manager" {
		params.Set("department_id", *actor.DepartmentID)
	}
	if !s.trackPhoto(c, "photo.search") {
		return
	}
	data, ok := s.callPhoto(c, "/api/v1/employees/search-by-photo?"+params.Encode(), input)
	if !ok {
		s.completePhoto(c, false)
		return
	}
	var internal struct {
		Results  []candidate `json:"results"`
		Duration float64     `json:"search_time_ms"`
	}
	if err := json.Unmarshal(data, &internal); err != nil || internal.Results == nil || len(internal.Results) > limit {
		s.completePhoto(c, false)
		fail(c, 502, "PHOTO_UNAVAILABLE", "Некорректный ответ сервиса обработки фото")
		return
	}
	ids := make([]string, 0, len(internal.Results))
	for _, item := range internal.Results {
		ids = append(ids, item.EmployeeID)
	}
	results, err := s.projectCandidates(c, actor, ids, internal.Results)
	if err != nil {
		s.completePhoto(c, false)
		dbFailure(c, err)
		return
	}
	if !s.completePhoto(c, true) {
		return
	}
	c.JSON(200, gin.H{"success": true, "results": results, "total_found": len(results),
		"search_time_ms": internal.Duration, "request_id": c.GetString("request_id")})
}

func (s *server) projectCandidates(c *gin.Context, actor principal, ids []string, scored []candidate) ([]candidate, error) {
	result := make([]candidate, 0, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	rows, err := s.db.Query(c.Request.Context(), `SELECT e.id::text,
		concat_ws(' ',e.last_name,e.first_name,nullif(e.middle_name,'')),d.name,p.title,e.email,
		CASE WHEN e.avatar_bytes IS NOT NULL AND e.avatar_expires_at>now()
			THEN '/api/employees/'||e.id||'/avatar' END`+employeeJoins+` WHERE `+visibleEmployee+`
		AND e.id::text=ANY($4::text[]) AND e.is_active AND e.face_embedding IS NOT NULL AND EXISTS(
			SELECT 1 FROM biometric_consents b WHERE b.employee_id=e.id AND b.scope='face_search'
			AND b.status='granted' AND b.expires_at>now())`, append(rowScope(actor), ids)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := make(map[string]candidate, len(ids))
	for rows.Next() {
		var record candidate
		if err := rows.Scan(&record.EmployeeID, &record.FullName, &record.Department, &record.Position,
			&record.Email, &record.AvatarURL); err != nil {
			return nil, err
		}
		found[record.EmployeeID] = record
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, score := range scored {
		if record, ok := found[score.EmployeeID]; ok {
			record.Similarity, record.MatchPercentage, record.Metric = score.Similarity, score.MatchPercentage, score.Metric
			result = append(result, record)
		}
	}
	return result, nil
}
