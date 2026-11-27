package handlers

import "github.com/gorilla/mux"

// SetupRoutes registers all HTTP routes on the given mux router.
func SetupRoutes(r *mux.Router, h *Handler) {
	r.HandleFunc("/api/health", h.HealthCheck).Methods("GET")

	// Встречи
	r.HandleFunc("/api/meetings/upload", h.Upload).Methods("POST")
	r.HandleFunc("/api/meetings", h.ListMeetings).Methods("GET")
	r.HandleFunc("/api/meetings/{id}", h.GetMeeting).Methods("GET")
	r.HandleFunc("/api/meetings/{id}", h.DeleteMeeting).Methods("DELETE")
	r.HandleFunc("/api/meetings/{id}/reprocess", h.Reprocess).Methods("POST")
	r.HandleFunc("/api/meetings/{id}/export", h.ExportSummary).Methods("GET")

}
