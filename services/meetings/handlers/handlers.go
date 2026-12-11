package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"

	"meeting-summarizer/client"
	"meeting-summarizer/models"
	"meeting-summarizer/store"

	"github.com/gorilla/mux"
)

const maxUploadSize = 200 * 1024 * 1024 // 200 MB

// Handler holds dependencies for HTTP request handling.
type Handler struct {
	store        *store.Store
	whisper      *client.WhisperClient
	ollama       *client.OllamaClient
	uploadsDir   string
	importSecret string
}

// NewHandler creates a new Handler from environment configuration.
func NewHandler(s *store.Store) *Handler {
	return &Handler{
		store:        s,
		whisper:      client.NewWhisperClient(),
		ollama:       client.NewOllamaClient(),
		uploadsDir:   getEnvOrDefault("GO_UPLOADS_DIR", "/data/uploads"),
		importSecret: os.Getenv("CALLS_IMPORT_SECRET"),
	}
}

func getEnvOrDefault(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// AllowedExtensions lists accepted audio file extensions.
var allowedExtensions = map[string]bool{
	".wav": true, ".mp3": true, ".m4a": true, ".mp4": true, ".webm": true,
}

// --- Public routes ---

// Upload handles POST /api/meetings/upload with a multipart form field "file".
func (h *Handler) Upload(w http.ResponseWriter, r *http.Request) {
	// Limit body size
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadSize+(64<<10))

	err := r.ParseMultipartForm(1 << 20)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSONError(w, "File too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, `{"error":"File too large or invalid form"}`, http.StatusBadRequest)
		return
	}
	defer r.MultipartForm.RemoveAll()

	file, header, err := r.FormFile("file")
	if err != nil {
		http.Error(w, `{"error":"No file provided"}`, http.StatusBadRequest)
		return
	}
	defer file.Close()

	ext := strings.ToLower(filepath.Ext(header.Filename))
	if !allowedExtensions[ext] {
		http.Error(w, fmt.Sprintf(`{"error":"Unsupported extension %s"}`, ext), http.StatusUnsupportedMediaType)
		return
	}

	if header.Size > maxUploadSize {
		writeJSONError(w, "File too large", http.StatusRequestEntityTooLarge)
		return
	}
	data, err := io.ReadAll(file)
	if err != nil {
		http.Error(w, `{"error":"Failed to read file"}`, http.StatusInternalServerError)
		return
	}
	if len(data) == 0 {
		writeJSONError(w, "Empty file", http.StatusBadRequest)
		return
	}

	target, err := os.CreateTemp(h.uploadsDir, "meeting-*"+ext)
	if err != nil {
		http.Error(w, `{"error":"Failed to save file"}`, http.StatusInternalServerError)
		return
	}
	_, writeErr := target.Write(data)
	closeErr := target.Close()
	if writeErr != nil || closeErr != nil {
		os.Remove(target.Name())
		writeJSONError(w, "Failed to save file", http.StatusInternalServerError)
		return
	}
	safeName := filepath.Base(target.Name())

	// Create meeting record
	meeting := &models.Meeting{
		Filename:     safeName,
		OriginalName: header.Filename,
		SizeBytes:    int64(len(data)),
		Status:       models.StatusTranscribing,
	}
	ctx := r.Context()
	if err := h.store.CreateMeeting(ctx, meeting); err != nil {
		os.Remove(target.Name())
		http.Error(w, `{"error":"Failed to create meeting record"}`, http.StatusInternalServerError)
		return
	}

	// Запускаем обработку в фоне (HTTP-ответ не блокируется)
	h.StartProcessing(meeting.ID, safeName, data)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"id":         meeting.ID,
		"filename":   safeName,
		"size_bytes": len(data),
		"status":     string(models.StatusTranscribing),
		"message":    "Processing started",
	})
}

// StartProcessing запускает полный пайплайн (Whisper → Gemma) в отдельной горутине.
// Использует собственный контекст: контекст HTTP-запроса отменяется сразу после ответа.
func (h *Handler) StartProcessing(meetingID int64, filename string, audioData []byte) {
	go func() {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("[process] Meeting %d panicked: %v\n%s", meetingID, rec, debug.Stack())
				errMsg := fmt.Sprintf("Internal error: %v", rec)
				h.store.UpdateMeetingStatus(context.Background(), meetingID, models.StatusError, strPtr(errMsg))
			}
		}()
		h.runPipeline(context.Background(), meetingID, filename, audioData)
	}()
}

