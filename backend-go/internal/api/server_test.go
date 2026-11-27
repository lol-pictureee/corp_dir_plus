package api

import (
	"bytes"
	"mime/multipart"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestPhotoBoundary(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, test := range []struct {
		name string
		data []byte
		code int
	}{
		{"real signature", []byte{0xff, 0xd8, 0xff, 0xdb}, 200},
		{"forged extension", []byte("text"), 415},
		{"over upload limit", make([]byte, maxPhoto+1), 413},
	} {
		t.Run(test.name, func(t *testing.T) {
			var body bytes.Buffer
			writer := multipart.NewWriter(&body)
			part, err := writer.CreateFormFile("photo", "test.jpg")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := part.Write(test.data); err != nil {
				t.Fatal(err)
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			response := httptest.NewRecorder()
			router := gin.New()
			router.POST("/", func(c *gin.Context) {
				if _, ok := readPhoto(c); ok {
					c.Status(200)
				}
			})
			request := httptest.NewRequest("POST", "/", &body)
			request.Header.Set("Content-Type", writer.FormDataContentType())
			router.ServeHTTP(response, request)
			if response.Code != test.code {
				t.Fatalf("status = %d, want %d: %s", response.Code, test.code, response.Body)
			}
		})
	}
}

func TestMutationOrigin(t *testing.T) {
	gin.SetMode(gin.TestMode)
	app := server{cfg: Config{Origin: "http://localhost:8080"}}
	router := gin.New()
	router.Use(app.boundary)
	router.POST("/", func(c *gin.Context) { c.Status(204) })
	for _, origin := range []string{"", "http://untrusted.test", app.cfg.Origin} {
		request := httptest.NewRequest("POST", "/", nil)
		request.Header.Set("Origin", origin)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		expected := 403
		if origin == app.cfg.Origin {
			expected = 204
		}
		if response.Code != expected || response.Header().Get("X-Request-Id") == "" {
			t.Fatalf("unexpected response for %q: %d", origin, response.Code)
		}
	}
}
