package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/time/rate"
)

type Config struct {
	DatabaseURL, BiometricURL, BiometricToken, Origin, AdminEmail, AdminPassword string
	MeetingsURL                                                                  string
	AdminBiometrics                                                              bool
	Calls                                                                        callConfig
}

func LoadConfig() (Config, error) {
	cfg := Config{
		DatabaseURL: os.Getenv("DATABASE_URL"), BiometricURL: os.Getenv("BIOMETRIC_SERVICE_URL"),
		BiometricToken: os.Getenv("BIOMETRIC_TOKEN"), Origin: os.Getenv("APP_ORIGIN"),
		AdminEmail:      strings.ToLower(strings.TrimSpace(os.Getenv("ADMIN_EMAIL"))),
		AdminPassword:   os.Getenv("ADMIN_PASSWORD"),
		MeetingsURL:     os.Getenv("MEETINGS_SERVICE_URL"),
		AdminBiometrics: strings.EqualFold(os.Getenv("ADMIN_ENABLE_BIOMETRICS"), "true"),
	}
	if cfg.DatabaseURL == "" || len(cfg.BiometricToken) < 24 || !validEmail(cfg.AdminEmail) ||
		len(cfg.AdminPassword) < 14 || len(cfg.AdminPassword) > 72 {
		return Config{}, errors.New("set database URL, a 24-byte service token and valid admin credentials")
	}
	urls := []string{cfg.Origin, cfg.BiometricURL}
	if cfg.MeetingsURL != "" {
		urls = append(urls, cfg.MeetingsURL)
	}
	for _, raw := range urls {
		parsed, err := url.Parse(raw)
		if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
			parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
			return Config{}, errors.New("APP_ORIGIN and BIOMETRIC_SERVICE_URL must be absolute origins")
		}
	}
	origin, err := url.Parse(cfg.Origin)
	if err != nil {
		return Config{}, errors.New("invalid APP_ORIGIN")
	}
	if origin.Scheme == "http" && origin.Hostname() != "localhost" && origin.Hostname() != "127.0.0.1" {
		return Config{}, errors.New("APP_ORIGIN must use HTTPS outside localhost")
	}
	cfg.Calls, err = loadCallConfig()
	if err != nil {
		return Config{}, err
	}
	return cfg, nil
}

type server struct {
	db        *pgxpool.Pool
	cfg       Config
	client    *http.Client
	loginCap  *rate.Limiter
	photoCap  *rate.Limiter
	dummyHash []byte
}