// runPipeline выполняет транскрипцию и анализ, обновляя статус встречи на каждом шаге.
func (h *Handler) runPipeline(ctx context.Context, meetingID int64, filename string, audioData []byte) {
	// --- Шаг 1: локальное распознавание речи (Whisper) ---
	log.Printf("[process] Meeting %d (%s): start transcription", meetingID, filename)
	h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusTranscribing, nil)

	transcript, err := h.whisper.Transcribe(ctx, filename, audioData)
	if err != nil {
		msg := "Whisper failed: " + err.Error()
		log.Printf("[process] Meeting %d: %v", meetingID, err)
		h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusError, strPtr(msg))
		return
	}
	log.Printf("[process] Meeting %d: got %d segments from whisper", meetingID, len(transcript.Segments))

	if err := h.store.SaveTranscriptSegments(ctx, meetingID, transcript); err != nil {
		msg := "Failed to save transcript: " + err.Error()
		log.Printf("[process] Meeting %d: %v", meetingID, err)
		h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusError, strPtr(msg))
		return
	}

	fullText, err := h.store.FullText(ctx, meetingID)
	if err != nil {
		msg := "Failed to read transcript: " + err.Error()
		log.Printf("[process] Meeting %d: %v", meetingID, err)
		h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusError, strPtr(msg))
		return
	}
	if strings.TrimSpace(fullText) == "" {
		log.Printf("[process] Meeting %d: empty transcript", meetingID)
		h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusError, strPtr("Empty transcription"))
		return
	}

	// --- Шаг 2: локальный анализ текста (Ollama / gemma4:12b) ---
	log.Printf("[process] Meeting %d: start LLM analysis (%d chars)", meetingID, len(fullText))
	h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusAnalyzing, nil)

	rawResponse, err := h.ollama.GenerateSummary(ctx, fullText)
	if err != nil {
		msg := "LLM error: " + err.Error()
		log.Printf("[process] Meeting %d: %v", meetingID, err)
		h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusError, strPtr(msg))
		return
	}

	summary, err := ParseSummary(rawResponse)
	if err != nil {
		msg := "LLM response is not valid JSON: " + err.Error()
		log.Printf("[process] Meeting %d: %v", meetingID, err)
		h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusError, strPtr(msg))
		return
	}

	summaryJSON, err := json.Marshal(summary)
	if err != nil {
		msg := "Failed to serialize summary: " + err.Error()
		log.Printf("[process] Meeting %d: %v", meetingID, err)
		h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusError, strPtr(msg))
		return
	}

	if err := h.store.SaveSummary(ctx, meetingID, string(summaryJSON), fullText); err != nil {
		msg := "Failed to save summary: " + err.Error()
		log.Printf("[process] Meeting %d: %v", meetingID, err)
		h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusError, strPtr(msg))
		return
	}

	h.store.UpdateMeetingStatus(ctx, meetingID, models.StatusCompleted, nil)
	log.Printf("[process] Meeting %d: DONE successfully", meetingID)
}

// Reprocess повторно запускает обработку уже загруженного файла.
// Полезно после исправления окружения или при ошибке на предыдущем шаге.
func (h *Handler) Reprocess(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	id, err := parseID(vars["id"])
	if err != nil {
		writeJSONError(w, "Invalid meeting id", http.StatusBadRequest)
		return
	}

	ctx := r.Context()
	meeting, err := h.store.GetMeeting(ctx, id)
	if err != nil {
		writeJSONError(w, "Meeting not found", http.StatusNotFound)
		return
	}

	audioData, err := h.readAudio(meeting.Filename)
	if err != nil || len(audioData) == 0 {
		writeJSONError(w, "Audio file not found on disk", http.StatusNotFound)
		return
	}

	if err := h.store.ClaimProcessing(ctx, id); err != nil {
		if errors.Is(err, store.ErrMeetingBusy) {
			writeJSONError(w, "Meeting is being processed or was deleted", http.StatusConflict)
			return
		}
		writeJSONError(w, "Failed to start processing", http.StatusInternalServerError)
		return
	}
	if err := h.store.DeleteSummary(ctx, id); err != nil {
		h.store.UpdateMeetingStatus(context.WithoutCancel(ctx), id, models.StatusError, strPtr("Failed to reset summary"))
		writeJSONError(w, "Failed to reset summary", http.StatusInternalServerError)
		return
	}

	h.StartProcessing(id, meeting.Filename, audioData)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"id":      id,
		"status":  string(models.StatusTranscribing),
		"message": "Reprocessing started",
	})
}

