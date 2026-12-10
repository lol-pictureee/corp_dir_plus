package api

import (
	"crypto/subtle"
	"io"
	"net/http"
	"regexp"
	"strconv"

	"github.com/gin-gonic/gin"
)

var recordingSource = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (s *server) receiveCallRecording(c *gin.Context) {
	key := s.cfg.Calls.importKey
	if key == "" || subtle.ConstantTimeCompare(
		[]byte(c.GetHeader("Authorization")), []byte("Bearer "+key)) != 1 {
		fail(c, 401, "INVALID_SERVICE", "Недействительная служебная авторизация")
		return
	}
	id, ok := recordID(c)
	if !ok {
		return
	}
	source := c.Param("source")
	if !recordingSource.MatchString(source) || c.GetHeader("Content-Type") != "audio/mp4" || c.Request.ContentLength <= 0 {
		fail(c, 400, "INVALID_RECORDING", "Некорректный формат записи")
		return
	}
	if c.Request.ContentLength > 200<<20 {
		fail(c, 413, "FILE_TOO_LARGE", "Размер записи превышает допустимый предел")
		return
	}
	var exists bool
	err := s.db.QueryRow(c.Request.Context(), `SELECT EXISTS (SELECT 1 FROM calls WHERE id=$1)`, id).Scan(&exists)
	if err != nil {
		dbFailure(c, err)
		return
	}
	if !exists {
		fail(c, 404, "NOT_FOUND", "Созвон не найден")
		return
	}
	s.sendCallRecording(c, "/internal/jibri/"+id+"/"+source, "", true)
}

func (s *server) listCallRecordings(c *gin.Context) {
	m, ok := s.visibleCall(c)
	if !ok {
		return
	}
	view := "participant"
	if current(c).ID == m.OrganizerID {
		view = "organizer"
	}
	s.sendCallRecording(c, "/internal/call-recordings/"+m.ID, view, false)
}

func (s *server) forwardCallRecording(c *gin.Context) {
	m, ok := s.visibleCall(c)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(c.Param("recording"), 10, 64)
	if err != nil || id < 1 {
		fail(c, 400, "INVALID_RECORDING", "Некорректный номер записи")
		return
	}
	action := c.Param("action")
	view := "participant"
	if current(c).ID == m.OrganizerID {
		view = "organizer"
	}
	switch c.Request.Method + ":" + action {
	case "GET:detail", "GET:audio", "GET:export", "POST:publish", "POST:retry", "DELETE:item":
		if view != "organizer" {
			forbidden(c)
			return
		}
	case "GET:protocol":
	default:
		fail(c, 404, "NOT_FOUND", "Операция недоступна")
		return
	}
	s.sendCallRecording(c, "/internal/call-recordings/"+m.ID+"/"+strconv.FormatInt(id, 10)+"/"+action, view, false)
}

func (s *server) sendCallRecording(c *gin.Context, path, view string, importBody bool) {
	if s.cfg.MeetingsURL == "" || s.cfg.Calls.importKey == "" {
		fail(c, 503, "RECORDING_UNAVAILABLE", "Запись созвонов не настроена")
		return
	}
	var body io.Reader
	if importBody {
		body = http.MaxBytesReader(c.Writer, c.Request.Body, 200<<20)
	}
	req, err := http.NewRequestWithContext(c.Request.Context(), c.Request.Method, s.cfg.MeetingsURL+path, body)
	if err != nil {
		fail(c, 502, "RECORDING_UNAVAILABLE", "Сервис записи недоступен")
		return
	}
	req.Header.Set("Authorization", "Bearer "+s.cfg.Calls.importKey)
	req.Header.Set("X-Call-Recording-View", view)
	if c.Param("action") == "export" {
		if c.Query("format") == "markdown" {
			req.URL.RawQuery = "format=markdown"
		}
		c.Header("Cache-Control", "no-store")
	}
	if importBody {
		req.ContentLength = c.Request.ContentLength
		req.Header.Set("Content-Type", "audio/mp4")
	} else if c.Param("action") == "audio" {
		req.Header.Set("Range", c.GetHeader("Range"))
	}
	res, err := meetingClient.Do(req)
	if err != nil {
		fail(c, 502, "RECORDING_UNAVAILABLE", "Сервис записи не ответил")
		return
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 200, 201, 202, 204, 206:
	case 404:
		fail(c, 404, "NOT_FOUND", "Запись или протокол не найдены")
		return
	case 409:
		fail(c, 409, "RECORDING_NOT_READY", "Операция недоступна для текущего состояния записи")
		return
	case 410:
		if importBody {
			c.Status(410)
			return
		}
		fail(c, 404, "NOT_FOUND", "Запись удалена")
		return
	case 416:
		c.Header("Content-Range", res.Header.Get("Content-Range"))
		c.Status(416)
		return
	default:
		fail(c, 502, "RECORDING_UNAVAILABLE", "Сервис записи не смог выполнить операцию")
		return
	}
	for _, field := range []string{"Content-Type", "Content-Disposition", "Content-Range", "Content-Length", "Accept-Ranges"} {
		if value := res.Header.Get(field); value != "" {
			c.Header(field, value)
		}
	}
	c.Status(res.StatusCode)
	if _, err := io.Copy(c.Writer, res.Body); err != nil {
		c.Abort()
	}
}
