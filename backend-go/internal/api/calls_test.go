package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestCallJoinToken(t *testing.T) {
	const room = "call-06c8effe-d2f3-4f2f-815d-16a083e7cb14"
	const account = "d1f6d692-041b-47b6-a711-974beda99842"
	cfg := callConfig{signingKey: strings.Repeat("x", 32), importKey: strings.Repeat("y", 32)}
	now := time.Unix(1_800_000_000, 0)
	for _, tc := range []struct {
		name        string
		isModerator bool
	}{
		{name: "organizer", isModerator: true},
		{name: "invitee"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := cfg.joinToken(now, room, account, "Сотрудник", tc.isModerator)
			if err != nil {
				t.Fatal(err)
			}
			parts := strings.Split(raw, ".")
			if len(parts) != 3 {
				t.Fatal("invalid number of JWT parts")
			}
			mac := hmac.New(sha256.New, []byte(cfg.signingKey))
			_, _ = mac.Write([]byte(parts[0] + "." + parts[1]))
			if parts[2] != base64.RawURLEncoding.EncodeToString(mac.Sum(nil)) {
				t.Fatal("unexpected JWT signature")
			}
			var claims struct {
				Room    string `json:"room"`
				Expires int64  `json:"exp"`
				Context struct {
					Features struct {
						Recording bool `json:"recording"`
					} `json:"features"`
					User struct {
						ID          string `json:"id"`
						IsModerator bool   `json:"moderator"`
					} `json:"user"`
				} `json:"context"`
			}
			body, err := base64.RawURLEncoding.DecodeString(parts[1])
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(body, &claims); err != nil {
				t.Fatal(err)
			}
			user := claims.Context.User
			if claims.Room != room || claims.Expires != now.Add(2*time.Minute).Unix() ||
				user.ID != account || user.IsModerator != tc.isModerator ||
				claims.Context.Features.Recording != tc.isModerator {
				t.Fatal("room, expiry or participant claims mismatch")
			}
		})
	}
}

func TestAttendanceEvent(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	id := "06c8effe-d2f3-4f2f-815d-16a083e7cb14"
	valid := attendanceEvent{
		Room: "call-" + id, UserID: "d1f6d692-041b-47b6-a711-974beda99842",
		ConnectionID: "cdd362ac-c6a9-4bf3-a4f8-58c2134d9d22", JoinedAt: now.Unix() - 10,
	}
	if got, ok := valid.callID(now); !ok || got != id {
		t.Fatal("valid event rejected")
	}
	leftFirst := now.Unix() - 11
	cases := map[string]func(*attendanceEvent){
		"unknown room": func(e *attendanceEvent) { e.Room = "archive-" + id },
		"missing user": func(e *attendanceEvent) { e.UserID = "" },
		"future join":  func(e *attendanceEvent) { e.JoinedAt = now.Unix() + 61 },
		"left first":   func(e *attendanceEvent) { e.LeftAt = &leftFirst },
	}
	for name, modify := range cases {
		t.Run(name, func(t *testing.T) {
			event := valid
			modify(&event)
			if _, ok := event.callID(now); ok {
				t.Fatal("invalid event accepted")
			}
		})
	}
}