// GetMeeting retrieves a single meeting with optional transcript and summary.
func (h *Handler) GetMeeting(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	id, _ := parseID(vars["id"])

	meeting, err := h.store.GetMeeting(r.Context(), id)
	if err != nil {
		http.Error(w, `{"error":"Meeting not found"}`, http.StatusNotFound)
		return
	}

	result := map[string]interface{}{
		"meeting": meeting,
	}

	transcript, err := h.store.GetTranscriptSegments(r.Context(), id)
	if err != nil {
		writeJSONError(w, "Transcript unavailable", http.StatusServiceUnavailable)
		return
	}
	result["segments"] = transcript.Segments
	if len(transcript.SpeechOverlaps) > 0 {
		result["speech_overlaps"] = transcript.SpeechOverlaps
	}

	summary, _ := h.store.GetSummary(r.Context(), id)
	if summary != nil {
		var parsed models.SummaryJSON
		if err := json.Unmarshal([]byte(summary.JSON), &parsed); err == nil {
			result["summary"] = parsed
		} else {
			result["summary_json_raw"] = summary.JSON
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

// ListMeetings returns all meetings.
func (h *Handler) ListMeetings(w http.ResponseWriter, r *http.Request) {
	limit := 50
	if q := r.URL.Query().Get("limit"); q != "" {
		fmt.Sscanf(q, "%d", &limit)
		if limit <= 0 || limit > 200 {
			limit = 50
		}
	}
	offset, err := strconv.Atoi(r.URL.Query().Get("offset"))
	if r.URL.Query().Get("offset") != "" && (err != nil || offset < 0) {
		writeJSONError(w, "Invalid offset", http.StatusBadRequest)
		return
	}
	meetings, err := h.store.ListMeetings(r.Context(), limit, offset)
	if err != nil {
		http.Error(w, `{"error":"Failed to list meetings"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(meetings)
}

// ExportSummary downloads a meeting's summary in the requested format.
func (h *Handler) ExportSummary(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	id, _ := parseID(vars["id"])
	formatStr := r.URL.Query().Get("format")

	if formatStr != "json" && formatStr != "markdown" {
		formatStr = "json"
	}

	_, err := h.store.GetMeeting(r.Context(), id)
	if err != nil {
		http.Error(w, `{"error":"Meeting not found"}`, http.StatusNotFound)
		return
	}

	summary, err := h.store.GetSummary(r.Context(), id)
	if err != nil || summary == nil {
		http.Error(w, `{"error":"No summary available"}`, http.StatusNotFound)
		return
	}

	var content []byte
	var contentType string
	var filename string

	switch formatStr {
	case "json":
		contentType = "application/json"
		filename = fmt.Sprintf("summary-%d.json", id)
		content = []byte(summary.JSON)
	case "markdown":
		contentType = "text/markdown"
		filename = fmt.Sprintf("summary-%d.md", id)
		content = h.formatMarkdown(summary)
	default:
		contentType = "application/octet-stream"
		filename = fmt.Sprintf("summary-%d", id)
		content = []byte(summary.JSON)
	}

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	w.Write(content)
}

func (h *Handler) formatMarkdown(summary *struct {
	JSON     string
	FullText string
}) []byte {
	var b strings.Builder

	b.WriteString("# Meeting Summary\n\n")

	// Parse JSON into structured output
	var sm models.SummaryJSON
	if err := json.Unmarshal([]byte(summary.JSON), &sm); err == nil {
		b.WriteString(fmt.Sprintf("## Summary\n\n%s\n\n", sm.Summary))
		if len(sm.Decisions) > 0 {
			b.WriteString("## Decisions\n\n")
			for _, d := range sm.Decisions {
				b.WriteString(fmt.Sprintf("- %s\n", d))
			}
			b.WriteString("\n")
		}
		if len(sm.Tasks) > 0 {
			b.WriteString("## Tasks\n\n")
			for _, t := range sm.Tasks {
				text := t.Text
				if t.AssignedTo != nil {
					text += fmt.Sprintf(" — **%s**", *t.AssignedTo)
				}
				if t.DueDate != nil {
					text += fmt.Sprintf(" (due: %s)", *t.DueDate)
				}
				b.WriteString(fmt.Sprintf("- %s\n", text))
			}
			b.WriteString("\n")
		}
		if len(sm.Risks) > 0 {
			b.WriteString("## Risks\n\n")
			for _, r := range sm.Risks {
				b.WriteString(fmt.Sprintf("- %s\n", r))
			}
			b.WriteString("\n")
		}
		if len(sm.OpenQuestions) > 0 {
			b.WriteString("## Open Questions\n\n")
			for _, q := range sm.OpenQuestions {
				b.WriteString(fmt.Sprintf("- %s\n", q))
			}
			b.WriteString("\n")
		}
	}

	if summary.FullText != "" {
		b.WriteString("## Full Transcript\n\n")
		b.WriteString(summary.FullText)
	}

	return []byte(b.String())
}

// HealthCheck is used by Docker healthcheck and UI status panel.
func (h *Handler) HealthCheck(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

// --- Helpers ---

func parseID(s string) (int64, error) {
	id, err := strconv.ParseInt(s, 10, 64)
	if err != nil || id <= 0 {
		return 0, errors.New("invalid meeting id")
	}
	return id, nil
}

func (h *Handler) readAudio(name string) ([]byte, error) {
	if !filepath.IsLocal(name) || filepath.Base(name) != name {
		return nil, errors.New("invalid audio filename")
	}
	root, err := os.OpenRoot(h.uploadsDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	file, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxUploadSize+1))
	if len(data) > maxUploadSize {
		return nil, errors.New("audio exceeds the upload limit")
	}
	return data, err
}

func (h *Handler) DeleteMeeting(w http.ResponseWriter, r *http.Request) {
	id, err := parseID(mux.Vars(r)["id"])
	if err != nil {
		writeJSONError(w, "Invalid meeting id", http.StatusBadRequest)
		return
	}
	switch err := h.store.QueueDeletion(r.Context(), id); {
	case errors.Is(err, store.ErrMeetingBusy):
		writeJSONError(w, "Meeting is being processed", http.StatusConflict)
		return
	case errors.Is(err, sql.ErrNoRows):
		writeJSONError(w, "Meeting not found", http.StatusNotFound)
		return
	case err != nil:
		writeJSONError(w, "Failed to delete meeting", http.StatusInternalServerError)
		return
	}
	if !h.CleanRemovedAudio(r.Context(), id) {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// CleanRemovedAudio retries physical cleanup after the database commits deletion.
func (h *Handler) CleanRemovedAudio(ctx context.Context, id int64) bool {
	pending, err := h.store.PendingAudioRemovals(ctx)
	if err != nil {
		return false
	}
	root, err := os.OpenRoot(h.uploadsDir)
	if err != nil {
		return len(pending) == 0
	}
	defer root.Close()
	clean := true
	for _, item := range pending {
		if id != 0 && item.ID != id {
			continue
		}
		if !filepath.IsLocal(item.Filename) || filepath.Base(item.Filename) != item.Filename {
			log.Printf("[cleanup] invalid audio name for meeting %d", item.ID)
			clean = false
			continue
		}
		err := root.Remove(item.Filename)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			clean = false
			continue
		}
		if err := h.store.CompleteAudioRemoval(ctx, item.ID); err != nil {
			clean = false
		}
	}
	return clean
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func strPtr(s string) *string { return &s }

func writeJSONError(w http.ResponseWriter, msg string, code int) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// ParseSummary разбирает ответ LLM как JSON-протокол встречи.
// Ответ модели считается недоверенным: лишний текст и markdown-обёртки отбрасываются,
// отсутствующие поля заменяются безопасными значениями по умолчанию.
func ParseSummary(raw string) (models.SummaryJSON, error) {
	cleaned := extractJSONObject(raw)
	if cleaned == "" {
		return models.SummaryJSON{}, fmt.Errorf("no JSON object found in response")
	}

	var summary models.SummaryJSON
	if err := json.Unmarshal([]byte(cleaned), &summary); err != nil {
		return models.SummaryJSON{}, err
	}

	applySummaryDefaults(&summary)
	return summary, nil
}

// extractJSONObject вытаскивает первый сбалансированный JSON-объект из произвольного текста.
func extractJSONObject(raw string) string {
	s := strings.TrimSpace(raw)

	// Снимаем markdown-обёртку ```json ... ```
	if strings.HasPrefix(s, "```") {
		if nl := strings.IndexByte(s, '\n'); nl >= 0 {
			s = s[nl+1:]
		}
		if end := strings.LastIndex(s, "```"); end >= 0 {
			s = s[:end]
		}
		s = strings.TrimSpace(s)
	}

	start := strings.IndexByte(s, '{')
	if start < 0 {
		return ""
	}

	depth := 0
	inString := false
	escaped := false
	for i := start; i < len(s); i++ {
		c := s[i]
		if inString {
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return s[start : i+1]
			}
		}
	}
	return ""
}

// applySummaryDefaults гарантирует, что пустые поля не превратятся в null в JSON-выводе.
func applySummaryDefaults(s *models.SummaryJSON) {
	if strings.TrimSpace(s.Summary) == "" {
		s.Summary = "Краткое содержание не сформировано."
	}
	if s.Decisions == nil {
		s.Decisions = []string{}
	}
	if s.Tasks == nil {
		s.Tasks = []models.TaskItem{}
	}
	if s.Risks == nil {
		s.Risks = []string{}
	}
	if s.OpenQuestions == nil {
		s.OpenQuestions = []string{}
	}
	if s.Quotes == nil {
		s.Quotes = []models.QuoteItem{}
	}
}

// sanitizeFileName removes dangerous characters and prevents path traversal.
var sanitizeRegex = regexp.MustCompile(`[^a-zA-Z0-9_\-. ]`)

func sanitizeFileName(name string) string {
	safe := sanitizeRegex.ReplaceAllString(name, "_")
	safe = strings.ReplaceAll(safe, "..", "")
	if safe == "" || safe == "_" {
		safe = "uploaded_file"
	}
	return safe
}
