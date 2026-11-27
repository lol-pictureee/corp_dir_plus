package api

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
)

const maxMeetingUpload = (200 << 20) + (64 << 10)

func (s *server) registerMeetings(api *gin.RouterGroup) {
	group := api.Group("/meetings", requireAdmin)
	group.GET("", s.forwardMeeting(""))
	group.POST("/upload", s.forwardMeeting("/upload"))
	group.GET("/:id", s.forwardMeeting(""))
	group.DELETE("/:id", s.forwardMeeting(""))
	group.POST("/:id/reprocess", s.forwardMeeting("/reprocess"))
	group.GET("/:id/export", s.forwardMeeting("/export"))
}

var meetingClient = &http.Client{
	Timeout: 150 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	},
}

func (s *server) forwardMeeting(action string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if s.cfg.MeetingsURL == "" {
			fail(c, 503, "MEETINGS_UNAVAILABLE", "Сервис встреч не подключён")
			return
		}
		path := "/api/meetings"
		if raw := c.Param("id"); raw != "" {
			id, err := strconv.ParseInt(raw, 10, 64)
			if err != nil || id <= 0 {
				fail(c, 400, "INVALID_ID", "Неверный номер встречи")
				return
			}
			path += "/" + strconv.FormatInt(id, 10)
		}
		path += action
		if action == "/export" {
			format := c.DefaultQuery("format", "json")
			if format != "json" && format != "markdown" {
				fail(c, 400, "INVALID_FORMAT", "Доступен экспорт в JSON или Markdown")
				return
			}
			path += "?format=" + format
		} else if path == "/api/meetings" {
			offset, err := strconv.Atoi(c.DefaultQuery("offset", "0"))
			if err != nil || offset < 0 {
				fail(c, 400, "INVALID_OFFSET", "Неверный номер записи")
				return
			}
			path += "?limit=50&offset=" + strconv.Itoa(offset)
		}
		var body io.Reader
		if action == "/upload" {
			if c.Request.ContentLength > maxMeetingUpload {
				fail(c, 413, "FILE_TOO_LARGE", "Размер записи превышает 200 МБ")
				return
			}
			body = http.MaxBytesReader(c.Writer, c.Request.Body, maxMeetingUpload)
		}
		request, err := http.NewRequestWithContext(c.Request.Context(), c.Request.Method, s.cfg.MeetingsURL+path, body)
		if err != nil {
			fail(c, 502, "MEETINGS_UNAVAILABLE", "Сервис встреч недоступен")
			return
		}
		if body != nil {
			request.Header.Set("Content-Type", c.GetHeader("Content-Type"))
			request.ContentLength = c.Request.ContentLength
		}
		response, err := meetingClient.Do(request)
		if err != nil {
			var overflow *http.MaxBytesError
			if errors.As(err, &overflow) {
				fail(c, 413, "FILE_TOO_LARGE", "Размер записи превышает 200 МБ")
				return
			}
			fail(c, 502, "MEETINGS_UNAVAILABLE", "Сервис встреч не ответил")
			return
		}
		defer response.Body.Close()
		switch response.StatusCode {
		case 200, 201, 202, 204:
		case 400:
			fail(c, 400, "INVALID_RECORDING", "Проверьте запись и параметры запроса")
			return
		case 404:
			fail(c, 404, "NOT_FOUND", "Встреча или её результаты не найдены")
			return
		case 409:
			fail(c, 409, "MEETING_BUSY", "Дождитесь окончания обработки встречи")
			return
		case 413:
			fail(c, 413, "FILE_TOO_LARGE", "Размер записи превышает 200 МБ")
			return
		case 415:
			fail(c, 415, "INVALID_RECORDING", "Поддерживаются WAV, MP3, M4A, MP4 и WebM")
			return
		default:
			fail(c, 502, "MEETINGS_UNAVAILABLE", "Сервис встреч не смог выполнить операцию")
			return
		}
		if response.StatusCode == 202 || response.StatusCode == 204 {
			c.Status(response.StatusCode)
			return
		}
		if action == "/export" {
			c.Header("Content-Disposition", response.Header.Get("Content-Disposition"))
			c.Header("Content-Type", "application/octet-stream")
		} else {
			c.Header("Content-Type", "application/json")
		}
		c.Status(response.StatusCode)
		if _, err := io.Copy(c.Writer, response.Body); err != nil {
			c.Abort()
		}
	}
}
