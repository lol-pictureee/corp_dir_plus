package handlers

import "github.com/gorilla/mux"

// SetupRoutes registers all HTTP routes on the given mux router.
func SetupRoutes(r *mux.Router, h *Handler) {
	r.HandleFunc("/api/health", h.HealthCheck).Methods("GET")

	// Встречи
	r.HandleFunc("/api/meetings/upload", h.Upload).Methods("POST")
	r.HandleFunc("/api/meetings", h.ListMeetings).Methods("GET")
	r.HandleFunc("/api/meetings/{id}", h.manualOnly(h.GetMeeting)).Methods("GET")
	r.HandleFunc("/api/meetings/{id}", h.manualOnly(h.DeleteMeeting)).Methods("DELETE")
	r.HandleFunc("/api/meetings/{id}/reprocess", h.manualOnly(h.Reprocess)).Methods("POST")
	r.HandleFunc("/api/meetings/{id}/export", h.manualOnly(h.ExportSummary)).Methods("GET")
	r.HandleFunc("/internal/jibri/{call}/{source}", h.importOnly(h.importRecording)).Methods("POST")
	r.HandleFunc("/internal/call-recordings/{call}", h.importOnly(h.listCallRecordings)).Methods("GET")
	r.HandleFunc("/internal/call-recordings/{call}/{id}/{action}", h.importOnly(h.callRecording)).
		Methods("GET", "POST", "DELETE")
}