func New(ctx context.Context, db *pgxpool.Pool, cfg Config) (http.Handler, error) {
	s := &server{
		db: db, cfg: cfg,
		client: &http.Client{
			Timeout:       25 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		loginCap: rate.NewLimiter(rate.Every(time.Second), 10),
		photoCap: rate.NewLimiter(rate.Every(2*time.Second), 5),
	}
	if err := s.bootstrap(ctx); err != nil {
		return nil, err
	}
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	if err := r.SetTrustedProxies(nil); err != nil {
		return nil, err
	}
	r.Use(s.boundary)
	r.POST("/internal/jitsi/attendance", s.receiveCallAttendance)
	r.POST("/internal/jitsi/recordings/:id/:source", s.receiveCallRecording)
	r.NoRoute(func(c *gin.Context) { fail(c, 404, "NOT_FOUND", "Маршрут не найден") })
	a := r.Group("/api")
	a.GET("/system/health", s.health)
	a.POST("/auth/login", s.login)
	a.Use(s.authenticate)
	s.registerMeetings(a)
	s.registerCalls(a)
	a.GET("/system/ready", s.ready)
	a.GET("/auth/me", func(c *gin.Context) { c.JSON(200, current(c)) })
	a.POST("/auth/logout", s.logout)
	a.GET("/employees", s.listEmployees(false))
	a.POST("/employees", requireHR, s.saveEmployee)
	a.GET("/employees/:id", s.employee)
	a.GET("/employees/:id/audit", requireHR, s.employeeAudit)
	a.PATCH("/employees/:id", requireHR, s.saveEmployee)
	a.DELETE("/employees/:id", requireHR, s.deactivateEmployee)
	a.GET("/employees/:id/avatar", s.getAvatar)
	a.POST("/employees/:id/avatar", requireHR, s.setAvatar)
	a.DELETE("/employees/:id/avatar", requireHR, s.deleteAvatar)
	a.GET("/me/favorites", s.listEmployees(true))
	a.POST("/me/favorites/:id", s.favorite)
	a.DELETE("/me/favorites/:id", s.favorite)
	for _, catalog := range []string{"departments", "positions"} {
		group := a.Group("/" + catalog)
		group.GET("", s.listOrganization(catalog))
		group.GET("/:id", s.listOrganization(catalog))
		group.POST("", requireHR, s.saveOrganization(catalog))
		group.PATCH("/:id", requireHR, s.saveOrganization(catalog))
		group.DELETE("/:id", requireHR, s.deleteOrganization(catalog))
	}
	a.GET("/users", requireAdmin, s.listUsers)
	a.POST("/users", requireAdmin, s.createUser)
	a.PATCH("/users/:id", requireAdmin, s.updateUser)
	a.POST("/employees/search-by-photo", s.searchPhoto)
	a.POST("/employees/:id/create-embedding", s.createEmbedding)
	a.POST("/employees/:id/create-embedding-manual", s.createEmbedding)
	a.GET("/employees/:id/biometrics/status", s.bioStatus)
	a.GET("/employees/:id/biometrics/consent", s.bioStatus)
	a.POST("/employees/:id/biometrics/consent", s.grantConsent)
	a.POST("/employees/:id/biometrics/revoke-consent", s.revokeConsent)
	a.DELETE("/employees/:id/biometrics/template", s.deleteTemplate)
	return r, nil
}

func (s *server) boundary(c *gin.Context) {
	id := uuid.NewString()
	c.Set("request_id", id)
	c.Header("X-Request-Id", id)
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("X-Frame-Options", "DENY")
	c.Header("Referrer-Policy", "no-referrer")
	timeout := 35 * time.Second
	isRecordingImport := c.FullPath() == "/internal/jitsi/recordings/:id/:source"
	if c.FullPath() == "/api/meetings/upload" || isRecordingImport {
		timeout = 160 * time.Second
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), timeout)
	defer cancel()
	c.Request = c.Request.WithContext(ctx)
	start := time.Now()
	defer func() {
		if recover() != nil {
			fail(c, 500, "INTERNAL_ERROR", "Внутренняя ошибка")
		}
		slog.Info("request", "method", c.Request.Method, "route", c.FullPath(),
			"status", c.Writer.Status(), "request_id", id, "elapsed_ms", time.Since(start).Milliseconds())
	}()
	switch c.Request.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
	default:
		isInternalAttendance := c.FullPath() == "/internal/jitsi/attendance"
		if !isInternalAttendance && !isRecordingImport && c.GetHeader("Origin") != s.cfg.Origin {
			fail(c, 403, "ORIGIN_DENIED", "Источник запроса не разрешён")
			return
		}
	}
	c.Next()
}

func fail(c *gin.Context, status int, code, message string) {
	c.AbortWithStatusJSON(status, gin.H{"success": false, "error": gin.H{
		"code": code, "message": message, "details": gin.H{}, "request_id": c.GetString("request_id"),
	}})
}

func dbFailure(c *gin.Context, err error) {
	var problem *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		fail(c, 404, "NOT_FOUND", "Запись не найдена")
	case errors.As(err, &problem) && (problem.Code == "23505" || problem.Code == "23503"):
		fail(c, 409, "CONFLICT", "Запись уже существует или связана с другими записями")
	case errors.As(err, &problem) && (strings.HasPrefix(problem.Code, "22") || strings.HasPrefix(problem.Code, "23")):
		fail(c, 400, "VALIDATION", "Проверьте значения полей")
	default:
		fail(c, 503, "DATABASE_UNAVAILABLE", "Операция с базой данных недоступна")
	}
}

func decodeJSON(c *gin.Context, target any) bool {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		fail(c, 400, "INVALID_JSON", "Проверьте поля запроса")
		return false
	}
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		fail(c, 400, "INVALID_JSON", "Запрос должен содержать один JSON-объект")
		return false
	}
	return true
}

func recordID(c *gin.Context) (string, bool) {
	return parseID(c, c.Param("id"))
}

func parseID(c *gin.Context, value string) (string, bool) {
	id, err := uuid.Parse(value)
	if err != nil {
		fail(c, 400, "INVALID_ID", "Неверный идентификатор")
		return "", false
	}
	return id.String(), true
}

func (s *server) health(c *gin.Context) {
	if err := s.db.Ping(c.Request.Context()); err != nil {
		fail(c, 503, "DATABASE_UNAVAILABLE", "Хранилище недоступно")
		return
	}
	c.JSON(200, gin.H{"status": "ok"})
}

func (s *server) ready(c *gin.Context) {
	if !current(c).isHR() && !current(c).BioSearch && !current(c).BioManage {
		forbidden(c)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, "GET", s.cfg.BiometricURL+"/health", nil)
	if err != nil {
		fail(c, 503, "NOT_READY", "Сервис обработки фото недоступен")
		return
	}
	response, err := s.client.Do(request)
	if err != nil {
		fail(c, 503, "NOT_READY", "Сервис обработки фото недоступен")
		return
	}
	defer response.Body.Close()
	c.JSON(200, gin.H{"biometrics_ready": response.StatusCode == 200})
}
